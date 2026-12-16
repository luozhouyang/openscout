import { AppError } from '@openscout/shared';
import { describe, expect, it } from 'vitest';

import { classifyMcpFailure, toMcpAppError } from './errors.ts';

describe('classifyMcpFailure', () => {
  it('maps auth statuses without echoing the server message', () => {
    expect(classifyMcpFailure({ status: 401, message: 'token sk-live-123 rejected' })).toEqual({
      code: 'MCP_AUTH_FAILED',
      message: 'MCP server rejected the credential',
    });
    expect(classifyMcpFailure({ status: 403 })).toMatchObject({ code: 'MCP_AUTH_FAILED' });
  });

  it('maps 429 to a quota code', () => {
    expect(classifyMcpFailure({ response: { status: 429 } })).toMatchObject({
      code: 'MCP_QUOTA_EXCEEDED',
    });
  });

  it('maps timeouts and transport failures', () => {
    expect(classifyMcpFailure({ code: 'ETIMEDOUT' })).toMatchObject({ code: 'MCP_TIMEOUT' });
    expect(classifyMcpFailure({ code: 'ECONNREFUSED' })).toMatchObject({
      code: 'MCP_SERVER_UNAVAILABLE',
    });
    expect(classifyMcpFailure({ code: 'ENOTFOUND' })).toMatchObject({
      code: 'MCP_SERVER_UNAVAILABLE',
    });
  });

  it('defaults to unavailable for an unknown failure', () => {
    expect(classifyMcpFailure(new Error('boom'))).toMatchObject({
      code: 'MCP_SERVER_UNAVAILABLE',
    });
  });

  it('re-raises an already-classified AppError instead of relabelling it', () => {
    const original = new AppError('MCP_RATE_LIMITED', 'budget exhausted');
    expect(() => classifyMcpFailure(original)).toThrow(original);
  });
});

describe('toMcpAppError', () => {
  it('builds a retryable AppError and keeps the context', () => {
    const error = toMcpAppError({ code: 'ETIMEDOUT' }, { serverId: 'ss' });
    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({
      code: 'MCP_TIMEOUT',
      retryable: true,
      context: { serverId: 'ss' },
    });
  });

  it('marks an auth failure non-retryable', () => {
    expect(toMcpAppError({ status: 401 })).toMatchObject({
      code: 'MCP_AUTH_FAILED',
      retryable: false,
    });
  });
});
