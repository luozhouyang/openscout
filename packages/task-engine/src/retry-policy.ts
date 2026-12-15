import {
  CollectionFailureSchema,
  type CollectionFailure,
  type CollectionFailureKind,
  type JsonObject,
} from '@product-scout/contracts';

const TRANSIENT = new Set([
  'BROWSER_DISCONNECTED',
  'ACCEPT_TIMEOUT',
  'LEASE_EXPIRED',
  'NAVIGATION_TIMEOUT',
  'CONTENT_SCRIPT_UNAVAILABLE',
]);
const NEEDS_USER = new Set([
  'CAPTCHA',
  'FORBIDDEN',
  'BLOCKED',
  'LOGIN_REQUIRED',
  'AUTH_STATE_MISMATCH',
]);
const RATE = new Set(['RATE_LIMITED', 'BUDGET_EXHAUSTED']);
const INVALID = new Set(['INVALID_INPUT', 'PLATFORM_DISABLED', 'UNSUPPORTED_PAGE']);

export const DEFAULT_MAX_ATTEMPTS = 5;
export const DEFAULT_BACKOFF_BASE_MS = 1000;
export const DEFAULT_BACKOFF_CAP_MS = 5 * 60_000;
export const DEFAULT_RATE_LIMIT_DELAY_MS = 15 * 60_000;

/** Classify a collection failure code into the shared failure kind taxonomy. */
export function classifyCollectionFailureCode(code: string): CollectionFailureKind {
  if (NEEDS_USER.has(code)) return 'needs_user';
  if (RATE.has(code)) return 'rate_limited';
  if (INVALID.has(code)) return 'invalid_input';
  if (TRANSIENT.has(code) || code === 'EXTRACTION_FAILED') return 'transient';
  if (code === 'INGESTION_FAILED') return 'ingestion';
  return 'permanent';
}

export interface CollectionFailureContext {
  code?: string;
  message?: string;
  stage?: string;
  attempt?: number;
  platform?: string;
  pageIndex?: number;
  retryAfterMs?: number;
  context?: JsonObject;
}

type FailureErrorLike = {
  code?: unknown;
  message?: unknown;
  retryable?: unknown;
  retryAfterMs?: unknown;
  stage?: unknown;
  platform?: unknown;
  pageIndex?: unknown;
  attempt?: unknown;
  context?: unknown;
};

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function nonNegativeInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : undefined;
}

function isRetryableKind(kind: CollectionFailureKind): boolean {
  return kind === 'transient' || kind === 'rate_limited' || kind === 'ingestion';
}

/**
 * Normalize an Error-like value (or a structured failure payload) into the
 * shared `CollectionFailure` contract.
 *
 * A valid nested `context.failure` payload (produced by the gateway when the
 * extension sent a structured failure) is preferred and preserves its
 * `retryable` flag. Otherwise the precise failure code is recovered from
 * `context.failureCode` / `context.extensionErrorCode` and `retryable` is
 * normalized from the resolved kind. Explicit context fields override values
 * on the error itself; missing stage/attempt fall back to `collection` and
 * `1`.
 */
export function toCollectionFailure(
  error: unknown,
  context: CollectionFailureContext = {},
): CollectionFailure {
  const source: FailureErrorLike =
    typeof error === 'object' && error !== null ? (error as FailureErrorLike) : {};
  const errorContext = asRecord(source.context);

  const parsedFailure = CollectionFailureSchema.safeParse(errorContext?.['failure']);
  const nestedFailure = parsedFailure.success ? parsedFailure.data : undefined;

  const contextFailureCode =
    nonEmptyString(errorContext?.['failureCode']) ??
    nonEmptyString(errorContext?.['extensionErrorCode']) ??
    nonEmptyString(errorContext?.['errorCode']);

  const code =
    context.code ??
    (nestedFailure === undefined
      ? contextFailureCode ?? nonEmptyString(source.code)
      : nestedFailure.code) ??
    'INTERNAL_ERROR';
  const kind =
    nestedFailure !== undefined && (context.code === undefined || context.code === nestedFailure.code)
      ? nestedFailure.kind
      : classifyCollectionFailureCode(code);
  const message =
    context.message ??
    nestedFailure?.message ??
    nonEmptyString(source.message) ??
    nonEmptyString(source.code) ??
    code;
  const stage =
    context.stage ??
    nestedFailure?.stage ??
    nonEmptyString(source.stage) ??
    nonEmptyString(errorContext?.['stage']) ??
    'collection';
  const attempt =
    nonNegativeInteger(context.attempt) ??
    nestedFailure?.attempt ??
    nonNegativeInteger(source.attempt) ??
    nonNegativeInteger(errorContext?.['attempt']) ??
    1;
  // Structured failures carry an explicit retryable decision. For legacy or
  // wrapped errors, derive retryability from the resolved kind so an anti-bot
  // or invalid-input code can never be retried just because a generic wrapper
  // marked the outer error retryable.
  const retryableValue =
    nestedFailure !== undefined ? nestedFailure.retryable : isRetryableKind(kind);
  const retryAfterMs =
    nonNegativeInteger(context.retryAfterMs) ??
    nestedFailure?.retryAfterMs ??
    nonNegativeInteger(source.retryAfterMs) ??
    nonNegativeInteger(errorContext?.['retryAfterMs']);
  const pageIndex =
    nonNegativeInteger(context.pageIndex) ??
    nestedFailure?.pageIndex ??
    nonNegativeInteger(source.pageIndex) ??
    nonNegativeInteger(errorContext?.['pageIndex']);
  const platform =
    nonEmptyString(context.platform) ??
    nestedFailure?.platform ??
    nonEmptyString(source.platform) ??
    nonEmptyString(errorContext?.['platform']);

  const mergedContext: JsonObject = {
    ...((nestedFailure?.context ?? {}) as JsonObject),
    ...((errorContext ?? {}) as JsonObject),
    ...(context.context ?? {}),
  };

  const failure: CollectionFailure = {
    code,
    kind,
    message,
    stage,
    retryable: retryableValue,
    attempt,
  };
  if (retryAfterMs !== undefined) failure.retryAfterMs = retryAfterMs;
  if (pageIndex !== undefined) failure.pageIndex = pageIndex;
  if (platform !== undefined) failure.platform = platform;
  if (Object.keys(mergedContext).length > 0) failure.context = mergedContext;

  return failure;
}

