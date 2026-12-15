import { TrackedProductSchema } from '@product-scout/contracts';
import { describe, expect, it, vi } from 'vitest';
import { TrackingService } from './tracking-service.ts';

const summary = (overrides: Record<string, unknown> = {}) => ({
  id: 'p1',
  canonicalName: 'Ceramic mug',
  status: 'confirmed',
  decision: 'watch',
  platforms: ['etsy'],
  listingCount: 1,
  priceRanges: [],
  reviewCoverage: 1,
  opportunityScore: undefined,
  profitMargin: undefined,
  lastSeenAt: '2026-12-10T00:00:00.000Z',
  ...overrides,
});

const obs = (id: string, observedAt: string, extra: Record<string, unknown> = {}) => ({
  id,
  listingId: 'l1',
  observedAt,
  sourceId: 'etsy',
  ...extra,
});

const listing = (overrides: Record<string, unknown> = {}) => ({
  id: 'l1',
  productId: 'p1',
  platformId: 'etsy',
  externalId: 'e1',
  url: 'https://example.com/e1',
  title: 'Ceramic mug',
  imageUrls: [],
  attributes: {},
  firstSeenAt: '2026-12-01T00:00:00.000Z',
  lastSeenAt: '2026-12-10T00:00:00.000Z',
  ...overrides,
});

function harness(overrides: Record<string, unknown> = {}) {
  const settings = new Map<string, any>();
  const research = {
    create: vi.fn(async (input: any) => ({
      id: 'task-1',
      name: input.goal,
      status: 'pending',
      input,
      platforms: input.platforms,
      progress: 0,
      createdAt: '2026-12-15T00:00:00.000Z',
    })),
    start: vi.fn(async (id: string) => ({ id, status: 'running' })),
    get: vi.fn((_id: string) => undefined),
  };
  const repo = {
    find: (productId: string) => settings.get(productId),
    upsert: (input: any) => {
      const merged = { ...(settings.get(input.productId) ?? { cadence: 'manual' }), ...input };
      const cleaned = {
        productId: input.productId,
        cadence: merged.cadence ?? 'manual',
        ...Object.fromEntries(
          Object.entries(merged).filter(
            ([key, value]) => key !== 'productId' && value !== undefined && value !== null,
          ),
        ),
      };
      settings.set(input.productId, cleaned);
      return cleaned;
    },
    listDue: (nowIso: string) =>
      [...settings.values()]
        .filter(
          (row) =>
            row.cadence !== 'manual' &&
            row.nextRefreshAt !== undefined &&
            row.nextRefreshAt <= nowIso &&
            row.lastRefreshStatus !== 'running',
        )
        .sort(
          (left, right) =>
            String(left.nextRefreshAt).localeCompare(String(right.nextRefreshAt)) ||
            String(left.productId).localeCompare(String(right.productId)),
        ),
    listRunning: () => [...settings.values()].filter((row) => row.lastRefreshStatus === 'running'),
  };
  const deps = {
    products: {
      list: vi.fn(() => ({ items: [], total: 0 })),
      get: vi.fn((id: string) =>
        id === 'p1'
          ? {
              product: {
                id: 'p1',
                canonicalName: 'Ceramic mug',
                status: 'confirmed',
                decision: 'watch',
              },
              summary: summary(),
              listings: [],
            }
          : undefined,
      ),
    },
    listings: {
      listByProduct: vi.fn(() => [listing()]),
    },
    observations: {
      listByListing: vi.fn(() => [
        obs('o1', '2026-12-01T00:00:00.000Z', {
          price: 20,
          currency: 'USD',
          reviewCount: 10,
          rating: 4.4,
        }),
        obs('o2', '2026-12-10T00:00:00.000Z', {
          price: 23,
          currency: 'USD',
          reviewCount: 22,
          rating: 4.2,
        }),
      ]),
    },
    settings: repo,
    links: {
      listKeywords: vi.fn(() => []),
      listOpportunities: vi.fn(() => []),
      listCompetitors: vi.fn(() => []),
    },
    research,
    isBrowserConnected: () => true,
    now: () => new Date('2026-12-15T00:00:00.000Z'),
    ...overrides,
  };
  return {
    service: new TrackingService(deps as never),
    deps,
    settings,
    research,
    links: deps.links,
  };
}

