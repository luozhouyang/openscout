import { IPC_ERROR_PREFIX, serializeIpcError } from '@product-scout/contracts';
import { describe, expect, it, vi } from 'vitest';

import { createApi, type IpcRendererLike } from '../../preload/api';

type Listener = (event: unknown, ...args: unknown[]) => void;

function fakeRenderer(overrides: Partial<IpcRendererLike> = {}): IpcRendererLike {
  return {
    invoke: vi.fn(async () => undefined),
    on: vi.fn(),
    removeListener: vi.fn(),
    ...overrides,
  };
}

describe('preload api surface', () => {
  it('exposes only invoke, on, app, extension, agent, update and social helpers', () => {
    const api = createApi(fakeRenderer());

    expect(Object.keys(api).sort()).toEqual([
      'agent',
      'app',
      'extension',
      'invoke',
      'on',
      'social',
      'update',
    ]);
    expect(Object.keys(api.app)).toEqual(['getInfo']);
    expect(Object.keys(api.extension).sort()).toEqual([
      'getStatus',
      'openStorePage',
      'respondPairing',
      'revokePairing',
    ]);
    expect(Object.keys(api.agent).sort()).toEqual(['chat', 'getSession', 'listSessions']);
    expect(Object.keys(api.agent.chat).sort()).toEqual(['cancel', 'reconnect', 'start']);
    expect(Object.keys(api.social).sort()).toEqual([
      'cancelCapture',
      'getCapture',
      'listCaptures',
      'listComments',
      'listPosts',
      'onCaptureUpdated',
      'startCapture',
      'startSession',
    ]);
    expect(api).not.toHaveProperty('ipcRenderer');
    expect(api).not.toHaveProperty('require');
    expect(api).not.toHaveProperty('process');
  });

  it('unsubscribes the exact wrapped listener it registered', () => {
    const listeners = new Map<string, Listener>();
    const on = vi.fn((channel: string, listener: Listener) => {
      listeners.set(channel, listener);
    });
    const removeListener = vi.fn((channel: string, listener: Listener) => {
      expect(listeners.get(channel)).toBe(listener);
      listeners.delete(channel);
    });
    const api = createApi(fakeRenderer({ on, removeListener }));
    const handler = vi.fn();

    const unsubscribe = api.on('research.task.progress', handler);
    const wrapped = listeners.get('research.task.progress');
    expect(wrapped).toBeDefined();

    const payload = { taskId: 'task-1', status: 'running', progress: 0.5 };
    wrapped?.({}, payload);
    expect(handler).toHaveBeenCalledWith(payload);

    unsubscribe();
    expect(removeListener).toHaveBeenCalledWith('research.task.progress', wrapped);
  });

  it('leaves structured errors encoded for the renderer to decode once', async () => {
    const encoded = serializeIpcError({
      code: 'NOT_IMPLEMENTED',
      message: 'research.create is not implemented yet',
      retryable: false,
    });
    const invoke = vi.fn(async () => {
      throw new Error(`Error invoking remote method 'research.create': ${encoded}`);
    });
    const api = createApi(fakeRenderer({ invoke }));

    const error = await api
      .invoke('research.create', { goal: 'wall art', platforms: ['etsy'] })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(IPC_ERROR_PREFIX);
    expect((error as Error).message).toContain(encoded);
  });

  it('delegates extension helpers to their contract channels', async () => {
    const invoke = vi.fn(async () => ({ installed: true }));
    const api = createApi(fakeRenderer({ invoke }));

    await api.extension.getStatus();
    await api.extension.revokePairing();
    await api.extension.respondPairing({ requestId: 'request-1', approve: true });

    expect(invoke.mock.calls).toEqual([
      ['extension.getStatus', undefined],
      ['extension.revokePairing', undefined],
      ['extension.respondPairing', { requestId: 'request-1', approve: true }],
    ]);
  });

  it('delegates update helpers to their contract channels', async () => {
    const status = {
      state: 'idle',
      currentVersion: '0.1.0',
      installable: false,
      channel: 'stable',
    };
    const invoke = vi.fn(async () => status);
    const api = createApi(fakeRenderer({ invoke }));

    await api.update.getStatus();
    await api.update.check();
    await api.update.install();
    await api.update.openReleasePage();
    await api.extension.openStorePage();

    expect(invoke.mock.calls).toEqual([
      ['update.getStatus', undefined],
      ['update.check', undefined],
      ['update.install', undefined],
      ['update.openReleasePage', undefined],
      ['extension.openStorePage', undefined],
    ]);
  });

  it('delegates app.getInfo to the app.getInfo channel', async () => {
    const invoke = vi.fn(async () => ({
      name: 'Product Intelligence',
      version: '0.1.0',
      isPackaged: false,
      platform: 'darwin',
      userDataPath: '/tmp/pi',
    }));
    const api = createApi(fakeRenderer({ invoke }));

    await expect(api.app.getInfo()).resolves.toMatchObject({ version: '0.1.0' });
    expect(invoke).toHaveBeenCalledWith('app.getInfo', undefined);
  });

  it('delegates social capture helpers to their contract channels', async () => {
    const invoke = vi.fn(async () => undefined);
    const api = createApi(fakeRenderer({ invoke }));
    const start = {
      platform: 'reddit' as const,
      target: { kind: 'search' as const, query: 'ceramic mug' },
      depth: 'posts_metrics' as const,
      subject: { type: 'keyword' as const, id: 'keyword-1' },
    };

    await api.social.startCapture(start);
    await api.social.startSession({
      platform: 'pinterest',
      query: 'ceramic mug',
      subject: { type: 'keyword', id: 'keyword-1' },
    });
    await api.social.cancelCapture({ runId: 'run-1' });
    await api.social.getCapture({ runId: 'run-1', postLimit: 10 });
    await api.social.listCaptures();
    await api.social.listCaptures({ status: 'running' });
    await api.social.listPosts({ platform: 'reddit' });
    await api.social.listComments({ postId: 'post-1' });

    expect(invoke.mock.calls).toEqual([
      ['social.startCapture', start],
      [
        'social.startSession',
        {
          platform: 'pinterest',
          query: 'ceramic mug',
          subject: { type: 'keyword', id: 'keyword-1' },
        },
      ],
      ['social.cancelCapture', { runId: 'run-1' }],
      ['social.getCapture', { runId: 'run-1', postLimit: 10 }],
      ['social.listCaptures', {}],
      ['social.listCaptures', { status: 'running' }],
      ['social.listPosts', { platform: 'reddit' }],
      ['social.listComments', { postId: 'post-1' }],
    ]);
  });

  it('subscribes to social capture updates and unsubscribes the wrapped listener', () => {
    const listeners = new Map<string, Listener>();
    const on = vi.fn((channel: string, listener: Listener) => {
      listeners.set(channel, listener);
    });
    const removeListener = vi.fn();
    const api = createApi(fakeRenderer({ on, removeListener }));
    const handler = vi.fn();

    const unsubscribe = api.social.onCaptureUpdated(handler);
    const wrapped = listeners.get('social.capture.updated');
    expect(wrapped).toBeDefined();

    const payload = { id: 'run-1', status: 'running' };
    wrapped?.({}, payload);
    expect(handler).toHaveBeenCalledWith(payload);

    unsubscribe();
    expect(removeListener).toHaveBeenCalledWith('social.capture.updated', wrapped);
  });

  it('delegates agent chat helpers to their contract channels', async () => {
    const invoke = vi.fn(async () => undefined);
    const api = createApi(fakeRenderer({ invoke }));
    const input = {
      sessionId: 's1',
      messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }],
      trigger: 'submit-message' as const,
    };

    await api.agent.chat.start(input);
    await api.agent.chat.cancel({ sessionId: 's1', runId: 'r1' });
    await api.agent.chat.reconnect({ sessionId: 's1' });
    await api.agent.listSessions();
    await api.agent.getSession({ sessionId: 's1' });

    expect(invoke.mock.calls).toEqual([
      ['agent.chat.start', input],
      ['agent.chat.cancel', { sessionId: 's1', runId: 'r1' }],
      ['agent.chat.reconnect', { sessionId: 's1' }],
      ['agent.listSessions', undefined],
      ['agent.getSession', { sessionId: 's1' }],
    ]);
  });
});
