import { AppError } from '@openscout/shared';

/**
 * Maps a transport/tool failure to a stable `AppError` code (spec §5.7).
 *
 * The remote server's message is never propagated: it may echo a header value
 * or a query secret. Only the shape of the failure is used, so the code is the
 * contract and the message stays generic.
 */
export type McpErrorCode =
  | 'MCP_TIMEOUT'
  | 'MCP_AUTH_FAILED'
  | 'MCP_QUOTA_EXCEEDED'
  | 'MCP_SERVER_UNAVAILABLE';

export interface McpFailure {
  code: McpErrorCode;
  message: string;
}

function statusOf(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const direct = (error as { status?: unknown }).status;
  if (typeof direct === 'number') return direct;
  const statusCode = (error as { statusCode?: unknown }).statusCode;
  if (typeof statusCode === 'number') return statusCode;
  const response = (error as { response?: { status?: unknown } }).response;
  if (typeof response?.status === 'number') return response.status;
  return undefined;
}

function textOf(error: unknown): string {
  if (typeof error !== 'object' || error === null) return '';
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code.toUpperCase() : '';
}

/** Classifies a thrown transport/tool error without inspecting its message. */
export function classifyMcpFailure(error: unknown): McpFailure {
  const status = statusOf(error);
  const code = textOf(error);

  if (status === 401 || status === 403) {
    return { code: 'MCP_AUTH_FAILED', message: 'MCP server rejected the credential' };
  }
  if (status === 429) {
    return { code: 'MCP_QUOTA_EXCEEDED', message: 'MCP server quota or rate limit reached' };
  }

  if (
    code.includes('TIMEOUT') ||
    code.includes('TIMEDOUT') ||
    code.includes('ABORT') ||
    (error instanceof Error && /timed? ?out/i.test(error.name))
  ) {
    return { code: 'MCP_TIMEOUT', message: 'MCP server did not respond in time' };
  }

  if (
    code.includes('ECONNREFUSED') ||
    code.includes('ENOTFOUND') ||
    code.includes('EHOSTUNREACH')
  ) {
    return { code: 'MCP_SERVER_UNAVAILABLE', message: 'MCP server is unreachable' };
  }

  if (error instanceof AppError) {
    // Already classified (e.g. the per-run budget); re-raise untouched so its
    // specific message survives.
    throw error;
  }

  return { code: 'MCP_SERVER_UNAVAILABLE', message: 'MCP server call failed' };
}

/** Wraps a failure into an `AppError`, preserving an already-classified one. */
export function toMcpAppError(error: unknown, context?: Record<string, unknown>): AppError {
  const failure = classifyMcpFailure(error);
  return new AppError(failure.code, failure.message, {
    retryable: failure.code !== 'MCP_AUTH_FAILED',
    ...(context === undefined ? {} : { context }),
  });
}
