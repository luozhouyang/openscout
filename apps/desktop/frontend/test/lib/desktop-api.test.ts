import { serializeIpcError } from '@openscout/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createBindingApi } from '../../src/lib/binding-api';
import type { BrowserSocketLike } from '../../src/lib/browser-api';
import { createDesktopApiClient } from '../../src/lib/desktop-api';
import { IpcClientError } from '../../src/lib/ipc';

class SilentSocket implements BrowserSocketLike {
  readyState = 1;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  send(): void {}
  close(): void {
    this.readyState = 3;
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function createApiWithMocks(options: {
  fetchImpl?: typeof fetch;
  products?: NonNullable<Parameters<typeof createBindingApi>[0]>['products'];
} = {}) {
  const fetchImpl =
    options.fetchImpl ??
    (vi.fn(async () => jsonResponse({ items: [], total: 0 })) as unknown as typeof fetch);
  const bindings = createBindingApi({
    products: options.products ?? {
      ListProducts: vi.fn().mockResolvedValue({ items: [], total: 0 }),
    },
    openWindow: vi.fn(),
  });
  const api = createDesktopApiClient({
    fetchImpl,
    createSocket: () => new SilentSocket(),
    bindings,
  });
  return { api, fetchImpl };
}

afterEach(() => {
  Reflect.deleteProperty(window, '_wails');
  Reflect.deleteProperty(window, 'openscout');
});

describe('createDesktopApiClient', () => {
  it('routes migrated operations to Wails bindings without HTTP', async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const ListProducts = vi.fn().mockResolvedValue({ items: [], total: 2 });
    const { api } = createApiWithMocks({ fetchImpl, products: { ListProducts } });

    await expect(api.products.list({ query: 'lamp' })).resolves.toEqual({
      items: [],
      total: 2,
    });

    expect(ListProducts).toHaveBeenCalledWith({ query: 'lamp' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('keeps un-migrated resources on the legacy api-client HTTP fallback', async () => {
    const fetchImpl = vi.fn(async (_input?: RequestInfo | URL) => jsonResponse({ niches: [], lastRun: null }));
    const ListProducts = vi.fn();
    const { api } = createApiWithMocks({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      products: { ListProducts },
    });

    await api.dashboard.getSummary();

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(ListProducts).not.toHaveBeenCalled();
    expect(String(fetchImpl.mock.calls[0]?.[0])).toContain('/api/dashboard');
  });

  it('keeps un-migrated operations on a partially migrated resource on legacy HTTP', async () => {
    const fetchImpl = vi.fn(async (_input?: RequestInfo | URL) => jsonResponse({ items: [], total: 0 }));
    const ListProducts = vi.fn();
    const { api } = createApiWithMocks({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      products: { ListProducts },
    });

    await api.products.getReviews({ productId: 'p1' });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(ListProducts).not.toHaveBeenCalled();
    expect(String(fetchImpl.mock.calls[0]?.[0])).toContain('/api/products/p1/reviews');
  });

  it('routes invoke() through bindings for migrated channels and legacy for the rest', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ summary: true }));
    const ListProducts = vi.fn().mockResolvedValue({ items: [], total: 0 });
    const { api } = createApiWithMocks({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      products: { ListProducts },
    });

    await expect(api.invoke('products.list', { limit: 5 })).resolves.toEqual({
      items: [],
      total: 0,
    });
    expect(ListProducts).toHaveBeenCalledWith({ limit: 5 });
    expect(fetchImpl).not.toHaveBeenCalled();

    await expect(api.invoke('dashboard.getSummary', undefined)).resolves.toEqual({
      summary: true,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('normalizes rejected binding calls to IpcClientError on the desktop client', async () => {
    const payload = {
      code: 'NOT_FOUND',
      message: 'platform missing',
      retryable: false,
      context: { id: 'p1' },
    };
    const encoded = serializeIpcError(payload);
    const bindings = createBindingApi({
      platforms: {
        ListPlatforms: vi.fn().mockRejectedValue(new Error(encoded)),
      },
    });
    const api = createDesktopApiClient({
      fetchImpl: vi.fn() as unknown as typeof fetch,
      createSocket: () => new SilentSocket(),
      bindings,
    });

    const error = await api.platforms.list().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(IpcClientError);
    expect(error).toMatchObject(payload);
  });

  it('serializes legacy ApiError responses through invoke() like browser-api', async () => {
    const payload = {
      code: 'INVALID_INPUT',
      message: 'bad query',
      retryable: false,
    };
    const fetchImpl = vi.fn(async () => jsonResponse({ error: payload }, 400));
    const { api } = createApiWithMocks({
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const error = (await api
      .invoke('dashboard.getSummary', undefined)
      .catch((caught: unknown) => caught)) as Error;

    expect(error.message).toBe(serializeIpcError(payload));
  });

  it('uses a supplied event bridge for desktop subscriptions', () => {
    const subscribe = vi.fn(() => vi.fn());
    const { api } = createApiWithMocks();
    const bridged = createDesktopApiClient({
      fetchImpl: vi.fn() as unknown as typeof fetch,
      createSocket: () => new SilentSocket(),
      bindings: createBindingApi({ openWindow: vi.fn() }),
      eventBridge: { subscribe },
    });
    const listener = vi.fn();

    api.on('extension.statusChanged', listener);
    bridged.on('extension.statusChanged', listener);

    expect(subscribe).toHaveBeenCalledWith('extension.statusChanged', listener);
  });
});
