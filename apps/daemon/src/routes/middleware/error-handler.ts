import type { ErrorHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { Logger } from 'pino';

import { isAppError } from '@openscout/shared';

import type { ApiErrorBody } from '../validation.ts';

function statusForCode(code: string): ContentfulStatusCode {
  switch (code) {
    case 'INVALID_INPUT':
    case 'INVALID_DATA':
    case 'CONTRACT_REFUSED':
      return 400;
    case 'AUTH_STATE_MISMATCH':
      return 401;
    case 'FORBIDDEN':
    case 'RESEARCH_FORBIDDEN':
      return 403;
    case 'NOT_FOUND':
    case 'RESEARCH_NOT_FOUND':
      return 404;
    case 'RATE_LIMITED':
    case 'MCP_RATE_LIMITED':
      return 429;
    case 'NOT_IMPLEMENTED':
      return 501;
    case 'BROWSER_DISCONNECTED':
    case 'CONNECTOR_UNAVAILABLE':
    case 'MCP_SERVER_UNAVAILABLE':
      return 503;
    default:
      return 500;
  }
}

function statusForMessage(code: string, message: string): ContentfulStatusCode {
  if (statusForCode(code) === 400 && /(?:^|\b)[A-Z_]+_NOT_FOUND\b|\bnot found\b/i.test(message)) {
    return 404;
  }
  return statusForCode(code);
}

function errorBody(
  code: string,
  message: string,
  retryable: boolean,
  context?: Record<string, unknown>,
): ApiErrorBody {
  return {
    code,
    message,
    retryable,
    ...(context === undefined ? {} : { context }),
  };
}

export function apiErrorHandler(logger?: Logger): ErrorHandler {
  return (error, c) => {
    if (isAppError(error)) {
      return c.json(
        {
          error: errorBody(error.code, error.message, error.retryable, error.context),
        },
        statusForMessage(error.code, error.message),
      );
    }
    if (error instanceof HTTPException) {
      const status = error.status as ContentfulStatusCode;
      return c.json(
        {
          error: errorBody(
            status === 404 ? 'NOT_FOUND' : 'INVALID_INPUT',
            error.message || 'Request failed',
            false,
          ),
        },
        status,
      );
    }
    logger?.error({ err: error }, 'unhandled daemon API error');
    return c.json(
      { error: errorBody('INTERNAL_ERROR', 'An unexpected error occurred', false) },
      500,
    );
  };
}
