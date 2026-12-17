import { describe, expect, it } from 'vitest';
import { parseIpcError, serializeIpcError } from '@openscout/contracts';

import { createBindingApi, normalizeBindingError, wrapBindingCall } from '../../src/lib/binding-api';
import {
  IpcClientError,
  isIpcClientError,
  normalizeIpcError,
} from '../../src/lib/ipc';

describe('binding error bridge', () => {
  it('produces the same IpcClientError shape as normalizeIpcError', async () => {
    const payload = {
      code: 'NOT_FOUND' as const,
      message: 'report not found',
      retryable: false,
      context: { reportId: 'r1' },
    };
    const encoded = serializeIpcError(payload);

    const direct = normalizeIpcError(new Error(encoded));
    const bridged = normalizeBindingError(new Error(encoded));
    const wrapped = await wrapBindingCall(async () => {
      throw new Error(encoded);
    }).catch((error: unknown) => error);

    for (const candidate of [direct, bridged, wrapped]) {
      expect(candidate).toBeInstanceOf(IpcClientError);
      expect(isIpcClientError(candidate)).toBe(true);
      expect(candidate).toMatchObject(payload);
      expect(Object.keys(candidate as object).sort()).toEqual(
        Object.keys(direct).sort(),
      );
    }
  });

  it('parses structured errors across the binding adapter boundary', async () => {
    const encoded = serializeIpcError({
      code: 'NETWORK_ERROR',
      message: 'upstream unavailable',
      retryable: true,
      context: { attempts: 3 },
    });
    expect(parseIpcError(new Error(encoded))).toMatchObject({
      code: 'NETWORK_ERROR',
      retryable: true,
    });

    const error = await createBindingApi({
      system: {
        OpenReleasePage: () => Promise.reject(encoded),
      },
    })
      .update.openReleasePage()
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(IpcClientError);
    expect(error).toMatchObject({
      name: 'IpcClientError',
      code: 'NETWORK_ERROR',
      message: 'upstream unavailable',
      retryable: true,
      context: { attempts: 3 },
    });
  });

  it('uses a stable fallback message for empty opaque errors', async () => {
    const error = await wrapBindingCall(async () => {
      throw new Error('');
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(IpcClientError);
    expect(error).toMatchObject({
      code: 'INTERNAL_ERROR',
      message: 'IPC request failed',
      retryable: false,
    });
  });

  it('handles non-Error thrown values and preserves existing IpcClientError', async () => {
    const fromNumber = normalizeBindingError(12345);
    expect(fromNumber).toBeInstanceOf(IpcClientError);
    expect(fromNumber.code).toBe('INTERNAL_ERROR');
    expect(fromNumber.message).toBe('12345');

    const existing = new IpcClientError({
      code: 'INVALID_INPUT',
      message: 'cancelled',
      retryable: false,
    });
    expect(normalizeBindingError(existing)).toBe(existing);
  });
});
