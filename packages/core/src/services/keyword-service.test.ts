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

interface SeedListingOverrides {
  title?: string;
  description?: string;
  category?: string;
  marketId?: string;
}

function seedListing(
  id = 'l1',
  productId = 'product-1',
  externalId = '123',
  overrides: SeedListingOverrides = {},
) {
  listings.upsert({
    id,
    productId,
    platformId: 'etsy',
    externalId,
    url: `https://www.etsy.com/listing/${externalId}`,
    title: overrides.title ?? 'Linen tote listing',
    ...(overrides.description === undefined ? {} : { description: overrides.description }),
    ...(overrides.category === undefined ? {} : { category: overrides.category }),
    ...(overrides.marketId === undefined ? {} : { marketId: overrides.marketId }),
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

  it('extracts proposed keyword links per market and is idempotent', () => {
    seedProduct('product-1', 'Linen Tote');
    seedListing('l1', 'product-1', '123', {
      marketId: 'US',
      title: 'Linen Tote Bag',
      description: 'Handmade linen tote bag for everyday',
      category: 'Home & Kitchen > Bags',
    });
    seedListing('l2', 'product-1', '456', {
      marketId: 'DE',
      title: 'Leinen Tasche',
      description: 'Handgemachte Tasche',
    });

    const first = service.extractProductKeywords('product-1');
    const usBag = first.keywords.find((keyword) => keyword.term === 'linen tote bag');
    expect(usBag).toMatchObject({
      marketId: 'US',
      origin: 'derived',
      status: 'proposed',
      sourceKind: 'title_extract',
    });
    expect(usBag?.confidence).toBeGreaterThan(0);
    const deBag = first.keywords.find((keyword) => keyword.term === 'leinen tasche');
    expect(deBag).toMatchObject({ marketId: 'DE', status: 'proposed' });
    expect(first.keywords.every((keyword) => keyword.status !== 'confirmed')).toBe(true);
    expect(first.keywords.some((keyword) => keyword.term === 'home kitchen')).toBe(true);
    expect(
      first.keywords.some(
        (keyword) => keyword.term === 'leinen tasche' && keyword.marketId === 'US',
      ),
    ).toBe(false);

    const keywordCount = keywords.listKeywords().length;
    const second = service.extractProductKeywords('product-1');
    expect(second).toEqual(first);
    expect(keywords.listKeywords()).toHaveLength(keywordCount);
  });

  it('preserves confirmed and ignored keyword links during extraction', () => {
    seedProduct('product-1', 'Linen Tote');
    seedListing('l1', 'product-1', '123', {
      marketId: 'US',
      title: 'Linen Tote Bag',
    });
    const ignored = keywords.ensureKeyword('linen tote', 'US');
    const confirmed = keywords.ensureKeyword('linen tote bag', 'US');
    links.upsertKeyword({
      productId: 'product-1',
      keywordId: ignored.id,
      origin: 'manual',
      status: 'ignored',
      sourceKind: 'manual',
      confidence: 0.5,
    });
    links.upsertKeyword({
      productId: 'product-1',
      keywordId: confirmed.id,
      origin: 'manual',
      status: 'confirmed',
      sourceKind: 'manual',
      confidence: 0.9,
    });

    const result = service.extractProductKeywords('product-1');
    expect(result.keywords.find((keyword) => keyword.keywordId === ignored.id)).toMatchObject({
      status: 'ignored',
      origin: 'manual',
      sourceKind: 'manual',
      confidence: 0.5,
    });
    expect(result.keywords.find((keyword) => keyword.keywordId === confirmed.id)).toMatchObject({
      status: 'confirmed',
      origin: 'manual',
      sourceKind: 'manual',
      confidence: 0.9,
    });
    expect(links.listKeywords('product-1')).toHaveLength(2);
  });

  it('fails extraction on a missing product and extracts nothing without listings', () => {
    expect(() => service.extractProductKeywords('missing')).toThrow(
      /PRODUCT_NOT_FOUND: product missing/,
    );
    seedProduct('empty', 'Empty product');
    const result = service.extractProductKeywords('empty');
    expect(result.keywords).toEqual([]);
    expect(result.observed).toEqual([]);
    expect(keywords.listKeywords()).toEqual([]);
  });

  it('imports JSON arrays and objects with source attribution and optional fields', () => {
    const content = JSON.stringify([
      {
        term: 'Linen Tote',
        metric: 'search_volume',
        value: 120,
        market: 'US',
        platform: 'etsy',
        unit: 'searches',
        periodStart: '2026-11-01',
        periodEnd: '2026-11-30',
        observedAt: '2026-12-01T00:00:00.000Z',
        confidence: 0.8,
      },
      {
        term: 'Linen Tote',
        metric: 'competition',
        value: 0.35,
        market: 'US',
      },
    ]);
    const result = service.importMetrics({
      format: 'json',
      content,
      source: { id: 'manual-export', method: 'manual csv', url: 'https://example.com/export' },
    });
    expect(result).toEqual({
      inserted: 2,
      updated: 0,
      unchanged: 0,
      skipped: 0,
      warnings: [],
    });

    const keyword = keywords.findByTerm('linen tote', 'US');
    expect(keyword).toBeDefined();
    const detail = service.get(keyword!.id);
    expect(detail?.estimates).toHaveLength(2);
    const volume = detail!.estimates.find((estimate) => estimate.metric === 'search_volume');
    expect(volume).toMatchObject({
      keywordId: keyword!.id,
      marketId: 'US',
      platformId: 'etsy',
      metric: 'search_volume',
      value: 120,
      unit: 'searches',
      periodStart: '2026-11-01T00:00:00.000Z',
      periodEnd: '2026-11-30T00:00:00.000Z',
      observedAt: '2026-12-01T00:00:00.000Z',
      sourceId: 'manual-export',
      method: 'manual csv',
      confidence: 0.8,
      createdAt: '2026-12-06T00:00:00.000Z',
    });
    const evidenceRow = evidence.findById(volume!.evidenceId!);
    expect(evidenceRow).toMatchObject({
      sourceType: 'third_party',
      sourceId: 'manual-export',
      sourceUrl: 'https://example.com/export',
      observedAt: '2026-12-01T00:00:00.000Z',
      collectedAt: '2026-12-06T00:00:00.000Z',
      methodology: 'manual csv',
      confidence: 0.8,
    });

    const competition = detail!.estimates.find((estimate) => estimate.metric === 'competition');
    expect(competition).toMatchObject({ value: 0.35, sourceId: 'manual-export' });
    expect(competition).not.toHaveProperty('confidence');
    expect(competition).not.toHaveProperty('unit');
    expect(competition).not.toHaveProperty('platformId');
    expect(competition).not.toHaveProperty('observedAt');
    expect(evidence.findById(competition!.evidenceId!)?.sourceUrl).toBe(
      'https://example.com/export',
    );

    const objectResult = service.importMetrics({
      format: 'json',
      content: JSON.stringify({
        rows: [{ term: 'Ceramic Mug', metric: 'difficulty', value: 12 }],
      }),
      source: { id: 'manual-export', method: 'manual csv' },
    });
    expect(objectResult).toMatchObject({ inserted: 1, skipped: 0 });
  });

  it('is idempotent across replays and updates changed values without duplicating rows', () => {
    const request = {
      format: 'json' as const,
      content: JSON.stringify({
        rows: [
          {
            term: 'linen tote',
            metric: 'search_volume',
            value: 120,
            market: 'US',
            observedAt: '2026-12-01T00:00:00.000Z',
          },
        ],
      }),
      source: { id: 'manual-export', method: 'manual csv' },
    };
    expect(service.importMetrics(request)).toMatchObject({
      inserted: 1,
      updated: 0,
      unchanged: 0,
    });
    const laterService = new KeywordService({
      keywords,
      serp,
      metrics,
      products,
      links,
      listings,
      evidence,
      createId: createIds('later'),
      now: () => '2026-12-07T00:00:00.000Z',
    });
    expect(laterService.importMetrics(request)).toEqual({
      inserted: 0,
      updated: 0,
      unchanged: 1,
      skipped: 0,
      warnings: [],
    });
    expect(evidence.listBySource('third_party', 'manual-export')).toHaveLength(1);

    const changed = {
      ...request,
      content: JSON.stringify({
        rows: [
          {
            term: 'linen tote',
            metric: 'search_volume',
            value: 150,
            market: 'US',
            observedAt: '2026-12-01T00:00:00.000Z',
          },
        ],
      }),
    };
    expect(laterService.importMetrics(changed)).toEqual({
      inserted: 0,
      updated: 1,
      unchanged: 0,
      skipped: 0,
      warnings: [],
    });
    expect(laterService.importMetrics(changed)).toMatchObject({
      inserted: 0,
      updated: 0,
      unchanged: 1,
    });
    const keyword = keywords.findByTerm('linen tote', 'US')!;
    const estimates = metrics.listByKeyword(keyword.id);
    expect(estimates).toHaveLength(1);
    expect(estimates[0]).toMatchObject({
      value: 150,
      createdAt: '2026-12-06T00:00:00.000Z',
    });
    expect(evidence.listBySource('third_party', 'manual-export')).toHaveLength(2);
  });

  it('parses quoted CSV fields, escaped quotes, CRLF and trailing blank lines', () => {
    const content = [
      'term,metric,value,market,platform,unit,periodStart,periodEnd,observedAt,confidence',
      '"Linen, Tote",search_volume,120,US,etsy,searches,2026-11-01,2026-11-30,2026-12-01T00:00:00.000Z,0.8',
      '"He said ""hi"" mug",trend_index,55.5,US,,index,,,,0.5',
      '',
      '',
    ].join('\r\n');
    const result = service.importMetrics({
      format: 'csv',
      content,
      source: { id: 'manual-export', method: 'csv upload' },
    });
    expect(result).toEqual({
      inserted: 2,
      updated: 0,
      unchanged: 0,
      skipped: 0,
      warnings: [],
    });
    expect(keywords.findByTerm('Linen, Tote', 'US')).toBeDefined();
    expect(keywords.findByTerm('He said "hi" mug', 'US')).toBeDefined();
  });

  it('skips invalid rows with warnings and never defaults missing values to zero', () => {
    const result = service.importMetrics({
      format: 'json',
      content: JSON.stringify([
        { term: '', metric: 'search_volume', value: 10 },
        { term: 'mug', metric: 'bogus', value: 10 },
        { term: 'mug', metric: 'search_volume', value: -1 },
        { term: 'mug', metric: 'search_volume' },
        { term: 'mug', metric: 'search_volume', value: 10, confidence: 1.5 },
        { term: 'mug', metric: 'search_volume', value: 10, observedAt: 'not-a-date' },
        { term: 'valid mug', metric: 'search_volume', value: 0, market: 'US', unit: '  ' },
      ]),
      source: { id: 'manual-export', method: 'manual csv' },
    });
    expect(result.inserted).toBe(1);
    expect(result.skipped).toBe(6);
    expect(result.warnings).toHaveLength(6);
    for (const warning of result.warnings) {
      expect(warning).toMatch(/^Row \d+:/);
    }
    const valid = keywords.findByTerm('valid mug', 'US');
    expect(valid).toBeDefined();
    expect(metrics.listByKeyword(valid!.id)).toHaveLength(1);
    expect(metrics.listByKeyword(valid!.id)[0]?.value).toBe(0);
    expect(keywords.findByTerm('mug')).toBeUndefined();
  });

  it('scopes metric identities by market and platform', () => {
    const result = service.importMetrics({
      format: 'csv',
      content: [
        'term,metric,value,market,platform',
        'mug,search_volume,100,US,etsy',
        'mug,search_volume,110,US,amazon',
        'mug,search_volume,90,DE,etsy',
      ].join('\n'),
      source: { id: 'manual-export', method: 'manual csv' },
    });
    expect(result).toMatchObject({ inserted: 3, skipped: 0 });
    const us = keywords.findByTerm('mug', 'US')!;
    const de = keywords.findByTerm('mug', 'DE')!;
    expect(us.id).not.toBe(de.id);
    expect(metrics.listByKeyword(us.id)).toHaveLength(2);
    expect(metrics.listByKeyword(de.id)).toHaveLength(1);
    expect(
      metrics
        .listByKeyword(us.id)
        .map((row) => row.platformId ?? '')
        .sort((left, right) => left.localeCompare(right)),
    ).toEqual(['amazon', 'etsy']);
  });

  it('fails malformed JSON/CSV and missing CSV required headers as invalid input', () => {
    const expectInvalid = (run: () => unknown) => {
      try {
        run();
        throw new Error('expected AppError');
      } catch (error) {
        expect(error).toMatchObject({ code: 'INVALID_INPUT' });
      }
    };
    expectInvalid(() =>
      service.importMetrics({
        format: 'json',
        content: '{',
        source: { id: 'manual-export', method: 'manual csv' },
      }),
    );
    expectInvalid(() =>
      service.importMetrics({
        format: 'csv',
        content: 'metric,value\nsearch_volume,10',
        source: { id: 'manual-export', method: 'manual csv' },
      }),
    );
    expectInvalid(() =>
      service.importMetrics({
        format: 'csv',
        content: 'term,metric,value\n"unclosed,search_volume,10',
        source: { id: 'manual-export', method: 'manual csv' },
      }),
    );
    expectInvalid(() =>
      service.importMetrics({
        format: 'json',
        content: '[]',
        source: { id: 'Bad Source', method: 'manual csv' },
      }),
    );
  });
});
