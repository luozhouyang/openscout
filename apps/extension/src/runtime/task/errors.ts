/** Shared error-code and bounds helpers for every task/capture runtime. */

export type AntiBotDetails = { code?: string; message?: string };

const FATAL_CAPTURE_ERROR_CODES: ReadonlySet<string> = new Set([
  'RATE_LIMITED',
  'FORBIDDEN',
  'CAPTCHA',
  'BLOCKED',
  'AUTH_STATE_MISMATCH',
  'UNAUTHORIZED',
  'ACCESS_DENIED',
  'LOGIN_REQUIRED',
  'ANTI_BOT',
]);
const FATAL_CAPTURE_REASON_FRAGMENTS: readonly [RegExp, string][] = [
  [/429|RATE_LIMIT|TOO_MANY/i, 'RATE_LIMITED'],
  [/403|FORBIDDEN|ACCESS_DENIED/i, 'FORBIDDEN'],
  [/CAPTCHA|CHALLENGE/i, 'CAPTCHA'],
  [/AUTH|UNAUTHORIZED/i, 'AUTH_STATE_MISMATCH'],
];
const ANTI_BOT_REASONS: ReadonlySet<string> = new Set(['captcha', 'challenge', 'access_denied']);

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function boundedString(value: string, max: number): string {
  return value.length <= max ? value : value.slice(0, max);
}

export function errorCodeOf(error: unknown): string | undefined {
  if (!isRecord(error)) {
    return undefined;
  }
  const code = error['code'];
  return typeof code === 'string' && code.length > 0 ? code : undefined;
}

export function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Maps an arbitrary content/HTTP code onto a stable, bounded code.
 *
 * Anti-bot and auth failures are fatal by contract: the capture stops and
 * never retries them. Other codes are retained so the desktop can explain a
 * partial capture.
 */
export function stableContentErrorCode(raw: string | undefined): {
  code: string;
  fatal: boolean;
} {
  if (raw === undefined || raw.trim() === '') {
    return { code: 'CAPTURE_FAILED', fatal: false };
  }

  const upper = raw.trim().toUpperCase();
  if (FATAL_CAPTURE_ERROR_CODES.has(upper)) {
    return { code: upper, fatal: true };
  }
  for (const [pattern, code] of FATAL_CAPTURE_REASON_FRAGMENTS) {
    if (pattern.test(upper)) {
      return { code, fatal: true };
    }
  }

  const normalized = upper.replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return {
    code: boundedString(normalized.length === 0 ? 'CAPTURE_FAILED' : normalized, 64),
    fatal: false,
  };
}

export function isFatalCaptureCode(code: string | undefined): boolean {
  return code !== undefined && stableContentErrorCode(code).fatal;
}

/** Maps the extension's anti-bot error codes/reasons to one stop signal. */
export function antiBotFromError(error: unknown): AntiBotDetails | undefined {
  if (!isRecord(error)) {
    return undefined;
  }
  const code = errorCodeOf(error);
  const context = isRecord(error['context']) ? error['context'] : undefined;
  const reason = context === undefined ? undefined : context['reason'];
  const antiBot =
    isFatalCaptureCode(code) || (typeof reason === 'string' && ANTI_BOT_REASONS.has(reason));
  if (!antiBot) {
    return undefined;
  }
  const message = errorMessageOf(error);
  return {
    ...(code === undefined ? {} : { code }),
    ...(message.length === 0 ? {} : { message }),
  };
}

const NON_RETRYABLE_TASK_CODES: ReadonlySet<string> = new Set([
  'RATE_LIMITED',
  'FORBIDDEN',
  'CAPTCHA',
  'BLOCKED',
  'AUTH_STATE_MISMATCH',
  'TASK_CANCELLED',
  'INVALID_INPUT',
  'MARKET_MISMATCH',
  'MARKET_UNVERIFIED',
  'NOT_IMPLEMENTED',
  'LOGIN_REQUIRED',
]);
const NON_RETRYABLE_TASK_REASONS: ReadonlySet<string> = new Set([
  'captcha',
  'access_denied',
  'challenge',
  'rate_limited',
  'too_many_requests',
]);

export function errorReasonOf(error: unknown): string | undefined {
  if (!isRecord(error)) {
    return undefined;
  }
  const context = isRecord(error['context']) ? error['context'] : undefined;
  const reason = context?.['reason'];
  return typeof reason === 'string' ? reason : undefined;
}

export function codeFromReason(reason: string | undefined): string | undefined {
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

export function failureCodeFromError(error: unknown): string {
  const code = errorCodeOf(error);
  if (code !== undefined) {
    return code;
  }
  return codeFromReason(errorReasonOf(error)) ?? 'EXTRACTION_FAILED';
}

export function isRetryableTaskError(error: unknown): boolean {
  const code = failureCodeFromError(error);
  if (NON_RETRYABLE_TASK_CODES.has(code)) {
    return false;
  }
  const reason = errorReasonOf(error);
  if (reason !== undefined && NON_RETRYABLE_TASK_REASONS.has(reason)) {
    return false;
  }
  if (isRecord(error) && error['retryable'] === false) {
    return false;
  }
  return true;
}
