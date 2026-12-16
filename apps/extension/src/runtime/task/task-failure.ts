import {
  CollectionFailureSchema,
  type CollectionFailure,
  type CollectionFailureKind,
  type JsonObject,
} from '@product-scout/contracts';

export interface CollectionFailureInfo {
  /** Correlation id copied into the failure context when provided. */
  taskId?: string | undefined;
  /** Overrides the code carried on the error object. */
  code?: string | undefined;
  message?: string | undefined;
  reason?: string | undefined;
  stage?: string | undefined;
  attempt?: number | undefined;
  pageIndex?: number | undefined;
  platform?: string | undefined;
  retryAfterMs?: number | undefined;
  retryable?: boolean | undefined;
  context?: Record<string, unknown> | undefined;
}

const TRANSIENT_CODES: ReadonlySet<string> = new Set([
  'BROWSER_DISCONNECTED',
  'ACCEPT_TIMEOUT',
  'LEASE_EXPIRED',
  'NAVIGATION_TIMEOUT',
  'CONTENT_SCRIPT_UNAVAILABLE',
  'EXTRACTION_FAILED',
]);
const RATE_LIMITED_CODES: ReadonlySet<string> = new Set(['RATE_LIMITED', 'BUDGET_EXHAUSTED']);
const NEEDS_USER_CODES: ReadonlySet<string> = new Set([
  'CAPTCHA',
  'FORBIDDEN',
  'BLOCKED',
  'LOGIN_REQUIRED',
  'AUTH_STATE_MISMATCH',
]);
const INVALID_INPUT_CODES: ReadonlySet<string> = new Set(['INVALID_INPUT', 'UNSUPPORTED_PAGE']);
const PERMANENT_CODES: ReadonlySet<string> = new Set([
  'PLATFORM_DISABLED',
  'NOT_IMPLEMENTED',
  'TASK_CANCELLED',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonNegativeInt(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  return undefined;
}

function codeFromReason(reason: string | undefined): string | undefined {
  if (reason === 'captcha' || reason === 'challenge') {
    return 'CAPTCHA';
  }
  if (reason === 'access_denied' || reason === 'forbidden') {
    return 'FORBIDDEN';
  }
  if (reason === 'rate_limited' || reason === 'too_many_requests') {
    return 'RATE_LIMITED';
  }
  return undefined;
}

function normalizeCode(rawCode: string | undefined, reason: string | undefined): string {
  const code = rawCode?.trim();
  if (code === '429') {
    return 'RATE_LIMITED';
  }
  if (code === '403') {
    return 'FORBIDDEN';
  }
  if (code === '503') {
    return 'RATE_LIMITED';
  }
  // A generic extraction failure carrying an anti-bot reason must surface the
  // actionable code instead of hiding it behind EXTRACTION_FAILED.
  if (code !== undefined && code.length > 0 && code !== 'EXTRACTION_FAILED') {
    return code;
  }
  return (
    codeFromReason(reason) ?? (code !== undefined && code.length > 0 ? code : 'EXTRACTION_FAILED')
  );
}

function classify(
  code: string,
  retryableFlag: boolean | undefined,
): { kind: CollectionFailureKind; retryable: boolean } {
  if (RATE_LIMITED_CODES.has(code)) {
    // Rate limits are retried by the desktop at retryAfterMs, never terminal.
    return { kind: 'rate_limited', retryable: true };
  }
  if (NEEDS_USER_CODES.has(code)) {
    return { kind: 'needs_user', retryable: false };
  }
  if (code === 'INGESTION_FAILED') {
    if (retryableFlag === false) {
      return { kind: 'permanent', retryable: false };
    }
    return { kind: 'ingestion', retryable: true };
  }
  if (INVALID_INPUT_CODES.has(code)) {
    return { kind: 'invalid_input', retryable: false };
  }
  if (PERMANENT_CODES.has(code)) {
    return { kind: 'permanent', retryable: false };
  }
  if (TRANSIENT_CODES.has(code)) {
    // The desktop retry policy switches on `kind`; an explicit
    // `retryable: false` must become permanent so it is not auto-retried.
    if (retryableFlag === false) {
      return { kind: 'permanent', retryable: false };
    }
    return { kind: 'transient', retryable: true };
  }
  if (retryableFlag === false) {
    return { kind: 'permanent', retryable: false };
  }
  return { kind: 'transient', retryable: true };
}

function jsonValue(value: unknown, depth = 0): unknown {
  if (depth > 4) {
    return undefined;
  }
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .map((entry) => jsonValue(entry, depth + 1))
      .filter((entry): entry is Exclude<typeof entry, undefined> => entry !== undefined);
  }
  if (isRecord(value)) {
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      const sanitized = jsonValue(entry, depth + 1);
      if (sanitized !== undefined) {
        result[key] = sanitized;
      }
    }
    return result;
  }
  return undefined;
}