export interface BackoffOptions {
  baseMs?: number;
  capMs?: number;
  random?: () => number;
}

/**
 * Exponential backoff with bounded jitter:
 * `min(capMs, baseMs * 2 ** (attempt - 1)) * (0.8 + random() * 0.4)`.
 *
 * `random() === 0` is a deterministic sentinel meaning "no jitter" (factor 1)
 * so callers/tests can request the exact exponential delay; non-zero draws
 * map to `[0.8, 1.2]` as documented.
 */
export function computeBackoffDelayMs(attempt: number, options: BackoffOptions = {}): number {
  const baseMs = Math.max(0, options.baseMs ?? DEFAULT_BACKOFF_BASE_MS);
  const capMs = Math.max(baseMs, options.capMs ?? DEFAULT_BACKOFF_CAP_MS);
  const random = options.random ?? Math.random;
  const normalizedAttempt = Number.isFinite(attempt) ? Math.max(1, Math.floor(attempt)) : 1;

  const exponential = Math.min(capMs, baseMs * 2 ** (normalizedAttempt - 1));
  const rawRandom = random();
  const randomValue = Number.isFinite(rawRandom) ? Math.min(1, Math.max(0, rawRandom)) : 0.5;
  // 0 is the documented deterministic no-jitter sentinel.
  const jitterFactor = randomValue === 0 ? 1 : 0.8 + randomValue * 0.4;

  return Math.round(exponential * jitterFactor);
}

export interface RetryDecisionOptions extends BackoffOptions {
  maxAttempts?: number;
  now?: Date | string | number;
  rateLimitDelayMs?: number;
}

export type TaskRetryDecision =
  | { action: 'retry'; nextAttemptAt: string }
  | { action: 'blocked' }
  | { action: 'fail' };

function resolveNow(value: Date | string | number | undefined): Date {
  if (value === undefined) return new Date();
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new TypeError('decideTaskRetry received an invalid timestamp');
  }
  return date;
}

/**
 * Central task-level retry decision shared by desktop orchestration.
 *
 * - `needs_user` -> `blocked` (a human must act)
 * - `invalid_input` / `permanent` -> `fail`
 * - `transient` / `ingestion` -> retry with backoff until `maxAttempts`
 * - `rate_limited` -> retry at `retryAfterMs` (or a 15 minute default)
 */
export function decideTaskRetry(
  failure: CollectionFailure,
  options: RetryDecisionOptions = {},
): TaskRetryDecision {
  const maxAttempts = Math.max(1, Math.floor(options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS));
  const now = resolveNow(options.now);

  switch (failure.kind) {
    case 'needs_user':
      return { action: 'blocked' };
    case 'invalid_input':
    case 'permanent':
      return { action: 'fail' };
    case 'rate_limited': {
      const delayMs = Math.max(
        0,
        Math.floor(
          failure.retryAfterMs ??
            nonNegativeInteger(options.rateLimitDelayMs) ??
            DEFAULT_RATE_LIMIT_DELAY_MS,
        ),
      );
      return {
        action: 'retry',
        nextAttemptAt: new Date(now.getTime() + delayMs).toISOString(),
      };
    }
    case 'transient':
    case 'ingestion': {
      if (failure.attempt >= maxAttempts) {
        return { action: 'fail' };
      }
      const delayMs = computeBackoffDelayMs(failure.attempt, options);
      return {
        action: 'retry',
        nextAttemptAt: new Date(now.getTime() + delayMs).toISOString(),
      };
    }
  }
}
