import { REDACTED } from '@openscout/shared';
import { join } from 'node:path';
import pino, { type DestinationStream, type LogFn, type Logger, type LoggerOptions } from 'pino';

/**
 * Keys whose values must never reach a log file: credentials (`apiKey`,
 * `authorization`, tokens, cookies, passwords) and complete page payloads
 * (`html`, `pageContent`, response bodies). Matching is case-insensitive and
 * applies at every depth.
 *
 * The trailing alphanumeric guard keeps benign counters/identifiers such as
 * `tokenCount`, `sessionId` and `contentType` visible while still matching
 * `apiKey`, `pageText` and `rawPage`.
 */
const CREDENTIAL_KEY_PATTERN =
  /(api[-_]?key|access[-_]?key|private[-_]?key|token|authorization|cookie|password|passwd|secret|credential|session)(?![A-Za-z0-9])/i;
const CONTENT_KEY_PATTERN =
  /(html|page(?:[-_]?(?:content|text|body|html))?|raw(?:[-_]?(?:content|page|html))?|text[-_]?content|body(?:[-_]?(?:text|content|html))?|content|markdown)(?![A-Za-z0-9])/i;

function isSensitiveKey(key: string): boolean {
  return CREDENTIAL_KEY_PATTERN.test(key) || CONTENT_KEY_PATTERN.test(key);
}

const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const API_KEY_PATTERN = /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}/gi;

const CIRCULAR = '[Circular]';

export interface CreateLoggerOptions {
  /** Directory that receives daily rotating `app.*.log` files. */
  logsDir: string;
  /** Defaults to `LOG_LEVEL`, then `PI_LOG_LEVEL`, then `info`. */
  level?: string;
  /** Bound to every record from the returned logger as a child logger. */
  module?: string;
  /**
   * Test/advanced injection point. When provided the pino-roll transport is
   * skipped so callers can capture records synchronously.
   */
  destination?: DestinationStream;
}

function redactString(value: string): string {
  return value.replace(BEARER_PATTERN, `Bearer ${REDACTED}`).replace(API_KEY_PATTERN, REDACTED);
}

function sanitizeError(error: Error): Record<string, unknown> {
  const candidate = error as Error & {
    code?: unknown;
    retryable?: unknown;
  };
  return {
    name: error.name,
    ...(typeof candidate.code === 'string' ? { code: candidate.code } : {}),
    message: redactString(error.message),
    ...(typeof candidate.retryable === 'boolean' ? { retryable: candidate.retryable } : {}),
  };
}

function sanitizeUrl(value: URL): string {
  const safe = new URL(value.toString());
  safe.username = '';
  safe.password = '';
  safe.hash = '';
  for (const key of [...safe.searchParams.keys()]) {
    if (isSensitiveKey(key)) {
      safe.searchParams.set(key, REDACTED);
    }
  }
  return safe.toString();
}

function redactHeaders(value: Headers, ancestors: readonly object[]): unknown {
  const headers: Record<string, string> = {};
  for (const [key, entry] of value.entries()) {
    headers[key] = entry;
  }
  return redact(headers, ancestors);
}

function redact(value: unknown, ancestors: readonly object[]): unknown {
  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === 'string') {
    return redactString(value);
  }

  if (typeof value !== 'object') {
    return value;
  }

  if (ancestors.includes(value)) {
    return CIRCULAR;
  }

  const nextAncestors = [...ancestors, value];

  if (value instanceof Error) {
    return sanitizeError(value);
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (value instanceof ArrayBuffer || value instanceof Uint8Array) {
    return `[Binary data: ${value.byteLength} bytes]`;
  }

  if (value instanceof URL) {
    return sanitizeUrl(value);
  }

  if (typeof Headers !== 'undefined' && value instanceof Headers) {
    return redactHeaders(value, nextAncestors);
  }

  if (value instanceof Map) {
    const result: Record<string, unknown> = {};
    for (const [key, entry] of value.entries()) {
      const safeKey = redactString(String(key));
      result[safeKey] = isSensitiveKey(safeKey) ? REDACTED : redact(entry, nextAncestors);
    }
    return result;
  }

  if (value instanceof Set) {
    return [...value.values()].map((entry) => redact(entry, nextAncestors));
  }

  if (Array.isArray(value)) {
    return value.map((item) => redact(item, nextAncestors));
  }

  // Walk own enumerable properties for every object, including class
  // instances, so a custom class cannot smuggle a secret through verbatim.
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    result[key] = isSensitiveKey(key) ? REDACTED : redact(entry, nextAncestors);
  }
  return result;
}

/**
 * Returns a deep, log-safe copy of `value`.
 *
 * Credential-shaped keys and full page bodies become `[REDACTED]`; Error
 * instances are reduced to `name`, `code`, `message` and `retryable` (no
 * stack); bearer tokens and API-key-shaped strings in messages are censored.
 * Dates become ISO strings, binary buffers are summarized, and Map/Set/Headers/
 * URL and class instances are copied property-by-property. The input is never
 * mutated.
 */
export function redactForLog(value: unknown): unknown {
  return redact(value, []);
}

/** Redacts credential-shaped substrings inside a plain string. */
export function redactLogString(value: string): string {
  return redactString(value);
}

function defaultLevel(): string {
  return process.env['LOG_LEVEL'] ?? process.env['PI_LOG_LEVEL'] ?? 'info';
}

/** ISO-8601 timestamp under the `timestamp` key required by §18.2. */
function isoTimestamp(): string {
  return `,"timestamp":"${new Date().toISOString()}"`;
}

function buildOptions(options: CreateLoggerOptions): LoggerOptions {
  return {
    level: options.level ?? defaultLevel(),
    // `null` disables pino's default `pid`/`hostname` base fields; with
    // `exactOptionalPropertyTypes` an explicit `undefined` is not assignable.
    base: null,
    timestamp: isoTimestamp,
    // Defence in depth: the hook below redacts arbitrary nested objects, while
    // these paths cover pino's own bindings/serializers.
    redact: {
      paths: [
        'apiKey',
        'api_key',
        'token',
        'authorization',
        'cookie',
        'password',
        'secret',
        '*.apiKey',
        '*.api_key',
        '*.authorization',
        '*.token',
        '*.cookie',
        '*.password',
        '*.secret',
        'headers.authorization',
        'headers.cookie',
      ],
      censor: REDACTED,
    },
    hooks: {
      logMethod(this: Logger, args: Parameters<LogFn>, method: LogFn): void {
        // Redact *every* argument, not just an object-first record: pino's
        // `logger.info('Bearer …')` and `%s` interpolation arguments also
        // reach the file untouched otherwise.
        for (let index = 0; index < args.length; index += 1) {
          args[index] = redactForLog(args[index]) as never;
        }
        method.apply(this, args);
      },
    },
    ...(options.destination === undefined
      ? {
          transport: {
            target: 'pino-roll',
            options: {
              file: join(options.logsDir, 'app'),
              frequency: 'daily',
              mkdir: true,
            },
          },
        }
      : {}),
  };
}

/**
 * Creates the application logger once per process.
 *
 * Records are JSON with an ISO `timestamp`, no `pid`/`hostname` base fields,
 * and deep redaction of credentials and page bodies. File output rotates daily
 * into `logsDir` via `pino-roll`. Use `logger.child({ module, taskId,
 * connectorId, correlationId, errorCode })` for module/task context.
 */
export function createLogger(options: CreateLoggerOptions): Logger {
  const logger = pino(buildOptions(options), options.destination);
  return options.module === undefined ? logger : logger.child({ module: options.module });
}
