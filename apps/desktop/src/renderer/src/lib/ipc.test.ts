import { serializeIpcError } from '@openscout/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createApi, type IpcRendererLike } from '../../../preload/api';
import { invokeIpc, IpcClientError } from './ipc';

function installPreload(error: unknown): void {
  const ipcRenderer: IpcRendererLike = {
    invoke: vi.fn(async () => {
      throw error;
    }),
    on: vi.fn(),
    removeListener: vi.fn(),
  };
  window.openscout = createApi(ipcRenderer);
}

afterEach(() => {
  Reflect.deleteProperty(window, 'openscout');
});

describe('invokeIpc error round-trip', () => {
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
  ] as const)(
    'preserves $code and retryable=$retryable across preload -> renderer',
    async (payload) => {
      const encoded = serializeIpcError(payload);
      installPreload(new Error(`Error invoking remote method 'x': ${encoded}`));

      const error = await invokeIpc('research.create', {
        goal: 'wall art',
        platforms: ['etsy'],
      }).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(IpcClientError);
      expect(error).toMatchObject({
        code: payload.code,
        message: payload.message,
        retryable: payload.retryable,
      });
      if ('context' in payload) {
        expect((error as IpcClientError).context).toEqual(payload.context);
      }
    },
  );

  it('maps an unmarked error to an opaque INTERNAL_ERROR', async () => {
    installPreload(new Error('raw transport failure'));

    const error = await invokeIpc('app.getInfo', undefined).catch((caught: unknown) => caught);

    expect(error).toMatchObject({ code: 'INTERNAL_ERROR', retryable: false });
    expect(error).toBeInstanceOf(IpcClientError);
  });
});
