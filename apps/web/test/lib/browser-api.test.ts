import { serializeIpcError } from '@openscout/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createBrowserApi, type BrowserSocketLike } from '../../src/lib/browser-api.ts';

class FakeSocket implements BrowserSocketLike {
  readyState = 1;
  sent: string[] = [];
  closed = false;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  constructor(readonly url: string) {}

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
  }

  emitMessage(data: unknown): void {
    this.onmessage?.({ data: JSON.stringify(data) } as MessageEvent);
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

afterEach(() => {
  Reflect.deleteProperty(window, 'openscout');
});

describe('createBrowserApi', () => {
  it('sends REST requests and returns the JSON body', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ name: 'OpenScout' }),
    ) as unknown as typeof fetch;
    const api = createBrowserApi({
      fetchImpl,
      createSocket: () => new FakeSocket('ws://test/ws/ui'),
    });
    await expect(api.app.getInfo()).resolves.toEqual({ name: 'OpenScout' });
    expect(fetchImpl).toHaveBeenCalledWith(
      '/api/app/info',
      expect.objectContaining({
        method: 'GET',
        credentials: 'same-origin',
        headers: {
          'x-openscout-client': 'web',
        },
      }),
    );
  });

  it('throws serialized structured errors that the IPC layer can decode', async () => {
    const payload = {
      code: 'INVALID_INPUT',
      message: 'bad input',
      retryable: false,
      context: { field: 'id' },
    };
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ error: payload }, 400),
    ) as unknown as typeof fetch;
    const api = createBrowserApi({
      fetchImpl,
      createSocket: () => new FakeSocket('ws://test/ws/ui'),
    });
    const error = (await api
      .invoke('app.getInfo', undefined)
      .catch((caught: unknown) => caught)) as Error;
    expect(error.message).toBe(serializeIpcError(payload));
    expect(error.message).toContain('__PI_IPC_ERROR__:');
  });

  it('opens the report file endpoint after reports.open succeeds', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ opened: true })) as unknown as typeof fetch;
    const opened: string[] = [];
    const api = createBrowserApi({
      fetchImpl,
      createSocket: () => new FakeSocket('ws://test/ws/ui'),
      openWindow: (url) => opened.push(url),
    });
    await api.invoke('reports.open', { reportId: 'report/with space' });
    expect(fetchImpl).toHaveBeenCalledWith(
      '/api/reports/report%2Fwith%20space/open',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(opened).toEqual(['/api/reports/report%2Fwith%20space/file']);
  });

  it('opens the extension store URL through the browser adapter', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ ok: true })) as unknown as typeof fetch;
    const opened: string[] = [];
    const api = createBrowserApi({
      fetchImpl,
      createSocket: () => new FakeSocket('ws://test/ws/ui'),
      openWindow: (url) => opened.push(url),
    });
    await expect(api.extension.openStorePage()).resolves.toEqual({ ok: true });
    expect(opened).toHaveLength(1);
    expect(opened[0]).toContain('chromewebstore');
  });

  it('dispatches websocket events to subscribers and stops after unsubscribe', async () => {
    let socket: FakeSocket | undefined;
    const api = createBrowserApi({
      fetchImpl: vi.fn() as unknown as typeof fetch,
      createSocket: (url) => {
        socket = new FakeSocket(url);
        return socket;
      },
      location: { protocol: 'http:', host: '127.0.0.1:47831' },
    });
    const received: unknown[] = [];
    const unsubscribe = api.on('extension.statusChanged', (payload) => received.push(payload));
    expect(socket?.url).toBe('ws://127.0.0.1:47831/ws/ui');
    socket?.emitMessage({
      type: 'event',
      event: 'extension.statusChanged',
      payload: { installed: true, connected: true, auth: 'paired' },
    });
    socket?.emitMessage({ type: 'event', event: 'other.event', payload: {} });
    expect(received).toEqual([{ installed: true, connected: true, auth: 'paired' }]);
    unsubscribe();
    socket?.emitMessage({
      type: 'event',
      event: 'extension.statusChanged',
      payload: { installed: true, connected: true, auth: 'unpaired' },
    });
    expect(received).toEqual([{ installed: true, connected: true, auth: 'paired' }]);
  });
});