describe('TrackingService', () => {
  it('lists watch/pursue products with counts and computes latest observation delta', () => {
    const h = harness({
      products: {
        list: vi.fn((query: any) => {
          if (query.decision === 'watch') return { items: [summary()], total: 1 };
          if (query.decision === 'pursue')
            return {
              items: [summary({ id: 'p2', decision: 'pursue', canonicalName: 'Mug B' })],
              total: 1,
            };
          return { items: [], total: 0 };
        }),
        get: (id: string) =>
          id === 'p1'
            ? {
                product: {
                  id: 'p1',
                  canonicalName: 'Ceramic mug',
                  status: 'confirmed',
                  decision: 'watch',
                },
                summary: summary(),
                listings: [],
              }
            : undefined,
      },
    });
    const result = h.service.list({ stage: 'watch' });
    expect(result.counts).toEqual({ watch: 1, pursue: 1 });
    expect(result.items[0]).toMatchObject({
      productId: 'p1',
      decision: 'watch',
      tracking: { cadence: 'manual' },
      latestObservation: { price: 23, reviewCount: 22, rating: 4.2 },
      observationCount: 2,
      delta: {
        price: { previous: 20, current: 23, delta: 3, currency: 'USD' },
        reviewCount: { previous: 10, current: 22, delta: 12 },
        rating: { previous: 4.4, current: 4.2, delta: -0.2 },
      },
    });
  });

  it('omits price delta on currency change and keeps first observation delta free', () => {
    const changed = harness({
      products: { list: vi.fn(() => ({ items: [summary()], total: 1 })), get: vi.fn() },
      observations: {
        listByListing: () => [
          obs('o1', '2026-12-01T00:00:00.000Z', { price: 20, currency: 'USD' }),
          obs('o2', '2026-12-10T00:00:00.000Z', { price: 20, currency: 'SGD' }),
        ],
      },
    });
    const result = changed.service.list({ stage: 'watch' });
    expect(result.items[0]?.delta?.price).toBeUndefined();
    expect(result.warnings).toContain('tracking_price_currency_mismatch');

    const first = harness({
      products: { list: vi.fn(() => ({ items: [summary()], total: 1 })), get: vi.fn() },
      observations: {
        listByListing: () => [
          obs('o1', '2026-12-01T00:00:00.000Z', { price: 20, currency: 'USD' }),
        ],
      },
    });
    const single = first.service.list({ stage: 'watch' });
    expect(single.items[0]?.latestObservation).toMatchObject({ price: 20 });
    expect(single.items[0]?.delta).toBeUndefined();
    expect(single.items[0]?.observationCount).toBe(1);
  });

  it('validates watch/pursue, updates cadence and clears nextRefreshAt for manual', () => {
    const h = harness();
    expect(() => h.service.updateSettings({ productId: 'p1', cadence: 'daily' })).not.toThrow();
    expect(h.settings.get('p1')).toMatchObject({
      cadence: 'daily',
      nextRefreshAt: '2026-12-16T00:00:00.000Z',
    });
    h.service.updateSettings({ productId: 'p1', cadence: 'manual' });
    expect(h.settings.get('p1')?.nextRefreshAt).toBeUndefined();

    const missing = new TrackingService({
      ...h.deps,
      products: { ...h.deps.products, get: () => undefined },
    } as never);
    expect(() => missing.updateSettings({ productId: 'p1', cadence: 'daily' })).toThrow(
      /TRACKING_NOT_TRACKED|PRODUCT_NOT_FOUND/,
    );
  });

  it('creates+starts a link task through ResearchService and records task id', async () => {
    const h = harness();
    const result = await h.service.refresh({ productId: 'p1' });
    expect(result).toEqual({ status: 'started', taskId: 'task-1' });
    expect(h.research.create).toHaveBeenCalledWith({
      goal: 'Tracking refresh: Ceramic mug',
      platforms: ['etsy'],
      mode: 'link',
      url: 'https://example.com/e1',
    });
    expect(h.research.start).toHaveBeenCalledWith('task-1');
    expect(h.settings.get('p1')).toMatchObject({
      lastRefreshStatus: 'running',
      lastRefreshTaskId: 'task-1',
    });
  });

  it('returns waiting_for_browser when the extension is disconnected and does not start', async () => {
    const h = harness({ isBrowserConnected: () => false });
    const result = await h.service.refresh({ productId: 'p1' });
    expect(result).toMatchObject({ status: 'waiting_for_browser', taskId: 'task-1' });
    expect(h.research.start).not.toHaveBeenCalled();
    expect(h.settings.get('p1')).toMatchObject({ lastRefreshStatus: 'waiting_for_browser' });
  });

  it('throws when product has no listing and reports failure when start fails', async () => {
    const noListing = harness({
      listings: { listByProduct: () => [] },
    });
    await expect(noListing.service.refresh({ productId: 'p1' })).rejects.toThrow(
      /TRACKING_NO_LISTING/,
    );

    const failed = harness({
      research: {
        create: vi.fn(async (input: any) => ({
          id: 'task-1',
          status: 'pending',
          input,
          platforms: input.platforms,
          name: input.goal,
          progress: 0,
          createdAt: '2026-12-15T00:00:00.000Z',
        })),
        start: vi.fn(async () => {
          throw new Error('boom');
        }),
        get: vi.fn(() => undefined),
      },
    });
    const result = await failed.service.refresh({ productId: 'p1' });
    expect(result.status).toBe('failed');
    expect(result.message).toBe('tracking_refresh_start_failed');
    expect(failed.settings.get('p1')?.lastRefreshStatus).toBe('failed');
    expect(failed.settings.get('p1')?.lastRefreshError).toBe('tracking_refresh_start_failed');
  });

  it('reconciles running tasks into completed, failed, paused and missing states', () => {
    const h = harness();
    h.settings.set('p1', {
      productId: 'p1',
      cadence: 'daily',
      lastRefreshStatus: 'running',
      lastRefreshTaskId: 'task-1',
    });
    h.research.get.mockReturnValue({
      id: 'task-1',
      status: 'completed',
      completedAt: '2026-12-15T01:00:00.000Z',
    } as never);
    h.service.reconcile(new Date('2026-12-15T02:00:00.000Z'));
    expect(h.settings.get('p1')).toMatchObject({
      lastRefreshStatus: 'completed',
      lastRefreshAt: '2026-12-15T01:00:00.000Z',
      nextRefreshAt: '2026-12-16T01:00:00.000Z',
    });

    h.settings.set('p1', {
      productId: 'p1',
      cadence: 'manual',
      lastRefreshStatus: 'running',
      lastRefreshTaskId: 'task-1',
    });
    h.research.get.mockReturnValue({
      id: 'task-1',
      status: 'partial',
      completedAt: '2026-12-15T01:00:00.000Z',
    } as never);
    h.service.reconcile(new Date('2026-12-15T02:00:00.000Z'));
    expect(h.settings.get('p1')).toMatchObject({ lastRefreshStatus: 'completed' });
    expect(h.settings.get('p1')?.nextRefreshAt).toBeUndefined();

    h.settings.set('p1', {
      productId: 'p1',
      cadence: 'daily',
      lastRefreshStatus: 'running',
      lastRefreshTaskId: 'task-1',
    });
    h.research.get.mockReturnValue({ id: 'task-1', status: 'paused' } as never);
    h.service.reconcile(new Date('2026-12-15T02:00:00.000Z'));
    expect(h.settings.get('p1')).toMatchObject({
      lastRefreshStatus: 'failed',
      lastRefreshError: 'tracking_refresh_task_interrupted',
      nextRefreshAt: '2026-12-15T02:30:00.000Z',
    });

    h.settings.set('p1', {
      productId: 'p1',
      cadence: 'daily',
      lastRefreshStatus: 'running',
      lastRefreshTaskId: 'task-missing',
    });
    h.research.get.mockReturnValue(undefined);
    h.service.reconcile(new Date('2026-12-15T02:00:00.000Z'));
    expect(h.settings.get('p1')).toMatchObject({
      lastRefreshStatus: 'failed',
      lastRefreshError: 'tracking_refresh_task_missing',
      nextRefreshAt: '2026-12-15T02:30:00.000Z',
    });

    h.settings.set('p1', {
      productId: 'p1',
      cadence: 'daily',
      lastRefreshStatus: 'running',
      lastRefreshTaskId: 'task-2',
    });
    h.research.get.mockReturnValue({ id: 'task-2', status: 'failed' } as never);
    h.service.reconcile(new Date('2026-12-15T02:00:00.000Z'));
    expect(h.settings.get('p1')?.lastRefreshStatus).toBe('failed');
    expect(h.settings.get('p1')?.lastRefreshError).toBe('tracking_refresh_task_interrupted');
    expect(h.settings.get('p1')?.nextRefreshAt).toBe('2026-12-15T02:30:00.000Z');
  });

  it('fixes the primary listing to the earliest listing and always refreshes that one', async () => {
    const later = listing({
      id: 'l2',
      title: 'Later listing',
      url: 'https://example.com/e2',
      firstSeenAt: '2026-12-05T00:00:00.000Z',
      lastSeenAt: '2026-12-11T00:00:00.000Z',
    });
    const earliest = listing({
      id: 'l1',
      title: 'Earliest listing',
      url: 'https://example.com/e1',
      firstSeenAt: '2026-12-01T00:00:00.000Z',
      lastSeenAt: '2026-12-09T00:00:00.000Z',
    });
    const h = harness({
      products: {
        list: vi.fn(() => ({ items: [summary()], total: 1 })),
        get: vi.fn((id: string) =>
          id === 'p1'
            ? {
                product: {
                  id: 'p1',
                  canonicalName: 'Ceramic mug',
                  status: 'confirmed',
                  decision: 'watch',
                },
                summary: summary(),
                listings: [],
              }
            : undefined,
        ),
      },
      listings: { listByProduct: vi.fn(() => [later, earliest]) },
    });
    const listed = h.service.list({ stage: 'watch' });
    expect(listed.items[0]?.primaryListing).toEqual({
      id: 'l1',
      title: 'Earliest listing',
      platformId: 'etsy',
      url: 'https://example.com/e1',
    });
    expect(listed.items[0]?.tracking.primaryListingId).toBe('l1');

    h.settings.set('p1', { productId: 'p1', cadence: 'manual', primaryListingId: 'l2' });
    const overridden = h.service.list({ stage: 'watch' });
    expect(overridden.items[0]?.primaryListing?.id).toBe('l2');
    await h.service.refresh({ productId: 'p1' });
    expect(h.research.create).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://example.com/e2' }),
    );

    h.settings.set('p1', { productId: 'p1', cadence: 'manual', primaryListingId: 'gone' });
    const invalid = h.service.list({ stage: 'watch' });
    expect(invalid.items[0]?.primaryListing?.id).toBe('l1');
  });

  it('reuses pending/waiting tasks without creating duplicates', async () => {
    const h = harness();
    h.settings.set('p1', {
      productId: 'p1',
      cadence: 'manual',
      lastRefreshStatus: 'waiting_for_browser',
      lastRefreshTaskId: 'task-1',
    });
    h.research.get.mockReturnValue({ id: 'task-1', status: 'waiting_for_browser' } as never);
    const started = await h.service.refresh({ productId: 'p1' });
    expect(started).toEqual({ status: 'started', taskId: 'task-1' });
    expect(h.research.create).not.toHaveBeenCalled();
    expect(h.research.start).toHaveBeenCalledWith('task-1');

    const disconnected = harness({ isBrowserConnected: () => false });
    disconnected.settings.set('p1', {
      productId: 'p1',
      cadence: 'manual',
      lastRefreshStatus: 'waiting_for_browser',
      lastRefreshTaskId: 'task-1',
    });
    disconnected.research.get.mockReturnValue({
      id: 'task-1',
      status: 'waiting_for_browser',
    } as never);
    const waiting = await disconnected.service.refresh({ productId: 'p1' });
    expect(waiting).toMatchObject({
      status: 'waiting_for_browser',
      taskId: 'task-1',
      message: 'tracking_extension_disconnected',
    });
    expect(disconnected.research.create).not.toHaveBeenCalled();
  });

  it('rejects cadence updates for products not in watch/pursue and accepts pursue', () => {
    const h = harness({
      products: {
        list: vi.fn(() => ({ items: [], total: 0 })),
        get: vi.fn(() => ({
          product: {
            id: 'p1',
            canonicalName: 'Ceramic mug',
            status: 'confirmed',
            decision: 'reject',
          },
          summary: summary({ decision: 'reject' }),
          listings: [],
        })),
      },
    });
    expect(() => h.service.updateSettings({ productId: 'p1', cadence: 'daily' })).toThrow(
      /TRACKING_NOT_TRACKED/,
    );

    const pursue = harness({
      products: {
        list: vi.fn(() => ({ items: [], total: 0 })),
        get: vi.fn(() => ({
          product: {
            id: 'p1',
            canonicalName: 'Ceramic mug',
            status: 'confirmed',
            decision: 'pursue',
          },
          summary: summary({ decision: 'pursue' }),
          listings: [],
        })),
      },
    });
    expect(() =>
      pursue.service.updateSettings({ productId: 'p1', cadence: 'weekly' }),
    ).not.toThrow();
    expect(pursue.settings.get('p1')?.cadence).toBe('weekly');
  });

  it('never lists non-tracked decisions and paginates watch+pursue together', () => {
    const h = harness({
      products: {
        list: vi.fn((query: any) => {
          if (query.decision === 'watch') {
            return { items: [summary(), summary({ id: 'pX', decision: 'reject' })], total: 1 };
          }
          if (query.decision === 'pursue')
            return {
              items: [
                summary({ id: 'p2', decision: 'pursue', lastSeenAt: '2026-12-11T00:00:00.000Z' }),
              ],
              total: 1,
            };
          return { items: [], total: 0 };
        }),
        get: vi.fn(),
      },
    });
    const result = h.service.list({ limit: 2, offset: 0 });
    expect(result.items.map((item) => item.productId)).toEqual(['p2', 'p1']);
    expect(
      result.items.every((item) => item.decision === 'watch' || item.decision === 'pursue'),
    ).toBe(true);
    expect(result.total).toBe(2);
    const next = h.service.list({ limit: 2, offset: 2 });
    expect(next.items).toEqual([]);
    expect(next.total).toBe(2);
  });

  it('derives concrete next actions from persisted links, profit and refresh state', () => {
    const listOne = (h: ReturnType<typeof harness>, profitMargin?: number) =>
      h.service.list({ stage: 'watch' });
    const withSummary = (overrides: Record<string, unknown> = {}) =>
      harness({
        products: {
          list: vi.fn(() => ({ items: [summary(overrides)], total: 1 })),
          get: vi.fn(),
        },
      });

    const empty = withSummary();
    expect(listOne(empty).items[0]?.nextActions.map((action) => action.code)).toEqual([
      'add_keywords',
      'link_opportunity',
      'calculate_profit',
      'confirm_competitors',
      'refresh_listing',
    ]);

    const linksExcept = (missing: 'keywords' | 'opportunities' | 'competitors') => ({
      listKeywords: vi.fn(() => (missing === 'keywords' ? [] : [{ keywordId: 'k1' }])),
      listOpportunities: vi.fn(() =>
        missing === 'opportunities' ? [] : [{ opportunityId: 'op1' }],
      ),
      listCompetitors: vi.fn(() => (missing === 'competitors' ? [] : [{ listingId: 'c1' }])),
    });
    const noKeywords = withSummary({ profitMargin: 0.3 });
    noKeywords.deps.links = linksExcept('keywords') as never;
    noKeywords.settings.set('p1', {
      productId: 'p1',
      cadence: 'manual',
      lastRefreshAt: '2026-12-10T00:00:00.000Z',
    });
    const noKeywordsService = new TrackingService(noKeywords.deps as never);
    expect(noKeywordsService.list({ stage: 'watch' }).items[0]?.nextActions).toEqual([
      { code: 'add_keywords' },
    ]);

    const noOpportunity = withSummary({ profitMargin: 0.3 });
    noOpportunity.deps.links = linksExcept('opportunities') as never;
    noOpportunity.settings.set('p1', {
      productId: 'p1',
      cadence: 'manual',
      lastRefreshAt: '2026-12-10T00:00:00.000Z',
    });
    expect(
      new TrackingService(noOpportunity.deps as never).list({ stage: 'watch' }).items[0]
        ?.nextActions,
    ).toEqual([{ code: 'link_opportunity' }]);

    const noProfit = withSummary({ profitMargin: undefined });
    noProfit.deps.links = linksExcept('competitors') as never;
    noProfit.settings.set('p1', {
      productId: 'p1',
      cadence: 'manual',
      lastRefreshAt: '2026-12-10T00:00:00.000Z',
    });
    expect(
      new TrackingService(noProfit.deps as never).list({ stage: 'watch' }).items[0]?.nextActions,
    ).toEqual([{ code: 'calculate_profit' }, { code: 'confirm_competitors' }]);

    const noCompetitors = withSummary({ profitMargin: 0.3 });
    noCompetitors.deps.links = linksExcept('competitors') as never;
    noCompetitors.settings.set('p1', {
      productId: 'p1',
      cadence: 'manual',
      lastRefreshAt: '2026-12-10T00:00:00.000Z',
    });
    expect(
      new TrackingService(noCompetitors.deps as never).list({ stage: 'watch' }).items[0]
        ?.nextActions,
    ).toEqual([{ code: 'confirm_competitors' }]);

    const neverRefreshed = withSummary({ profitMargin: 0.3 });
    neverRefreshed.deps.links = linksExcept('none' as never) as never;
    expect(
      new TrackingService(neverRefreshed.deps as never).list({ stage: 'watch' }).items[0]
        ?.nextActions,
    ).toEqual([{ code: 'refresh_listing' }]);

    const watchReady = withSummary({ profitMargin: 0.3 });
    watchReady.deps.links = linksExcept('none' as never) as never;
    watchReady.settings.set('p1', {
      productId: 'p1',
      cadence: 'manual',
      lastRefreshAt: '2026-12-10T00:00:00.000Z',
    });
    expect(
      new TrackingService(watchReady.deps as never).list({ stage: 'watch' }).items[0]?.nextActions,
    ).toEqual([]);

    const pursueReady = withSummary({ decision: 'pursue', profitMargin: 0.3 });
    pursueReady.deps.links = linksExcept('none' as never) as never;
    pursueReady.settings.set('p1', {
      productId: 'p1',
      cadence: 'manual',
      lastRefreshAt: '2026-12-10T00:00:00.000Z',
    });
    expect(
      new TrackingService(pursueReady.deps as never).list({ stage: 'watch' }).items[0]?.nextActions,
    ).toEqual([{ code: 'open_entry_strategy' }, { code: 'open_report' }]);
  });

  it('keeps TrackedProductSchema backward compatible when nextActions is absent', () => {
    const parsed = TrackedProductSchema.parse({
      productId: 'p1',
      name: 'Ceramic mug',
      decision: 'watch',
      platforms: ['etsy'],
      listingCount: 1,
      tracking: { cadence: 'manual' },
    });
    expect(parsed.nextActions).toEqual([]);
    expect(parsed.observationCount).toBe(0);
  });

  it('lists due tracked product ids after reconciling and excludes manual/future/running/untracked rows', () => {
    const details: Record<string, { decision: string; status: string }> = {
      p1: { decision: 'watch', status: 'confirmed' },
      p2: { decision: 'reject', status: 'confirmed' },
      p3: { decision: 'pursue', status: 'confirmed' },
      p4: { decision: 'watch', status: 'archived' },
      p5: { decision: 'pursue', status: 'confirmed' },
      p6: { decision: 'pursue', status: 'confirmed' },
    };
    const h = harness({
      products: {
        list: vi.fn(() => ({ items: [], total: 0 })),
        get: vi.fn((id: string) => {
          const entry = details[id];
          if (entry === undefined) return undefined;
          return {
            product: { id, canonicalName: id, ...entry },
            summary: summary({ id, ...entry }),
            listings: [],
          };
        }),
      },
    });
    h.settings.set('p1', {
      productId: 'p1',
      cadence: 'daily',
      nextRefreshAt: '2026-12-15T00:00:00.000Z',
    });
    h.settings.set('p2', {
      productId: 'p2',
      cadence: 'daily',
      nextRefreshAt: '2026-12-15T00:00:00.000Z',
    });
    h.settings.set('p3', {
      productId: 'p3',
      cadence: 'weekly',
      nextRefreshAt: '2026-12-16T00:00:00.000Z',
    });
    h.settings.set('p4', {
      productId: 'p4',
      cadence: 'daily',
      nextRefreshAt: '2026-12-15T00:00:00.000Z',
    });
    h.settings.set('p5', {
      productId: 'p5',
      cadence: 'manual',
      nextRefreshAt: '2026-12-15T00:00:00.000Z',
    });
    h.settings.set('p6', {
      productId: 'p6',
      cadence: 'daily',
      nextRefreshAt: '2026-12-15T00:00:00.000Z',
      lastRefreshStatus: 'running',
      lastRefreshTaskId: 'task-running',
    });
    h.research.get.mockReturnValue({ id: 'task-running', status: 'running' } as never);

    expect(h.service.listDueProductIds(new Date('2026-12-15T12:00:00.000Z'))).toEqual(['p1']);
  });

  it('reconciles terminal tasks and computes the next cadence time before listing due ids', () => {
    const h = harness();
    h.settings.set('p1', {
      productId: 'p1',
      cadence: 'daily',
      lastRefreshStatus: 'running',
      lastRefreshTaskId: 'task-1',
      nextRefreshAt: '2026-12-14T00:00:00.000Z',
    });
    h.research.get.mockReturnValue({
      id: 'task-1',
      status: 'completed',
      completedAt: '2026-12-15T02:00:00.000Z',
    } as never);
    const due = h.service.listDueProductIds(new Date('2026-12-15T03:00:00.000Z'));
    expect(due).toEqual([]);
    expect(h.settings.get('p1')).toMatchObject({
      lastRefreshStatus: 'completed',
      nextRefreshAt: '2026-12-16T02:00:00.000Z',
    });
  });

  it('marks waiting for the browser and defers auto cadence while keeping manual unscheduled', () => {
    const h = harness();
    h.settings.set('p1', { productId: 'p1', cadence: 'daily' });
    h.service.markWaitingForBrowser('p1', new Date('2026-12-15T00:00:00.000Z'));
    expect(h.settings.get('p1')).toMatchObject({
      lastRefreshStatus: 'waiting_for_browser',
      lastRefreshError: 'tracking_extension_disconnected',
      nextRefreshAt: '2026-12-15T00:15:00.000Z',
    });

    h.settings.set('p2', { productId: 'p2', cadence: 'manual' });
    h.service.markWaitingForBrowser('p2', new Date('2026-12-15T00:00:00.000Z'));
    expect(h.settings.get('p2')).toMatchObject({
      lastRefreshStatus: 'waiting_for_browser',
      lastRefreshError: 'tracking_extension_disconnected',
    });
    expect(h.settings.get('p2')?.nextRefreshAt).toBeUndefined();

    h.service.markWaitingForBrowser('missing', new Date('2026-12-15T00:00:00.000Z'));
    expect(h.settings.has('missing')).toBe(false);
  });

  it('backs off 30 minutes after a failed auto-cadence refresh start', async () => {
    const h = harness({
      research: {
        create: vi.fn(async (input: any) => ({
          id: 'task-1',
          status: 'pending',
          input,
          platforms: input.platforms,
          name: input.goal,
          progress: 0,
          createdAt: '2026-12-15T00:00:00.000Z',
        })),
        start: vi.fn(async () => {
          throw new Error('boom');
        }),
        get: vi.fn(() => undefined),
      },
    });
    h.settings.set('p1', { productId: 'p1', cadence: 'daily' });
    const result = await h.service.refresh({ productId: 'p1' });
    expect(result).toMatchObject({ status: 'failed', message: 'tracking_refresh_start_failed' });
    expect(h.settings.get('p1')).toMatchObject({
      lastRefreshStatus: 'failed',
      lastRefreshError: 'tracking_refresh_start_failed',
      nextRefreshAt: '2026-12-15T00:30:00.000Z',
    });
  });

  it('records waiting_for_browser when research.start reports a disconnected transport', async () => {
    const h = harness({
      research: {
        create: vi.fn(async (input: any) => ({
          id: 'task-1',
          status: 'pending',
          input,
          platforms: input.platforms,
          name: input.goal,
          progress: 0,
          createdAt: '2026-12-15T00:00:00.000Z',
        })),
        start: vi.fn(async () => {
          throw new Error('Collection transport is not configured');
        }),
        get: vi.fn(() => undefined),
      },
    });
    const result = await h.service.refresh({ productId: 'p1' });
    expect(result).toMatchObject({
      status: 'waiting_for_browser',
      message: 'tracking_extension_disconnected',
    });
    expect(h.settings.get('p1')?.lastRefreshStatus).toBe('waiting_for_browser');
  });
});
