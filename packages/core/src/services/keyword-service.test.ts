import {
  createDatabase,
  EvidenceRepository,
  KeywordMetricEstimateRepository,
  KeywordRepository,
  KeywordSerpRepository,
  ListingRepository,
  ProductLinkRepository,
  ProductRepository,
} from '@product-scout/database';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { KeywordService } from './keyword-service.ts';

let handle: ReturnType<typeof createDatabase>;
let keywords: KeywordRepository;
let serp: KeywordSerpRepository;
let metrics: KeywordMetricEstimateRepository;
let products: ProductRepository;
let links: ProductLinkRepository;
let listings: ListingRepository;
let evidence: EvidenceRepository;
let service: KeywordService;

function createIds(prefix: string): () => string {
  let counter = 0;
  return () => {
    counter += 1;
    return `${prefix}-${counter}`;
  };
}

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  keywords = new KeywordRepository(handle.db);
  serp = new KeywordSerpRepository(
    handle.db,
    createIds('snapshot'),
    () => '2026-12-06T00:00:00.000Z',
  );
  metrics = new KeywordMetricEstimateRepository(handle.db, () => '2026-12-06T00:00:00.000Z');
  products = new ProductRepository(handle.db);
  links = new ProductLinkRepository(handle.db);
  listings = new ListingRepository(handle.db);
  evidence = new EvidenceRepository(handle.db);
  service = new KeywordService({
    keywords,
    serp,
    metrics,
    products,
    links,
    listings,
    evidence,
    createId: createIds('service'),
    now: () => '2026-12-06T00:00:00.000Z',
  });
});

afterEach(() => {
  handle.close();
});

function seedProduct(id = 'product-1', name = 'Linen tote') {
  products.create({ id, canonicalName: name, productType: 'unknown', status: 'provisional' });
}

function seedListing(id = 'l1', productId = 'product-1', externalId = '123') {
  listings.upsert({
    id,
    productId,
    platformId: 'etsy',
    externalId,
    url: `https://www.etsy.com/listing/${externalId}`,
    title: 'Linen tote listing',
    imageUrls: [],
    attributes: {},
    firstSeenAt: '2026-12-01T00:00:00.000Z',
    lastSeenAt: '2026-12-05T00:00:00.000Z',
  });
}

