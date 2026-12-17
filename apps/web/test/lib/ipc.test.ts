import { serializeIpcError } from '@openscout/contracts';
import { describe, expect, it } from 'vitest';

import { IpcClientError, normalizeIpcError } from '../../src/lib/ipc';

describe('normalizeIpcError', () => {
  it.each([
    {
      code: 'INVALID_INPUT',
      message: 'Invalid input for IPC channel "settings.update"',
      retryable: false,
    },
    {
      code: 'NOT_IMPLEMENTED',
      message: 'research.create is not implemented yet',
      retryable: false,
    },
    {
      code: 'RATE_LIMITED',
      message: 'slow down',
      retryable: true,
      context: { retryAfterMs: 1000 },
    },
  ] as const)('preserves $code and retryable=$retryable for the web client', (payload) => {
    const encoded = serializeIpcError(payload);
    const error = normalizeIpcError(new Error(encoded));

    expect(error).toBeInstanceOf(IpcClientError);
    expect(error).toMatchObject({
      code: payload.code,
      message: payload.message,
      retryable: payload.retryable,
    });
    if ('context' in payload) {
      expect(error.context).toEqual(payload.context);
    }
  });

  it('maps an unmarked error to an opaque INTERNAL_ERROR', () => {
    const error = normalizeIpcError(new Error('raw transport failure'));

    expect(error).toMatchObject({ code: 'INTERNAL_ERROR', retryable: false });
    expect(error).toBeInstanceOf(IpcClientError);
  });
});