function jsonContext(value: unknown): JsonObject | undefined {
  const sanitized = jsonValue(value);
  if (!isRecord(sanitized) || Object.keys(sanitized).length === 0) {
    return undefined;
  }
  return sanitized as JsonObject;
}

/**
 * Builds the shared `CollectionFailure` contract from any thrown error or
 * failure descriptor. Classification follows the collection design table and
 * preserves pacing `retryAfterMs` hints for the desktop retry scheduler.
 */
export function buildCollectionFailure(
  error: unknown,
  info: CollectionFailureInfo = {},
): CollectionFailure {
  const record = isRecord(error) ? error : undefined;
  const errorContext =
    record !== undefined && isRecord(record['context']) ? record['context'] : undefined;

  const rawCode =
    info.code ??
    (typeof record?.['code'] === 'string' ? record['code'] : undefined) ??
    (typeof record?.['errorCode'] === 'string' ? record['errorCode'] : undefined);
  const reason =
    info.reason ??
    (typeof errorContext?.['reason'] === 'string' ? errorContext['reason'] : undefined) ??
    (typeof record?.['reason'] === 'string' ? record['reason'] : undefined);
  const code = normalizeCode(rawCode, reason);

  const retryableFlag =
    info.retryable ??
    (typeof record?.['retryable'] === 'boolean' ? record['retryable'] : undefined);
  const { kind, retryable } = classify(code, retryableFlag);

  const errorMessage =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : typeof record?.['message'] === 'string'
          ? record['message']
          : undefined;
  const message = (info.message ?? errorMessage)?.trim() || code;

  const stage =
    info.stage ??
    (typeof errorContext?.['stage'] === 'string' && errorContext['stage'].length > 0
      ? errorContext['stage']
      : undefined) ??
    (typeof record?.['stage'] === 'string' && record['stage'].length > 0
      ? record['stage']
      : undefined) ??
    'collection';

  const attempt = nonNegativeInt(info.attempt ?? errorContext?.['attempt']) ?? 1;
  const pageIndex =
    nonNegativeInt(info.pageIndex ?? errorContext?.['pageIndex']) ??
    nonNegativeInt(record?.['pageIndex']);
  const platform =
    info.platform ??
    (typeof errorContext?.['platform'] === 'string' ? errorContext['platform'] : undefined) ??
    (typeof record?.['platform'] === 'string' ? record['platform'] : undefined);

  const retryAfterMs = nonNegativeInt(
    info.retryAfterMs ??
      info.context?.['retryAfterMs'] ??
      record?.['retryAfterMs'] ??
      errorContext?.['retryAfterMs'],
  );

  const mergedContext = jsonContext({
    ...(info.taskId === undefined ? {} : { taskId: info.taskId }),
    ...(errorContext === undefined ? {} : errorContext),
    ...(info.context === undefined ? {} : info.context),
  });

  const failure: CollectionFailure = {
    code,
    kind,
    message,
    stage,
    retryable,
    attempt,
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    ...(pageIndex === undefined ? {} : { pageIndex }),
    ...(platform === undefined ? {} : { platform }),
    ...(mergedContext === undefined ? {} : { context: mergedContext }),
  };
  return CollectionFailureSchema.parse(failure);
}
