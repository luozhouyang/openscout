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

  it('keeps un-migrated operations on the legacy api-client HTTP fallback', async () => {
    const fetchImpl = vi.fn(async (_input?: RequestInfo | URL) => jsonResponse({}));
    const ListProducts = vi.fn();
    const { api } = createApiWithMocks({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      products: { ListProducts },
    });

    await api.update.install(undefined);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(ListProducts).not.toHaveBeenCalled();
    expect(String(fetchImpl.mock.calls[0]?.[0])).toContain('/api/update/install');
  });

  it('keeps un-migrated operations on a partially migrated resource on legacy HTTP', async () => {
    const fetchImpl = vi.fn(async (_input?: RequestInfo | URL) => jsonResponse({ plan: [] }));
    const ListPosts = vi.fn();
    const bindings = createBindingApi({
      social: { ListPosts },
      openWindow: vi.fn(),
    });
    const api = createDesktopApiClient({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      createSocket: () => new SilentSocket(),
      bindings,
    });

    await api.research.plan({ goal: 'lamps', platforms: ['amazon'] });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(ListPosts).not.toHaveBeenCalled();
    expect(String(fetchImpl.mock.calls[0]?.[0])).toContain('/api/research/plan');
  });

  it('routes invoke() through bindings for migrated channels and legacy for the rest', async () => {
    const fetchImpl = vi.fn(async (_input?: RequestInfo | URL) => jsonResponse({}));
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

    await api.invoke('update.install', undefined);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(String(fetchImpl.mock.calls[0]?.[0])).toContain('/api/update/install');
  });

  it('routes discovery, listings, sellers, evidence and product analysis operations through bindings', async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const GetNiches = vi.fn().mockResolvedValue([]);
    const GetLastRun = vi.fn().mockResolvedValue(null);
    const DiscoverNiches = vi.fn().mockResolvedValue({ niches: [] });
    const ListListings = vi.fn().mockResolvedValue({ items: [], total: 0 });
    const GetSeller = vi.fn().mockResolvedValue({ id: 's1' });
    const GetEvidence = vi.fn().mockResolvedValue({ id: 'e1' });
    const GetReviews = vi.fn().mockResolvedValue({ items: [], total: 0 });
    const GetDemandAnalysis = vi.fn().mockResolvedValue({ productId: 'p1' });
    const bindings = createBindingApi({
      discovery: { GetNiches, GetLastRun, DiscoverNiches },
      listings: { List: ListListings },
      sellers: { Get: GetSeller },
      evidence: { Get: GetEvidence },
      products: { GetReviews, GetDemandAnalysis },
      openWindow: vi.fn(),
    });
    const api = createDesktopApiClient({
      fetchImpl,
      createSocket: () => new SilentSocket(),
      bindings,
    });

    await expect(api.discovery.getNiches()).resolves.toEqual([]);
    await expect(api.discovery.getLastRun()).resolves.toBeNull();
    await expect(
      api.discovery.discoverNiches({ platformId: 'etsy', minClusterSize: 2 }),
    ).resolves.toEqual({ niches: [] });
    await expect(api.listings.list({ platform: 'etsy', limit: 10 })).resolves.toEqual({
      items: [],
      total: 0,
    });
    await expect(api.sellers.get({ sellerId: 's1' })).resolves.toEqual({ id: 's1' });
    await expect(api.evidence.get({ evidenceId: 'e1' })).resolves.toEqual({ id: 'e1' });
    await expect(api.products.getReviews({ productId: 'p1' })).resolves.toEqual({
      items: [],
      total: 0,
    });
    await expect(
      api.products.getDemandAnalysis({
        productId: 'p1',
        marketId: 'US',
        period: { start: '2026-01-01', end: '2026-02-01' },
      }),
    ).resolves.toEqual({ productId: 'p1' });
    expect(GetNiches).toHaveBeenCalledWith();
    expect(GetLastRun).toHaveBeenCalledWith();
    expect(DiscoverNiches).toHaveBeenCalledWith({ platformId: 'etsy', minClusterSize: 2 });
    expect(ListListings).toHaveBeenCalledWith({ platform: 'etsy', limit: 10 });
    expect(GetSeller).toHaveBeenCalledWith({ sellerId: 's1' });
    expect(GetEvidence).toHaveBeenCalledWith({ evidenceId: 'e1' });
    expect(GetReviews).toHaveBeenCalledWith({ productId: 'p1' });
    expect(GetDemandAnalysis).toHaveBeenCalledWith({
      productId: 'p1',
      marketId: 'US',
      period: { start: '2026-01-01', end: '2026-02-01' },
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('routes the newly migrated frontend services through bindings without HTTP', async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const GetSummary = vi.fn().mockResolvedValue({
      available: true,
      counts: {
        platforms: 1,
        listings: 2,
        sellers: 3,
        reviews: 4,
        opportunities: 5,
        researchTasks: 6,
      },
      recentTasks: [],
      topOpportunities: [],
      warnings: [],
    });
    const ListKeywords = vi.fn().mockResolvedValue({ items: [], total: 0 });
    const ListPosts = vi.fn().mockResolvedValue({ items: [], total: 0, warnings: [] });
    const bindings = createBindingApi({
      dashboard: { GetSummary },
      keywords: { ListKeywords },
      social: { ListPosts },
      openWindow: vi.fn(),
    });
    const api = createDesktopApiClient({
      fetchImpl,
      createSocket: () => new SilentSocket(),
      bindings,
    });

    await expect(api.dashboard.getSummary()).resolves.toMatchObject({ available: true });
    await expect(api.keywords.list({ query: 'lamp' })).resolves.toEqual({ items: [], total: 0 });
    await expect(api.social.listPosts({ limit: 10 })).resolves.toEqual({
      items: [],
      total: 0,
      warnings: [],
    });
    expect(GetSummary).toHaveBeenCalledWith();
    expect(ListKeywords).toHaveBeenCalledWith({ query: 'lamp' });
    expect(ListPosts).toHaveBeenCalledWith({ limit: 10 });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('keeps removed research agent operations and un-migrated social listeners on legacy', async () => {
    const fetchImpl = vi.fn(async (_input?: RequestInfo | URL) => jsonResponse({ plan: [] }));
    const ListPosts = vi.fn().mockResolvedValue({ items: [], total: 0, warnings: [] });
    const bindings = createBindingApi({
      research: {
        List: vi.fn().mockResolvedValue([]),
      },
      social: { ListPosts },
      openWindow: vi.fn(),
    });
    const api = createDesktopApiClient({
      fetchImpl,
      createSocket: () => new SilentSocket(),
      bindings,
    });

    await expect(api.research.plan({ goal: 'lamps', platforms: ['amazon'] })).resolves.toEqual({
      plan: [],
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(String(fetchImpl.mock.calls[0]?.[0])).toContain('/api/research/plan');
    expect(typeof api.social.onCaptureUpdated).toBe('function');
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
      .invoke('update.install', undefined)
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