describe('KeywordService', () => {
  it('enriches keyword list rows from the latest observations and estimates', () => {
    const tote = keywords.ensureKeyword('linen tote', 'US');
    const mug = keywords.ensureKeyword('ceramic mug', 'US');
    keywords.recordKeywordObservation({
      id: 'obs-1',
      keywordId: tote.id,
      observedAt: '2026-12-02T00:00:00.000Z',
      searchVolume: 120,
      trendIndex: 42.5,
      sourceId: 'manual',
      evidenceId: 'ev-obs',
    });
    metrics.saveMany([
      {
        id: 'm-search-old',
        keywordId: tote.id,
        metric: 'search_volume',
        value: 90,
        observedAt: '2026-12-01T00:00:00.000Z',
        sourceId: 'manual-export',
        method: 'manual csv',
        createdAt: '2026-12-01T00:00:00.000Z',
      },
      {
        id: 'm-search',
        keywordId: tote.id,
        metric: 'search_volume',
        value: 150,
        observedAt: '2026-12-04T00:00:00.000Z',
        sourceId: 'manual-export',
        method: 'manual csv',
        createdAt: '2026-12-04T00:00:00.000Z',
      },
      {
        id: 'm-trend',
        keywordId: tote.id,
        metric: 'trend_index',
        value: 60,
        observedAt: '2026-12-03T00:00:00.000Z',
        sourceId: 'manual-export',
        method: 'manual csv',
        createdAt: '2026-12-03T00:00:00.000Z',
      },
    ]);

    const result = service.list({});
    expect(result.total).toBe(2);
    const toteRow = result.items.find((item) => item.id === tote.id);
    expect(toteRow).toMatchObject({
      term: 'linen tote',
      normalizedTerm: 'linen tote',
      marketId: 'US',
      snapshotCount: 0,
      resultCount: 0,
      productCount: 0,
      latestSearchVolume: 150,
      latestTrendIndex: 60,
      latestMetricAt: '2026-12-04T00:00:00.000Z',
    });
    const mugRow = result.items.find((item) => item.id === mug.id);
    expect(mugRow).toMatchObject({ snapshotCount: 0, resultCount: 0, productCount: 0 });
    expect(mugRow?.latestSearchVolume).toBeUndefined();
    expect(mugRow?.latestTrendIndex).toBeUndefined();
    expect(mugRow?.latestMetricAt).toBeUndefined();
    expect(mugRow?.latestObservedAt).toBeUndefined();

    expect(service.list({ query: 'linen' }).items.map((item) => item.id)).toEqual([tote.id]);
  });

  it('returns keyword detail with snapshots, products, observations, trends and estimates', () => {
    seedProduct();
    seedListing();
    const keyword = keywords.ensureKeyword('linen tote', 'US');
    serp.saveSnapshot({
      keywordId: keyword.id,
      platformId: 'etsy',
      marketId: 'US',
      queryText: 'linen tote',
      observedAt: '2026-12-05T00:00:00.000Z',
      evidenceId: 'ev-snapshot',
      results: [
        {
          position: 1,
          resultType: 'organic',
          listingId: 'l1',
          platform: 'etsy',
          listingExternalId: '123',
        },
      ],
    });
    keywords.recordKeywordObservation({
      id: 'obs-1',
      keywordId: keyword.id,
      observedAt: '2026-12-02T00:00:00.000Z',
      searchVolume: 120,
      sourceId: 'manual',
    });
    keywords.recordTrendObservation({
      id: 'trend-1',
      keywordId: keyword.id,
      periodStart: '2026-11-01T00:00:00.000Z',
      periodEnd: '2026-11-30T00:00:00.000Z',
      value: 55,
      sourceId: 'manual',
    });
    metrics.saveMany([
      {
        id: 'm1',
        keywordId: keyword.id,
        metric: 'difficulty',
        value: 0.7,
        sourceId: 'manual-export',
        method: 'manual csv',
        createdAt: '2026-12-03T00:00:00.000Z',
      },
    ]);

    const detail = service.get(keyword.id);
    expect(detail?.keyword).toMatchObject({ id: keyword.id, term: 'linen tote' });
    expect(detail?.snapshots).toHaveLength(1);
    expect(detail?.products).toEqual([
      expect.objectContaining({ productId: 'product-1', bestRank: 1, latestRank: 1 }),
    ]);
    expect(detail?.observations).toEqual([expect.objectContaining({ id: 'obs-1' })]);
    expect(detail?.trendPoints).toEqual([expect.objectContaining({ id: 'trend-1' })]);
    expect(detail?.estimates).toEqual([expect.objectContaining({ id: 'm1' })]);
    expect(service.get('missing')).toBeUndefined();
  });

  it('returns product keyword insights and observed ranks, failing closed on a missing product', () => {
    seedProduct();
    seedListing();
    const tote = keywords.ensureKeyword('linen tote', 'US');
    const hidden = keywords.ensureKeyword('hidden term', 'US');
    links.upsertKeyword({
      productId: 'product-1',
      keywordId: tote.id,
      origin: 'derived',
      status: 'proposed',
      sourceKind: 'title_extract',
      confidence: 0.8,
    });
    links.upsertKeyword({
      productId: 'product-1',
      keywordId: hidden.id,
      origin: 'manual',
      status: 'ignored',
    });
    serp.saveSnapshot({
      keywordId: tote.id,
      platformId: 'etsy',
      marketId: 'US',
      queryText: 'linen tote',
      observedAt: '2026-12-05T00:00:00.000Z',
      evidenceId: 'ev-1',
      results: [
        {
          position: 2,
          resultType: 'organic',
          listingId: 'l1',
          platform: 'etsy',
          listingExternalId: '123',
        },
      ],
    });
    keywords.recordKeywordObservation({
      id: 'obs-1',
      keywordId: tote.id,
      observedAt: '2026-12-02T00:00:00.000Z',
      searchVolume: 120,
      trendIndex: 44,
      sourceId: 'manual',
    });

    const result = service.getProductKeywords('product-1');
    expect(result.productId).toBe('product-1');
    expect(result.keywords).toEqual([
      expect.objectContaining({
        keywordId: tote.id,
        term: 'linen tote',
        marketId: 'US',
        origin: 'derived',
        status: 'proposed',
        sourceKind: 'title_extract',
        confidence: 0.8,
        latestSearchVolume: 120,
        latestTrendIndex: 44,
        latestMetricAt: '2026-12-02T00:00:00.000Z',
      }),
      expect.objectContaining({ keywordId: hidden.id, status: 'ignored' }),
    ]);
    expect(result.observed).toEqual([
      {
        keywordId: tote.id,
        term: 'linen tote',
        marketId: 'US',
        bestRank: 2,
        latestRank: 2,
        appearances: 1,
        sponsoredAppearances: 0,
        lastSeenAt: '2026-12-05T00:00:00.000Z',
        platforms: ['etsy'],
        latestEvidenceId: 'ev-1',
      },
    ]);

    expect(() => service.getProductKeywords('missing')).toThrow(/PRODUCT_NOT_FOUND/);
  });

  it('records a search snapshot and evidence while preserving results without a local listing', () => {
    const recorded = service.recordSearchSnapshot({
      term: 'linen tote',
      marketId: 'US',
      platform: 'etsy',
      observedAt: '2026-12-05T00:00:00.000Z',
      sourceUrl: 'https://www.etsy.com/search?q=linen+tote',
      sourceTaskId: 'task-1',
      pageIndex: 0,
      results: [
        {
          externalId: '999',
          position: 5,
          resultType: 'organic',
          title: 'Remote listing',
          url: 'https://www.etsy.com/listing/999',
        },
        { externalId: 'no-position', title: 'Skipped without a position' },
      ],
    });

    expect(recorded.resultCount).toBe(1);
    const keyword = keywords.findByTerm('linen tote', 'US');
    expect(keyword).toBeDefined();
    const detail = service.get(keyword!.id);
    expect(detail?.snapshots).toHaveLength(1);
    expect(detail?.snapshots[0]).toMatchObject({
      keywordId: keyword!.id,
      platformId: 'etsy',
      marketId: 'US',
      queryText: 'linen tote',
      observedAt: '2026-12-05T00:00:00.000Z',
      sourceTaskId: 'task-1',
      pageIndex: 0,
    });
    expect(detail?.snapshots[0]?.results[0]).toMatchObject({
      position: 5,
      resultType: 'organic',
      platform: 'etsy',
      listingExternalId: '999',
      title: 'Remote listing',
    });
    expect(detail?.snapshots[0]?.results[0]?.listingId).toBeUndefined();

    const evidenceId = detail?.snapshots[0]?.evidenceId;
    expect(evidenceId).toBeDefined();
    const row = evidence.findById(evidenceId!);
    expect(row).toMatchObject({
      sourceType: 'marketplace',
      sourceId: 'etsy',
      sourceUrl: 'https://www.etsy.com/search?q=linen+tote',
      observedAt: '2026-12-05T00:00:00.000Z',
      fieldPath: 'serp.results',
      methodology: 'keyword_serp_snapshot',
      metadata: { taskId: 'task-1', pageIndex: 0 },
    });
  });

  it('fails extraction and metric import closed until those services are wired', () => {
    expect(() => service.extractProductKeywords('product-1')).toThrow(
      /keyword extraction is not implemented/,
    );
    expect(() =>
      service.importMetrics({
        format: 'csv',
        content: 'keyword,metric,value',
        source: { id: 'manual-export', method: 'manual csv' },
      }),
    ).toThrow(/keyword metric import is not implemented/);
  });
});
