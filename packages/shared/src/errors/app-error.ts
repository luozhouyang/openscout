/**
 * Error codes shared across every module (architecture §18.1), plus the
 * application-layer codes used by the desktop shell and IPC boundary.
 */
export type AppErrorCode =
  | 'CONNECTOR_UNAVAILABLE'
  | 'CONNECTOR_UNSUPPORTED'
  | 'RATE_LIMITED'
  | 'BROWSER_DISCONNECTED'
  | 'EXTRACTION_FAILED'
  | 'CAPTCHA'
  | 'BLOCKED'
  | 'FORBIDDEN'
  | 'AUTH_STATE_MISMATCH'
  | 'MARKET_MISMATCH'
  | 'MARKET_UNVERIFIED'
  | 'INVALID_DATA'
  | 'DATABASE_ERROR'
  | 'AGENT_ERROR'
  | 'MODEL_ERROR'
  | 'MCP_SERVER_UNAVAILABLE'
  | 'MCP_AUTH_FAILED'
  | 'MCP_RATE_LIMITED'
  | 'MCP_QUOTA_EXCEEDED'
  | 'MCP_TIMEOUT'
  | 'MCP_TOOL_NAME_TOO_LONG'
  | 'TASK_CANCELLED'
  | 'CONTRACT_REFUSED'
  | 'RESEARCH_NOT_FOUND'
  | 'RESEARCH_FORBIDDEN'
  | 'INVALID_INPUT'
  | 'NOT_IMPLEMENTED'
  | 'INTERNAL_ERROR';

export interface AppErrorOptions {
  /** Whether the failed operation may be retried. Defaults to `false`. */
  retryable?: boolean;
  /** Structured, serializable diagnostic data. Never include secrets. */
  context?: Record<string, unknown>;
  /** Underlying cause, kept out of serialized payloads. */
  cause?: unknown;
}

export class AppError extends Error {
  readonly code: AppErrorCode;
  readonly retryable: boolean;
  readonly context?: Record<string, unknown>;

  constructor(code: AppErrorCode, message: string, options: AppErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'AppError';
    this.code = code;
    this.retryable = options.retryable ?? false;
    if (options.context !== undefined) {
      this.context = options.context;
    }
  }
}

/** Narrows an unknown value to `AppError` across module boundaries. */
export function isAppError(value: unknown): value is AppError {
  return value instanceof AppError;
}
