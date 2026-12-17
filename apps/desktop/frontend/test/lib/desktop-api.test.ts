import { serializeIpcError } from '@openscout/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createBindingApi } from '../../src/lib/binding-api';
import { createDesktopApiClient } from '../../src/lib/desktop-api';
import { IpcClientError } from '../../src/lib/ipc';

function createApiWithMocks(
  options: {
    products?: NonNullable<Parameters<typeof createBindingApi>[0]>['products'];
  } = {},
) {
  const bindings = createBindingApi({
    products: options.products ?? {
      ListProducts: vi.fn().mockResolvedValue({ items: [], total: 0 }),
    },
    openWindow: vi.fn(),
  });
  const api = createDesktopApiClient({ bindings });
  return { api };
}

afterEach(() => {
  Reflect.deleteProperty(window, '_wails');
  Reflect.deleteProperty(window, 'openscout');
});

describe('createDesktopApiClient', () => {
  it('routes migrated operations to Wails bindings without HTTP', async () => {
    const ListProducts = vi.fn().mockResolvedValue({ items: [], total: 2 });
    const { api } = createApiWithMocks({ products: { ListProducts } });

    await expect(api.products.list({ query: 'lamp' })).resolves.toEqual({
      items: [],
      total: 2,
    });
    expect(ListProducts).toHaveBeenCalledWith({ query: 'lamp' });
  });

  it('routes invoke() through bindings and rejects unknown channels', async () => {
    const ListProducts = vi.fn().mockResolvedValue({ items: [], total: 0 });
    const { api } = createApiWithMocks({ products: { ListProducts } });

    await expect(api.invoke('products.list', { limit: 5 })).resolves.toEqual({
      items: [],
      total: 0,
    });
    expect(ListProducts).toHaveBeenCalledWith({ limit: 5 });
    await expect(api.invoke('missing.operation')).rejects.toThrow('Unknown API operation');
  });

  it('routes update.install through the generated SystemService binding', async () => {
    const InstallUpdate = vi.fn().mockResolvedValue({ ok: false });
    const bindings = createBindingApi({
      system: { InstallUpdate },
      openWindow: vi.fn(),
    });
    const api = createDesktopApiClient({ bindings });

    await expect(api.update.install()).resolves.toEqual({ ok: false });
    expect(InstallUpdate).toHaveBeenCalledWith();
  });

  it('routes discovery, listings, sellers, evidence and product analysis operations through bindings', async () => {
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
    const api = createDesktopApiClient({ bindings });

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
    const api = createDesktopApiClient({ bindings });

    const error = await api.platforms.list().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(IpcClientError);
    expect(error).toMatchObject(payload);
  });

  it('uses a supplied event bridge for desktop subscriptions', () => {
    const subscribe = vi.fn(() => vi.fn());
    const bindings = createBindingApi({ openWindow: vi.fn() });
    const bridged = createDesktopApiClient({
      bindings,
      eventBridge: { subscribe },
    });
    const listener = vi.fn();
    const captureListener = vi.fn();

    bridged.on('extension.statusChanged', listener);
    bridged.social.onCaptureUpdated(captureListener);

    expect(subscribe).toHaveBeenCalledWith('extension.statusChanged', listener);
    expect(subscribe).toHaveBeenCalledWith('social.capture.updated', captureListener);
  });
});
