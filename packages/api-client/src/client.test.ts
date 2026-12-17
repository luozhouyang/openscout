import { describe, expect, it, vi } from 'vitest';

import { createApiClient, type ApiSocketLike } from './index.ts';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

class FakeSocket implements ApiSocketLike {
  readyState = 1;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  constructor(readonly url: string) {}

  send(): void {}

  close(): void {
    this.readyState = 3;
  }

  emit(data: unknown): void {
    this.onmessage?.({ data: JSON.stringify(data) } as MessageEvent);
  }
}

describe('createApiClient', () => {
  it('builds REST requests from resource operations', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ items: [], total: 0 })) as unknown as typeof fetch;
    const client = createApiClient({ fetchImpl });
    await expect(client.products.list({ limit: 20 })).resolves.toEqual({ items: [], total: 0 });
    expect(fetchImpl).toHaveBeenCalledWith(
      '/api/products?limit=20',
      expect.objectContaining({
        method: 'GET',
        credentials: 'same-origin',
        headers: { 'x-openscout-client': 'web' },
      }),
    );
  });

  it('sends JSON bodies and handles 204 responses', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ id: 'task-1' }, 201))
      .mockResolvedValueOnce(new Response(null, { status: 204 })) as unknown as typeof fetch;
    const client = createApiClient({ fetchImpl });
    await expect(
      client.research.create({ goal: 'wall art', platforms: ['etsy'] }),
    ).resolves.toMatchObject({
      id: 'task-1',
    });
    expect(fetchImpl).toHaveBeenNthCalledWith(
      1,
      '/api/research',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ goal: 'wall art', platforms: ['etsy'] }),
        headers: {
          'x-openscout-client': 'web',
          'content-type': 'application/json',
        },
      }),
    );
    await expect(client.research.delete({ id: 'task-1' })).resolves.toBeUndefined();
  });

  it('throws structured ApiError values', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(
        { error: { code: 'INVALID_INPUT', message: 'bad input', retryable: false } },
        400,
      ),
    ) as unknown as typeof fetch;
    const client = createApiClient({ fetchImpl });
    const error = await client.app.getInfo().catch((caught: unknown) => caught);
    expect(error).toMatchObject({
      name: 'ApiError',
      code: 'INVALID_INPUT',
      message: 'bad input',
      retryable: false,
    });
  });

  it('subscribes to validated UI websocket events', () => {
    let socket: FakeSocket | undefined;
    const client = createApiClient({
      fetchImpl: vi.fn() as unknown as typeof fetch,
      createSocket: (url) => {
        socket = new FakeSocket(url);
        return socket;
      },
      location: { protocol: 'http:', host: '127.0.0.1:47831' },
    });
    const received: unknown[] = [];
    const unsubscribe = client.on('extension.statusChanged', (payload) => received.push(payload));
    expect(socket?.url).toBe('ws://127.0.0.1:47831/ws/ui');
    socket?.emit({
      type: 'event',
      event: 'extension.statusChanged',
      payload: { installed: true, connected: true, auth: 'unpaired' },
    });
    expect(received).toEqual([{ installed: true, connected: true, auth: 'unpaired' }]);
    unsubscribe();
    client.dispose();
  });
});
