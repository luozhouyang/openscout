import type { Keyword, KeywordObservation, TrendObservation } from '@product-scout/contracts';
import {
  createDatabase,
  ListingRepository,
  ObservationRepository,
  ProductLinkRepository,
  ProductRepository,
  ReviewAspectRepository,
  ReviewRepository,
} from '@product-scout/database';
import { extractCommentThemes, validateMarket } from '@product-scout/intelligence';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

import {
  ProductAnalysisService,
  type ProductAnalysisIntelligence,
  type ProductAnalysisKeywordPort,
} from './product-analysis-service.ts';

let handle: ReturnType<typeof createDatabase>;
let service: ProductAnalysisService;
let links: ProductLinkRepository;
let listings: ListingRepository;
let observations: ObservationRepository;
let products: ProductRepository;
let reviews: ReviewRepository;
let keywordObservations: KeywordObservation[];
let trendObservations: TrendObservation[];
type IntelligenceMock = {
  [K in keyof ProductAnalysisIntelligence]: Mock<ProductAnalysisIntelligence[K]>;
};
let intelligence: IntelligenceMock;

const MARKET = { id: 'US', countryCode: 'US', name: 'United States', currency: 'USD' } as const;
const PERIOD = {
  start: '2026-09-01T00:00:00.000Z',
  end: '2026-12-01T00:00:00.000Z',
};

const KEYWORDS: Record<string, Keyword> = {
  k1: { id: 'k1', term: 'linen tote', normalizedTerm: 'linen tote', marketId: 'US' },
  k2: { id: 'k2', term: 'canvas bag', normalizedTerm: 'canvas bag', marketId: 'US' },
};

/**
 * Keyword reads backed by the mutable fixtures above, so a test can seed
 * observations after the service is constructed.
 */
function keywordPort(): ProductAnalysisKeywordPort {
  return {
    findById: (id: string) => KEYWORDS[id],
    listObservations: (keywordIds?: readonly string[], limit?: number) =>
      keywordObservations
        .filter(
          (observation) => keywordIds === undefined || keywordIds.includes(observation.keywordId),
        )
        .slice(0, limit),
    listTrends: (query) =>
      trendObservations
        .filter(
          (trend) => query?.keywordIds === undefined || query.keywordIds.includes(trend.keywordId),
        )
        .slice(0, query?.limit),
  };
}

function marketMetric(value: number, unit: string, evidenceIds: string[]) {
  return {
    value,
    unit,
    sourceType: 'marketplace',
    methodology: 'fixture metric',
    confidence: 0.7,
    evidenceIds,
  };
}

const SCORING_NOW = '2026-12-15T10:00:00.000Z';

function marketResult(overrides: Record<string, unknown> = {}) {
  return {
    nicheId: 'p1',
    market: 'US',
    period: PERIOD,
    searchDemand: marketMetric(1200, 'searches', ['ev-k1']),
    listingCount: marketMetric(1, 'listings', ['ev-l1']),
    confidence: 0.7,
    status: 'partial' as const,
    warnings: ['market warning'],
    ...overrides,
  };
}

function competitionResult(
  overrides: { hhi?: number; evidenceIds?: string[]; confidence?: number } = {},
) {
  return {
    nicheId: 'p1',
    listingCount: 1,
    sellerCount: 1,
    priceDistribution: {
      values: [25],
      count: 1,
      min: 25,
      max: 25,
      p25: 25,
      median: 25,
      p75: 25,
      currency: 'USD',
    },
    topProducts: ['l2'],
    topSellers: ['etsy:s1'],
    concentration: {
      basis: 'review_concentration' as const,
      volumeBasis: 'declared_review_count' as const,
      hhi: overrides.hhi ?? 10_000,
      topN: 1,
      topShare: 1,
      reviewCount: 40,
      listingCount: 1,
      observedListingCount: 1,
      reviewCoverage: 1,
      normalized: false,
      warnings: [],
    },
    productSimilarity: 0.8,
    differentiationOpportunities: ['Price band gap'],
    confidence: overrides.confidence ?? 0.75,
    evidenceIds: overrides.evidenceIds ?? ['ev-l2'],
    warnings: [],
  };
}

function addListing(
  id: string,
  overrides: { price?: number; currency?: string; title?: string; sellerId?: string } = {},
): void {
  listings.upsert({
    id,
    productId: 'p1',
    platformId: 'etsy',
    externalId: `e-${id}`,
    url: `https://e.test/${id}`,
    title: overrides.title ?? `Listing ${id}`,
    ...(overrides.price === undefined ? {} : { price: overrides.price }),
    ...(overrides.currency === undefined ? {} : { currency: overrides.currency }),
    ...(overrides.sellerId === undefined ? {} : { sellerId: overrides.sellerId }),
    imageUrls: [],
    attributes: {},
    firstSeenAt: '2026-12-01T00:00:00.000Z',
    lastSeenAt: '2026-12-02T00:00:00.000Z',
  });
}

function addObservation(
  listingId: string,
  input: { reviewCount?: number; rating?: number; price?: number; evidenceId?: string },
): void {
  observations.insert({
    id: `obs-${listingId}`,
    listingId,
    observedAt: '2026-10-01T00:00:00.000Z',
    ...(input.reviewCount === undefined ? {} : { reviewCount: input.reviewCount }),
    ...(input.rating === undefined ? {} : { rating: input.rating }),
    ...(input.price === undefined ? {} : { price: input.price }),
    ...(input.evidenceId === undefined ? {} : { evidenceId: input.evidenceId }),
    sourceId: 'fixture-source',
  });
}

function addReview(input: {
  id: string;
  listingId: string;
  country?: string;
  evidenceId?: string;
  content?: string;
  rating?: number;
}): void {
  handle.sqlite
    .prepare(
      `INSERT INTO reviews
        (id, listing_id, external_id, rating, content, language, country, created_at, collected_at, evidence_id)
       VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`,
    )
    .run(
      input.id,
      input.listingId,
      input.id,
      input.rating ?? 5,
      input.content ?? 'Lovely soft linen tote',
      input.country ?? null,
      '2026-10-01T00:00:00.000Z',
      '2026-10-02T00:00:00.000Z',
      input.evidenceId ?? null,
    );
}

function addCompetitorListing(
  id: string,
  overrides: { price?: number; currency?: string; title?: string; sellerId?: string } = {},
): void {
  listings.upsert({
    id,
    platformId: 'etsy',
    externalId: `e-${id}`,
    url: `https://e.test/${id}`,
    title: overrides.title ?? `Listing ${id}`,
    ...(overrides.price === undefined ? {} : { price: overrides.price }),
    ...(overrides.currency === undefined ? {} : { currency: overrides.currency }),
    ...(overrides.sellerId === undefined ? {} : { sellerId: overrides.sellerId }),
    imageUrls: [],
    attributes: {},
    firstSeenAt: '2026-12-01T00:00:00.000Z',
    lastSeenAt: '2026-12-02T00:00:00.000Z',
  });
}

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  products = new ProductRepository(handle.db);
  listings = new ListingRepository(handle.db);
  observations = new ObservationRepository(handle.db);
  products.create({
    id: 'p1',
    canonicalName: 'Linen tote',
    productType: 'unknown',
    attributes: {},
    status: 'confirmed',
    decision: 'undecided',
  });
  addListing('l1', { price: 20, currency: 'USD', title: 'Linen tote' });
  links = new ProductLinkRepository(handle.db);
  links.upsertKeyword({ productId: 'p1', keywordId: 'k1', origin: 'manual', status: 'confirmed' });
  links.upsertCompetitor({
    productId: 'p1',
    listingId: 'l2',
    origin: 'manual',
    status: 'confirmed',
  });
  reviews = new ReviewRepository(handle.db);
  keywordObservations = [];
  trendObservations = [];
  intelligence = {
    validateMarket: vi.fn(() => ({
      nicheId: 'p1',
      market: 'US',
      period: PERIOD,
      searchDemand: marketMetric(1200, 'searches', ['ev-k1']),
      listingCount: marketMetric(1, 'listings', ['ev-l1']),
      confidence: 0.7,
      status: 'partial' as const,
      warnings: ['market warning'],
    })),
    analyzeCompetition: vi.fn(() => ({
      nicheId: 'p1',
      listingCount: 1,
      sellerCount: 1,
      priceDistribution: {
        values: [25],
        count: 1,
        min: 25,
        max: 25,
        p25: 25,
        median: 25,
        p75: 25,
        currency: 'USD',
      },
      topProducts: ['l2'],
      topSellers: ['etsy:s1'],
      concentration: {
        basis: 'review_concentration' as const,
        volumeBasis: 'declared_review_count' as const,
        hhi: 10_000,
        topN: 1,
        topShare: 1,
        reviewCount: 40,
        listingCount: 1,
        observedListingCount: 1,
        reviewCoverage: 1,
        normalized: false,
        warnings: [],
      },
      productSimilarity: 0.8,
      differentiationOpportunities: ['Price band gap'],
      confidence: 0.75,
      evidenceIds: ['ev-l2'],
      warnings: [],
    })),
    extractReviewThemes: vi.fn(() => []),
    extractCommentThemes: vi.fn(extractCommentThemes),
    analyzeCustomerSegmentsDetailed: vi.fn(() => ({ segments: [], warnings: [] })),
  };
  service = new ProductAnalysisService({
    products,
    links,
    listings,
    reviews,
    keywords: keywordPort(),
    observations,
    intelligence,
  });
});

afterEach(() => handle.close());

describe('ProductAnalysisService scope', () => {
  it('keeps only confirmed links and excludes own listings from competitors', async () => {
    const scope = await service.resolveScope({
      productId: 'p1',
      market: MARKET,
      period: PERIOD,
    });
    expect(scope.ownListings.map((listing) => listing.id)).toEqual(['l1']);
    expect(scope.keywords.confirmed.map((link) => link.keywordId)).toEqual(['k1']);
    expect(scope.competitors.confirmed.map((link) => link.listingId)).toEqual(['l2']);
    expect(scope.competitors.confirmed.some((link) => link.listingId === 'l1')).toBe(false);
  });

  it('leaves proposed links proposed and never counts them as confirmed', async () => {
    links.upsertKeyword({ productId: 'p1', keywordId: 'k2', origin: 'derived' });
    links.upsertCompetitor({ productId: 'p1', listingId: 'l3', origin: 'derived' });

    const scope = await service.resolveScope({ productId: 'p1', market: MARKET, period: PERIOD });

    expect(scope.keywords.confirmed.map((link) => link.keywordId)).toEqual(['k1']);
    expect(scope.keywords.proposed.map((link) => link.keywordId)).toEqual(['k2']);
    expect(scope.competitors.confirmed.map((link) => link.listingId)).toEqual(['l2']);
    expect(scope.competitors.proposed.map((link) => link.listingId)).toEqual(['l3']);
  });

  it('drops a confirmed competitor link that points at an own listing', async () => {
    links.upsertCompetitor({
      productId: 'p1',
      listingId: 'l1',
      origin: 'manual',
      status: 'confirmed',
    });

    const scope = await service.resolveScope({ productId: 'p1', market: MARKET, period: PERIOD });

    expect(scope.competitors.confirmed.map((link) => link.listingId)).toEqual(['l2']);
  });

  it('warns about missing keywords and reviews without inventing evidence', async () => {
    const fresh = new ProductAnalysisService({
      products: new ProductRepository(handle.db),
      links: {
        listKeywords: () => [],
        listCompetitors: () => [],
      } as never,
      listings: new ListingRepository(handle.db),
      reviews: new ReviewRepository(handle.db),
      keywords: { listObservations: () => [], listTrends: () => [] } as never,
      intelligence: {
        validateMarket: vi.fn(),
        analyzeCompetition: vi.fn(),
        extractReviewThemes: vi.fn(() => []),
        extractCommentThemes: vi.fn(() => []),
        analyzeCustomerSegmentsDetailed: vi.fn(() => ({ segments: [], warnings: [] })),
      } as never,
    });

    const scope = await fresh.resolveScope({ productId: 'p1', market: MARKET, period: PERIOD });

    expect(scope.warnings).toContain('product.keywordsMissing');
    expect(scope.warnings).toContain('product.reviewsMissing');
    expect(scope.evidenceIds).toEqual([]);
  });

  it('fails with PRODUCT_NOT_FOUND for an unknown product', async () => {
    await expect(
      service.resolveScope({ productId: 'missing', market: MARKET, period: PERIOD }),
    ).rejects.toThrow(/PRODUCT_NOT_FOUND/);
  });
});

describe('ProductAnalysisService demand analysis', () => {
  it('returns insufficient_data without confirmed keywords', async () => {
    links.removeKeyword('p1', 'k1');

    const result = await service.getDemandAnalysis({
      productId: 'p1',
      market: MARKET,
      period: PERIOD,
    });

    expect(result.status).toBe('insufficient_data');
    expect(result.warnings).toContain('product.keywordsMissing');
    expect(result.searchDemand).toBeUndefined();
    expect(result.observedTrend?.status).toBe('insufficient_data');
    expect(result.trendPoints).toEqual([]);
    expect(result.scope).toEqual({ kind: 'product', productId: 'p1', marketId: 'US' });
    expect(result.metricDefinitions?.['product.priceDistribution']?.basis).toBe('listing_price');
    expect(intelligence.validateMarket).not.toHaveBeenCalled();
  });

  it('returns observation-backed trend metrics with merged evidence', async () => {
    observations.insert({
      id: 'obs-o1',
      listingId: 'l1',
      observedAt: '2026-10-01T00:00:00.000Z',
      reviewCount: 100,
      sourceId: 'fixture-source',
      evidenceId: 'ev-o1',
    });
    observations.insert({
      id: 'obs-o2',
      listingId: 'l1',
      observedAt: '2026-10-11T00:00:00.000Z',
      reviewCount: 150,
      sourceId: 'fixture-source',
      evidenceId: 'ev-o2',
    });

    const result = await service.getDemandAnalysis({
      productId: 'p1',
      market: MARKET,
      period: PERIOD,
    });

    expect(result.observedTrend?.status).toBe('ok');
    expect(result.observedTrend?.observationPoints).toBe(2);
    expect(result.observedTrend?.reviewVelocity?.value).toBeCloseTo(5);
    expect(result.observedTrend?.reviewVelocity?.method).toBe('listing_observation_proxy');
    expect(result.observedTrend?.evidenceIds).toEqual(expect.arrayContaining(['ev-o1', 'ev-o2']));
    expect(result.evidenceIds).toEqual(expect.arrayContaining(['ev-o1', 'ev-o2']));
  });

  it('reports insufficient observed trend from a single observation timestamp', async () => {
    observations.insert({
      id: 'obs-only',
      listingId: 'l1',
      observedAt: '2026-10-01T00:00:00.000Z',
      reviewCount: 100,
      sourceId: 'fixture-source',
      evidenceId: 'ev-only',
    });

    const result = await service.getDemandAnalysis({
      productId: 'p1',
      market: MARKET,
      period: PERIOD,
    });

    expect(result.observedTrend?.status).toBe('insufficient_data');
    expect(result.observedTrend?.reviewVelocity).toBeUndefined();
    expect(result.observedTrend?.warnings.join(' ')).toContain(
      'two distinct observation timestamps',
    );
  });

  it('keeps keywordsMissing but returns partial when observed trend is available', async () => {
    links.removeKeyword('p1', 'k1');
    observations.insert({
      id: 'obs-k1',
      listingId: 'l1',
      observedAt: '2026-10-01T00:00:00.000Z',
      reviewCount: 100,
      sourceId: 'fixture-source',
      evidenceId: 'ev-k1',
    });
    observations.insert({
      id: 'obs-k2',
      listingId: 'l1',
      observedAt: '2026-10-11T00:00:00.000Z',
      reviewCount: 130,
      sourceId: 'fixture-source',
      evidenceId: 'ev-k2',
    });

    const result = await service.getDemandAnalysis({
      productId: 'p1',
      market: MARKET,
      period: PERIOD,
    });

    expect(result.status).toBe('partial');
    expect(result.warnings).toContain('product.keywordsMissing');
    expect(result.observedTrend?.reviewVelocity?.value).toBeCloseTo(3);
    expect(result.evidenceIds).toEqual(expect.arrayContaining(['ev-k1', 'ev-k2']));
    expect(intelligence.validateMarket).not.toHaveBeenCalled();
  });

  it('never fabricates a demand metric when keyword observations are missing', async () => {
    // The keyword is confirmed, but no observation was ever persisted. Running
    // the real market engine proves the service reports the gap instead of
    // borrowing another keyword's demand or emitting a zero.
    const realMarketService = new ProductAnalysisService({
      products: new ProductRepository(handle.db),
      links,
      listings,
      reviews: new ReviewRepository(handle.db),
      keywords: keywordPort(),
      observations,
      intelligence: {
        validateMarket,
        analyzeCompetition: vi.fn(),
        extractReviewThemes: vi.fn(() => []),
        extractCommentThemes: vi.fn(() => []),
        analyzeCustomerSegmentsDetailed: vi.fn(() => ({ segments: [], warnings: [] })),
      },
    });

    const result = await realMarketService.getDemandAnalysis({
      productId: 'p1',
      market: MARKET,
      period: PERIOD,
    });

    expect(result.searchDemand).toBeUndefined();
    expect(result.growthRate).toBeUndefined();
    expect(result.trendPoints).toEqual([]);
    expect(result.warnings).toContain(
      'search demand unavailable: no keyword search volume observations',
    );
    expect(result.warnings).toContain(
      'growth rate unavailable: no observations with a usable value',
    );
    // Keywords are confirmed, so the missing-demand warning is not mislabelled
    // as missing keywords.
    expect(result.warnings).not.toContain('product.keywordsMissing');
    // The only metric that survives is the one backed by an observed listing.
    expect(result.listingCount).toMatchObject({ value: 1, unit: 'listings' });
  });

  it('passes keyword observations and listing facts into the market engine', async () => {
    addObservation('l1', { reviewCount: 12, evidenceId: 'ev-l1' });
    keywordObservations = [
      {
        id: 'ko1',
        keywordId: 'k1',
        observedAt: '2026-10-01T00:00:00.000Z',
        searchVolume: 1200,
        trendIndex: 52,
        sourceId: 'fixture-source',
        evidenceId: 'ev-k1',
      },
    ];
    trendObservations = [
      {
        id: 't1',
        keywordId: 'k1',
        periodStart: '2026-09-01T00:00:00.000Z',
        periodEnd: '2026-10-01T00:00:00.000Z',
        value: 60,
        sourceId: 'fixture-source',
        evidenceId: 'ev-t1',
      },
    ];

    const result = await service.getDemandAnalysis({
      productId: 'p1',
      market: MARKET,
      period: PERIOD,
    });

    expect(['ok', 'partial', 'insufficient_data']).toContain(result.status);
    expect(result.status).toBe('partial');
    expect(result.evidenceIds.length).toBeGreaterThan(0);

    const call = intelligence.validateMarket.mock.calls.at(0)?.[0];
    expect(call).toBeDefined();
    if (call === undefined) {
      throw new Error('expected the analysis engine to be called');
    }
    expect(call.currency).toBe('USD');
    expect(call.period).toEqual(PERIOD);
    expect(call.salesEstimates).toEqual([]);
    expect(call.evidenceIds).toEqual(['ev-l1']);
    expect(call.listings).toEqual([{ reviewCount: 12, price: 20, evidenceIds: ['ev-l1'] }]);
    expect(call.keywordObservations).toEqual([
      {
        keywordId: 'k1',
        observedAt: '2026-10-01T00:00:00.000Z',
        searchVolume: 1200,
        trendIndex: 52,
        evidenceIds: ['ev-k1'],
      },
    ]);

    expect(result.searchDemand).toMatchObject({ value: 1200, unit: 'searches' });
    expect(result.trendPoints).toEqual([
      {
        keywordId: 'k1',
        periodStart: '2026-09-01T00:00:00.000Z',
        periodEnd: '2026-10-01T00:00:00.000Z',
        value: 60,
        evidenceId: 'ev-t1',
      },
    ]);
  });

  it('warns about market currency mismatch and mixed currencies', async () => {
    addListing('l3', { price: 18, currency: 'EUR' });
    addObservation('l1', { reviewCount: 12, evidenceId: 'ev-l1' });
    addObservation('l3', { reviewCount: 5, evidenceId: 'ev-l3' });

    const result = await service.getDemandAnalysis({
      productId: 'p1',
      market: MARKET,
      period: PERIOD,
    });

    expect(result.warnings).toContain('product.marketCurrencyMismatch');
    expect(result.warnings).toContain('product.mixedCurrencies');

    const call = intelligence.validateMarket.mock.calls.at(0)?.[0];
    expect(call).toBeDefined();
    if (call === undefined) {
      throw new Error('expected the analysis engine to be called');
    }
    expect(call.listings).toEqual([
      { reviewCount: 12, price: 20, evidenceIds: ['ev-l1'] },
      { reviewCount: 5, evidenceIds: ['ev-l3'] },
    ]);
  });

  it('keeps other-currency listings out of price metrics but in the evidence', async () => {
    addListing('l3', { price: 18, currency: 'EUR' });
    addObservation('l1', { reviewCount: 12, evidenceId: 'ev-l1' });
    addObservation('l3', { reviewCount: 5, evidenceId: 'ev-l3' });

    const result = await service.getDemandAnalysis({
      productId: 'p1',
      market: MARKET,
      period: PERIOD,
    });

    const call = intelligence.validateMarket.mock.calls.at(0)?.[0];
    expect(call).toBeDefined();
    if (call === undefined) {
      throw new Error('expected the analysis engine to be called');
    }
    expect(call.listings).toEqual([
      { reviewCount: 12, price: 20, evidenceIds: ['ev-l1'] },
      { reviewCount: 5, evidenceIds: ['ev-l3'] },
    ]);
    expect(result.evidenceIds).toContain('ev-l3');
  });

  it('uses the unified trend analysis series when a trend service is wired', async () => {
    keywordObservations = [
      {
        id: 'ko-fallback',
        keywordId: 'k1',
        observedAt: '2026-10-01T00:00:00.000Z',
        searchVolume: 999,
        sourceId: 'old',
        evidenceId: 'ev-old',
      },
    ];
    const getAnalysisSeries = vi.fn(() => [
      {
        keywordId: 'k1',
        observedAt: '2026-10-15T00:00:00.000Z',
        searchVolume: 1200,
        sourceId: 'manual',
        sourceType: 'user_provided' as const,
        evidenceIds: ['ev-k1-new'],
      },
      {
        keywordId: 'k1',
        observedAt: '2026-09-01T00:00:00.000Z',
        trendIndex: 60,
        sourceId: 'manual',
        sourceType: 'user_provided' as const,
        evidenceIds: [],
      },
    ]);
    const wired = new ProductAnalysisService({
      products,
      links,
      listings,
      reviews: new ReviewRepository(handle.db),
      keywords: keywordPort(),
      observations,
      intelligence,
      trends: { getAnalysisSeries },
    });

    await wired.getDemandAnalysis({
      productId: 'p1',
      market: MARKET,
      period: PERIOD,
    });

    expect(getAnalysisSeries).toHaveBeenCalledWith({
      keywordIds: ['k1'],
      from: PERIOD.start,
      to: PERIOD.end,
    });
    const call = intelligence.validateMarket.mock.calls.at(0)?.[0];
    expect(call).toBeDefined();
    if (call === undefined) {
      throw new Error('expected the analysis engine to be called');
    }
    expect(call.keywordObservations).toEqual([
      {
        keywordId: 'k1',
        observedAt: '2026-10-15T00:00:00.000Z',
        searchVolume: 1200,
        sourceId: 'manual',
        sourceType: 'user_provided',
        evidenceIds: ['ev-k1-new'],
      },
      {
        keywordId: 'k1',
        observedAt: '2026-09-01T00:00:00.000Z',
        trendIndex: 60,
        sourceId: 'manual',
        sourceType: 'user_provided',
      },
    ]);
  });
});

describe('ProductAnalysisService competition analysis', () => {
  it('returns insufficient_data when no competitor is confirmed', async () => {
    links.removeCompetitor('p1', 'l2');

    const result = await service.getCompetitionAnalysis({ productId: 'p1', market: MARKET });

    expect(result.status).toBe('insufficient_data');
    expect(result.warnings).toContain('product.competitorsMissing');
    expect(result.competitorCount).toBe(0);
    expect(result.competitorSource).toBe('none');
    expect(result.scope).toEqual({ kind: 'product', productId: 'p1', marketId: 'US' });
    expect(result.metricDefinitions?.['product.reviewConcentration']?.basis).toBe(
      'review_concentration',
    );
    expect(intelligence.analyzeCompetition).not.toHaveBeenCalled();
  });

  it('never includes own listings in the competitor set', async () => {
    addObservation('l1', { reviewCount: 12, evidenceId: 'ev-l1' });

    const result = await service.getCompetitionAnalysis({ productId: 'p1', market: MARKET });

    expect(result.competitorCount).toBe(0);
    expect(result.topProducts).not.toContain('l1');
  });

  it('analyzes confirmed competitors and labels concentration as review concentration', async () => {
    addCompetitorListing('l2', {
      price: 25,
      currency: 'USD',
      title: 'Rival linen tote',
      sellerId: 's1',
    });
    addObservation('l2', { reviewCount: 40, evidenceId: 'ev-l2' });
    addReview({
      id: 'r2',
      listingId: 'l2',
      content: 'Nice sturdy tote',
      evidenceId: 'ev-r2',
      rating: 4,
    });

    const result = await service.getCompetitionAnalysis({ productId: 'p1', market: MARKET });

    expect(result.status).toBe('ok');
    expect(result.competitorSource).toBe('manual');
    expect(result.competitorCount).toBe(1);
    expect(result.sellerCount).toBe(1);
    expect(result.concentrationBasis).toBe('review_concentration');
    expect(result.concentrationHhi).toBe(10_000);
    expect(result.topShare).toBe(1);
    expect(result.reviewVolumeBasis).toBe('declared_review_count');
    expect(result.productSimilarity).toBe(0.8);
    expect(result.differentiationOpportunities).toEqual(['Price band gap']);
    expect(result.priceDistribution).toMatchObject({
      currency: 'USD',
      sampleSize: 1,
      min: 25,
      max: 25,
      median: 25,
    });

    const call = intelligence.analyzeCompetition.mock.calls.at(0)?.[0];
    expect(call).toBeDefined();
    if (call === undefined) {
      throw new Error('expected the analysis engine to be called');
    }
    expect(call.listings).toEqual([
      {
        id: 'l2',
        platform: 'etsy',
        externalId: 'e-l2',
        title: 'Rival linen tote',
        price: { amount: 25, currency: 'USD' },
        reviewCount: 40,
        seller: { externalId: 's1' },
        attributes: {},
      },
    ]);
    expect(call.reviews).toEqual([{ id: 'r2', listingId: 'l2', content: 'Nice sturdy tote' }]);
    expect(call.evidenceIds).toEqual(['ev-l2', 'ev-r2']);
  });
});
describe('ProductAnalysisService customer analysis', () => {
  it('returns insufficient_data when the product has no own reviews', async () => {
    const result = await service.getCustomerAnalysis({ productId: 'p1', market: MARKET });

    expect(result.status).toBe('insufficient_data');
    expect(result.warnings).toContain('product.reviewsMissing');
    expect(result.segments).toEqual([]);
    expect(result.evidenceSource).toBeUndefined();
    expect(result.confidence).toBe(0);
    expect(result.scope).toEqual({ kind: 'product', productId: 'p1', marketId: 'US' });
  });

  it('falls back to grounded competitor reviews as a separate cohort when own reviews are empty', async () => {
    addCompetitorListing('l2', { title: 'Rival tote', currency: 'USD' });
    addReview({ id: 'r2', listingId: 'l2', country: 'DE', evidenceId: 'ev-r2' });
    intelligence.extractReviewThemes.mockReturnValue([
      { theme: 'sturdy', sentiment: 'positive', count: 1, evidenceIds: ['ev-r2'] },
    ]);
    intelligence.analyzeCustomerSegmentsDetailed.mockReturnValue({
      segments: [
        {
          id: 'segment-competitor',
          name: 'Review-driven customer segment',
          targetCountries: ['DE'],
          interests: ['sturdy'],
          purchaseScenarios: [],
          purchaseMotivations: [],
          painPoints: [],
          priceSensitivity: 'unknown',
          evidenceIds: ['ev-r2'],
          confidence: 0.4,
        },
      ],
      warnings: [],
    });

    const result = await service.getCustomerAnalysis({ productId: 'p1', market: MARKET });

    expect(result.segments.length).toBeGreaterThan(0);
    expect(result.evidenceSource).toBe('competitor_reviews');
    expect(result.warnings).toContain('product.customerCompetitorCohort');
    expect(result.warnings).toContain('product.reviewsMissing');
    expect(result.countryDistribution).toEqual([
      { country: 'DE', count: 1, evidenceIds: ['ev-r2'] },
    ]);
    expect(result.evidenceIds).toEqual(['ev-r2']);
    expect(intelligence.extractReviewThemes).toHaveBeenCalledTimes(1);
    expect(intelligence.analyzeCustomerSegmentsDetailed).toHaveBeenCalledTimes(1);
  });

  it('keeps own reviews when grounded competitor reviews also exist and never mixes sources', async () => {
    addCompetitorListing('l2', { title: 'Rival tote', currency: 'USD' });
    addReview({
      id: 'r1',
      listingId: 'l1',
      country: 'United States',
      evidenceId: 'ev-r1',
      content: 'Love this soft linen tote',
    });
    addReview({ id: 'r2', listingId: 'l2', country: 'DE', evidenceId: 'ev-r2' });
    intelligence.extractReviewThemes.mockReturnValue([
      { theme: 'linen', sentiment: 'positive', count: 1, evidenceIds: ['ev-r1'] },
    ]);

    const result = await service.getCustomerAnalysis({ productId: 'p1', market: MARKET });

    expect(result.evidenceSource).toBe('own_reviews');
    expect(result.evidenceIds).not.toContain('ev-r2');
    expect(result.countryDistribution).toEqual([
      { country: 'US', count: 1, evidenceIds: ['ev-r1'] },
    ]);
    expect(result.warnings).not.toContain('product.customerCompetitorCohort');
    const themesCall = intelligence.extractReviewThemes.mock.calls.at(0)?.[0] ?? [];
    expect(themesCall.map((review) => review.evidenceId)).toEqual(['ev-r1']);
    expect(themesCall.some((review) => review.evidenceId === 'ev-r2')).toBe(false);
  });

  it('does not warn about ungrounded competitor reviews when own reviews are used', async () => {
    addCompetitorListing('l2', { title: 'Rival tote', currency: 'USD' });
    addReview({ id: 'r1', listingId: 'l1', country: 'US', evidenceId: 'ev-r1' });
    addReview({ id: 'r2', listingId: 'l2', country: 'DE' });

    const result = await service.getCustomerAnalysis({ productId: 'p1', market: MARKET });

    expect(result.evidenceSource).toBe('own_reviews');
    expect(result.warnings).not.toContain('product.reviewsWithoutEvidence');
  });

  it('counts review rows while deduplicating a shared evidence id', async () => {
    addReview({ id: 'r1', listingId: 'l1', country: 'US', evidenceId: 'ev-shared' });
    addReview({ id: 'r2', listingId: 'l1', country: 'US', evidenceId: 'ev-shared' });

    const result = await service.getCustomerAnalysis({ productId: 'p1', market: MARKET });

    expect(result.countryDistribution).toEqual([
      { country: 'US', count: 2, evidenceIds: ['ev-shared'] },
    ]);
  });

  it('warns when competitor reviews carry no evidence id', async () => {
    addCompetitorListing('l2', { title: 'Rival tote', currency: 'USD' });
    addReview({ id: 'r2', listingId: 'l2', country: 'DE' });

    const result = await service.getCustomerAnalysis({ productId: 'p1', market: MARKET });

    expect(result.status).toBe('insufficient_data');
    expect(result.segments).toEqual([]);
    expect(result.evidenceIds).toEqual([]);
    expect(result.warnings).toContain('product.reviewsWithoutEvidence');
    expect(intelligence.extractReviewThemes).not.toHaveBeenCalled();
  });

  it('merges normalized countries and counts review rows instead of evidence ids', async () => {
    addReview({
      id: 'r1',
      listingId: 'l1',
      country: 'United States',
      evidenceId: 'ev-r1',
    });
    addReview({ id: 'r2', listingId: 'l1', country: '美国', evidenceId: 'ev-r2' });
    addReview({ id: 'r3', listingId: 'l1', country: 'unknown', evidenceId: 'ev-r3' });

    intelligence.extractReviewThemes.mockReturnValue([
      { theme: 'linen', sentiment: 'positive', count: 1, evidenceIds: ['ev-r1'] },
    ]);

    const result = await service.getCustomerAnalysis({ productId: 'p1', market: MARKET });

    expect(result.evidenceSource).toBe('own_reviews');
    expect(result.countryDistribution).toEqual([
      { country: 'US', count: 2, evidenceIds: ['ev-r1', 'ev-r2'] },
    ]);
    const call = intelligence.analyzeCustomerSegmentsDetailed.mock.calls.at(0)?.[0];
    expect(call?.countrySignals).toEqual([
      { country: 'US', count: 2, evidenceIds: ['ev-r1', 'ev-r2'] },
    ]);
  });

  it('derives segments from own reviews and confirmed keyword observations', async () => {
    addReview({
      id: 'r1',
      listingId: 'l1',
      country: 'US',
      evidenceId: 'ev-r1',
      content: 'Love this soft linen tote',
    });
    keywordObservations = [
      {
        id: 'ko1',
        keywordId: 'k1',
        observedAt: '2026-10-01T00:00:00.000Z',
        searchVolume: 1200,
        sourceId: 'fixture-source',
        evidenceId: 'ev-k1',
      },
    ];
    intelligence.extractReviewThemes.mockReturnValue([
      { theme: 'linen', sentiment: 'positive', count: 1, evidenceIds: ['ev-r1'] },
    ]);
    intelligence.analyzeCustomerSegmentsDetailed.mockReturnValue({
      segments: [
        {
          id: 'segment-1',
          name: 'Customers in US',
          targetCountries: ['US'],
          interests: ['linen'],
          purchaseScenarios: [],
          purchaseMotivations: ['gift giving'],
          painPoints: ['flimsy straps'],
          priceSensitivity: 'unknown',
          evidenceIds: ['ev-r1', 'ev-k1'],
          confidence: 0.5,
        },
      ],
      warnings: [],
    });

    const result = await service.getCustomerAnalysis({ productId: 'p1', market: MARKET });

    expect(result.status).toBe('partial');
    expect(result.segments).toEqual([{ name: 'Customers in US' }]);
    expect(result.painPoints).toEqual(['flimsy straps']);
    expect(result.motivations).toEqual(['gift giving']);
    expect(result.confidence).toBe(0.5);
    expect(result.evidenceIds).toEqual(['ev-r1', 'ev-k1']);
    expect(result.warnings).toContain('product.priceSignalsMissing');

    const themesCall = intelligence.extractReviewThemes.mock.calls.at(0)?.[0];
    expect(themesCall).toEqual([
      { id: 'r1', content: 'Love this soft linen tote', rating: 5, evidenceId: 'ev-r1' },
    ]);

    const call = intelligence.analyzeCustomerSegmentsDetailed.mock.calls.at(0)?.[0];
    expect(call).toBeDefined();
    if (call === undefined) {
      throw new Error('expected the analysis engine to be called');
    }
    expect(call.countrySignals).toEqual([{ country: 'US', count: 1, evidenceIds: ['ev-r1'] }]);
    expect(call.keywordSignals).toEqual([
      { keyword: 'linen tote', count: 1, evidenceIds: ['ev-k1'], kind: 'interest' },
    ]);
    expect(call.priceSignals).toEqual([]);
  });

  it('warns instead of borrowing unsourced reviews', async () => {
    addReview({ id: 'r1', listingId: 'l1', country: 'US' });

    const result = await service.getCustomerAnalysis({ productId: 'p1', market: MARKET });

    expect(result.status).toBe('insufficient_data');
    expect(result.warnings).toContain('product.reviewsWithoutEvidence');
    expect(result.segments).toEqual([]);
    expect(intelligence.extractReviewThemes).not.toHaveBeenCalled();
  });
});

it('adds social comment themes from their own source without polluting review themes', async () => {
  addReview({
    id: 'r1',
    listingId: 'l1',
    country: 'US',
    evidenceId: 'ev-r1',
    content: 'Love this soft linen tote',
  });
  intelligence.extractReviewThemes.mockReturnValue([
    { theme: 'linen', sentiment: 'positive', count: 1, evidenceIds: ['ev-r1'] },
  ]);
  const socialService = new ProductAnalysisService({
    products: new ProductRepository(handle.db),
    links,
    listings,
    reviews: new ReviewRepository(handle.db),
    keywords: keywordPort(),
    observations,
    socialPostListings: {
      listByListingIds: () => [{ postId: 'sp1', listingId: 'l1', evidenceId: 'ev-sp1' }],
    } as never,
    socialPosts: {
      findByIds: () => [{ id: 'sp1', evidenceId: 'ev-post1', platform: 'instagram' }],
    } as never,
    socialComments: {
      listByPost: () => [
        { id: 'c1', postId: 'sp1', text: 'Cozy gift for friends', evidenceId: 'ev-c1' },
        { id: 'c2', postId: 'sp1', text: 'Cozy gift idea', evidenceId: 'ev-c2' },
        { id: 'c3', postId: 'sp1', text: 'No evidence comment' },
      ],
    } as never,
    intelligence,
  });

  const result = await socialService.getCustomerAnalysis({ productId: 'p1', market: MARKET });

  expect(result.socialThemes).toEqual([
    { theme: 'cozy gift', count: 2, evidenceIds: ['ev-c1', 'ev-c2'] },
  ]);
  expect(result.warnings).toContain('product.socialCommentsIncluded');
  expect(result.evidenceIds).toEqual(expect.arrayContaining(['ev-r1', 'ev-c1', 'ev-c2']));
  const call = intelligence.analyzeCustomerSegmentsDetailed.mock.calls.at(0)?.[0];
  expect(call?.reviewThemes).toEqual(
    expect.arrayContaining([
      { theme: 'linen', sentiment: 'positive', count: 1, evidenceIds: ['ev-r1'] },
      {
        theme: 'cozy gift',
        sentiment: 'neutral',
        count: 2,
        evidenceIds: ['ev-c1', 'ev-c2'],
      },
    ]),
  );
});

it('keeps grounded social themes on zero-review early return without fabricating review themes', async () => {
  const socialService = new ProductAnalysisService({
    products: new ProductRepository(handle.db),
    links,
    listings,
    reviews: new ReviewRepository(handle.db),
    keywords: keywordPort(),
    observations,
    socialPostListings: {
      listByListingIds: () => [{ postId: 'sp1', listingId: 'l1', evidenceId: 'ev-sp1' }],
    } as never,
    socialPosts: {
      findByIds: () => [{ id: 'sp1', evidenceId: 'ev-post1', platform: 'instagram' }],
    } as never,
    socialComments: {
      listByPost: () => [
        { id: 'c1', postId: 'sp1', text: 'Cozy gift for friends', evidenceId: 'ev-c1' },
        { id: 'c2', postId: 'sp1', text: 'Cozy gift idea', evidenceId: 'ev-c2' },
      ],
    } as never,
    intelligence,
  });

  const result = await socialService.getCustomerAnalysis({ productId: 'p1', market: MARKET });

  expect(result.status).toBe('insufficient_data');
  expect(result.segments).toEqual([]);
  expect(result.evidenceSource).toBeUndefined();
  expect(result.socialThemes).toEqual([
    { theme: 'cozy gift', count: 2, evidenceIds: ['ev-c1', 'ev-c2'] },
  ]);
  expect(result.warnings).toContain('product.socialCommentsIncluded');
  expect(result.evidenceIds).toEqual(['ev-c1', 'ev-c2']);
  expect(intelligence.extractReviewThemes).not.toHaveBeenCalled();
  expect(intelligence.analyzeCustomerSegmentsDetailed).not.toHaveBeenCalled();
});

describe('ProductAnalysisService.getReviewSummary', () => {
  it('returns insufficient_data without collected reviews or a declared rating', async () => {
    const summary = await service.getReviewSummary('p1');
    expect(summary.status).toBe('insufficient_data');
    expect(summary.collectedReviewCount).toBe(0);
    expect(summary.averageRating).toBeUndefined();
    expect(summary.declaredAverageRating).toBeUndefined();
    expect(summary.ratingDistribution).toEqual([
      { rating: 5, count: 0, ratio: 0 },
      { rating: 4, count: 0, ratio: 0 },
      { rating: 3, count: 0, ratio: 0 },
      { rating: 2, count: 0, ratio: 0 },
      { rating: 1, count: 0, ratio: 0 },
    ]);
    expect(summary.aspects).toEqual([]);
    expect(summary.analysis).toMatchObject({ status: 'idle', method: 'rule' });
    expect(summary.themes).toEqual([]);
    expect(summary.warnings).toContain('product.reviewsMissing');
  });

  it('reports the declared average rating before any review row is collected', async () => {
    addObservation('l1', { rating: 4.5, reviewCount: 20 });

    const summary = await service.getReviewSummary('p1');

    expect(summary.declaredAverageRating).toBe(4.5);
    expect(summary.declaredReviewCount).toBe(20);
    expect(summary.collectedReviewCount).toBe(0);
    expect(summary.averageRating).toBeUndefined();
    expect(summary.status).toBe('partial');
    expect(summary.warnings).toContain('product.reviewsMissing');
  });

  it('pages collected review rows with their listing context', async () => {
    addReview({ id: 'r1', listingId: 'l1', rating: 5, content: 'Newest' });
    addReview({ id: 'r2', listingId: 'l1', rating: 4, content: 'Older' });

    const page = await service.listReviews('p1', { limit: 1, offset: 0 });

    expect(page.total).toBe(2);
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
      platform: 'etsy',
      listingTitle: 'Linen tote',
      listingUrl: 'https://e.test/l1',
      content: 'Newest',
    });
  });

  it('averages rated reviews, reports declared counts and extracts evidence-backed themes', async () => {
    addObservation('l1', { reviewCount: 5 });
    addReview({
      id: 'r1',
      listingId: 'l1',
      rating: 5,
      evidenceId: 'ev-r1',
      content: 'Soft linen tote',
    });
    addReview({
      id: 'r2',
      listingId: 'l1',
      rating: 4,
      evidenceId: 'ev-r2',
      content: 'Soft linen bag',
    });
    intelligence.extractReviewThemes.mockReturnValue([
      { theme: 'soft linen', sentiment: 'positive', count: 2, evidenceIds: ['ev-r1', 'ev-r2'] },
    ]);

    const summary = await service.getReviewSummary('p1');

    expect(summary.collectedReviewCount).toBe(2);
    expect(summary.declaredReviewCount).toBe(5);
    expect(summary.reviewCoverage).toBe(1);
    expect(summary.averageRating).toBe(4.5);
    expect(summary.ratingDistribution).toEqual([
      { rating: 5, count: 1, ratio: 0.5 },
      { rating: 4, count: 1, ratio: 0.5 },
      { rating: 3, count: 0, ratio: 0 },
      { rating: 2, count: 0, ratio: 0 },
      { rating: 1, count: 0, ratio: 0 },
    ]);
    expect(summary.themes).toEqual([
      { name: 'soft linen', sentiment: 'positive', count: 2, evidenceIds: ['ev-r1', 'ev-r2'] },
    ]);
    expect(summary.evidenceIds).toEqual(['ev-r1', 'ev-r2']);
    expect(summary.status).toBe('ok');
  });

  it('warns when some reviews have no evidence and excludes them from themes', async () => {
    addReview({ id: 'r1', listingId: 'l1', rating: 5, evidenceId: 'ev-r1', content: 'Soft linen' });
    addReview({ id: 'r2', listingId: 'l1', rating: 4, content: 'No evidence' });
    intelligence.extractReviewThemes.mockReturnValue([]);

    const summary = await service.getReviewSummary('p1');

    expect(summary.warnings).toContain('product.reviewsWithoutEvidence');
    expect(summary.status).toBe('partial');
  });

  it('fails with PRODUCT_NOT_FOUND for an unknown product', async () => {
    await expect(service.getReviewSummary('missing')).rejects.toThrow(/PRODUCT_NOT_FOUND/);
  });

  it('aggregates persisted aspects, exposes analysis state and scopes to one listing', async () => {
    addListing('l2', { title: 'Canvas bag' });
    addReview({ id: 'r1', listingId: 'l1', rating: 5, content: 'Fast shipping' });
    addReview({ id: 'r2', listingId: 'l2', rating: 1, content: 'Slow shipping' });
    const aspectRepo = new ReviewAspectRepository(handle.db);
    const extraction = (reviewId: string) => ({
      reviewId,
      listingId: reviewId === 'r1' ? 'l1' : 'l2',
      contentHash: 'hash',
      extractorVersion: 'rule-v1',
      method: 'rule' as const,
      status: 'done' as const,
      confidence: 0.7,
      needsLlm: false,
      llmEnhanced: false,
      llmAttempts: 0,
      analyzedAt: '2026-12-15T10:00:00.000Z',
    });
    aspectRepo.replaceReviewExtraction({
      extraction: extraction('r1'),
      mentions: [
        {
          id: 'm1',
          reviewId: 'r1',
          listingId: 'l1',
          aspectId: 'shipping',
          sentiment: 'positive',
          sentimentScore: 0.8,
          confidence: 0.7,
          quote: 'Fast shipping',
          method: 'rule',
          extractorVersion: 'rule-v1',
          createdAt: '2026-12-15T10:00:00.000Z',
        },
      ],
    });
    aspectRepo.replaceReviewExtraction({
      extraction: extraction('r2'),
      mentions: [
        {
          id: 'm2',
          reviewId: 'r2',
          listingId: 'l2',
          aspectId: 'shipping',
          sentiment: 'negative',
          sentimentScore: -0.8,
          confidence: 0.7,
          quote: 'Slow shipping',
          method: 'rule',
          extractorVersion: 'rule-v1',
          createdAt: '2026-12-15T10:00:00.000Z',
        },
      ],
    });
    const summarizeListings = vi.fn((listingIds: readonly string[]) => ({
      status: 'done' as const,
      analyzedReviews: 1,
      totalReviews: 1,
      pendingLlmReviews: 0,
      method: 'rule' as const,
      llmStatus: 'not_needed' as const,
      updatedAt: '2026-12-15T10:00:00.000Z',
      warnings: [],
      listingIds,
    }));
    const scopedService = new ProductAnalysisService({
      products,
      links,
      listings,
      reviews,
      keywords: keywordPort(),
      observations,
      intelligence,
      reviewAspects: aspectRepo,
      reviewAnalysis: { summarizeListings: (ids) => summarizeListings(ids) },
    });

    const productSummary = await scopedService.getReviewSummary('p1');
    expect(productSummary.aspects).toEqual([
      expect.objectContaining({
        aspectId: 'shipping',
        reviewCount: 2,
        positiveScore: 50,
        negativeScore: 50,
        netScore: 0,
        quotes: [
          { reviewId: 'r1', text: 'Fast shipping', sentiment: 'positive' },
          { reviewId: 'r2', text: 'Slow shipping', sentiment: 'negative' },
        ],
      }),
    ]);
    expect(productSummary.analysis?.status).toBe('done');

    const listingSummary = await scopedService.getReviewSummary('p1', { listingId: 'l1' });
    expect(listingSummary.collectedReviewCount).toBe(1);
    expect(listingSummary.averageRating).toBe(5);
    expect(listingSummary.aspects).toEqual([
      expect.objectContaining({ aspectId: 'shipping', reviewCount: 1, positiveScore: 100 }),
    ]);
    expect(summarizeListings).toHaveBeenLastCalledWith(['l1']);

    await expect(scopedService.getReviewSummary('p1', { listingId: 'missing' })).rejects.toThrow(
      /LISTING_NOT_FOUND/,
    );
  });

  it('caps analyzed reviews at 500 and warns that the sample was truncated', async () => {
    const total = 501;
    const zeroPaddedId = (index: number): string => `r${String(index).padStart(4, '0')}`;
    // All rows share one createdAt, so the repository orders them by id ascending
    // and "the first 500" is deterministic: r0001 .. r0500.
    for (let index = 1; index <= total; index += 1) {
      const id = zeroPaddedId(index);
      addReview({ id, listingId: 'l1', rating: 5, evidenceId: `ev-${id}`, content: 'Soft linen' });
    }

    const summary = await service.getReviewSummary('p1');

    expect(summary.collectedReviewCount).toBe(total);
    expect(summary.warnings).toContain('product.reviewSampleTruncated');
    expect(summary.status).toBe('partial');
    expect(summary.evidenceIds).toHaveLength(500);
    expect(summary.evidenceIds).toContain('ev-r0001');
    expect(summary.evidenceIds).toContain('ev-r0500');
    expect(summary.evidenceIds).not.toContain('ev-r0501');

    const themesCall = intelligence.extractReviewThemes.mock.calls.at(0)?.[0];
    expect(themesCall).toHaveLength(500);
    expect(themesCall?.[0]?.id).toBe('r0001');
    expect(themesCall?.at(-1)?.id).toBe('r0500');
    expect(themesCall?.some((review) => review.id === 'r0501')).toBe(false);
  });

  it('treats ratings outside 1-5 as unrated but still counts the reviews', async () => {
    addReview({ id: 'r1', listingId: 'l1', rating: 5, evidenceId: 'ev-r1', content: 'Soft linen' });
    addReview({ id: 'r2', listingId: 'l1', rating: 0, evidenceId: 'ev-r2', content: 'Unrated' });
    addReview({
      id: 'r3',
      listingId: 'l1',
      rating: 6,
      evidenceId: 'ev-r3',
      content: 'Out of range',
    });

    const summary = await service.getReviewSummary('p1');

    expect(summary.collectedReviewCount).toBe(3);
    expect(summary.averageRating).toBe(5);
    expect(summary.ratingDistribution).toEqual([
      { rating: 5, count: 1, ratio: 1 },
      { rating: 4, count: 0, ratio: 0 },
      { rating: 3, count: 0, ratio: 0 },
      { rating: 2, count: 0, ratio: 0 },
      { rating: 1, count: 0, ratio: 0 },
    ]);

    // Unrated rows are still persisted reviews, so they keep feeding themes.
    const themesCall = intelligence.extractReviewThemes.mock.calls.at(0)?.[0];
    expect(themesCall?.map((review) => review.id)).toEqual(['r1', 'r2', 'r3']);
  });
});

describe('ProductAnalysisService scoring writes', () => {
  function scoredService() {
    const scoring = { replaceProductDimension: vi.fn() };
    const analysis = new ProductAnalysisService({
      products,
      links,
      listings,
      reviews,
      keywords: keywordPort(),
      observations,
      intelligence,
      scoring,
      now: () => SCORING_NOW,
    });
    return { analysis, scoring };
  }

  it('writes an evidenced growth assessment after demand analysis', async () => {
    const { analysis, scoring } = scoredService();
    intelligence.validateMarket.mockReturnValue(
      marketResult({
        growthRate: {
          value: 0.1,
          unit: 'ratio',
          sourceType: 'marketplace',
          methodology: 'fixture growth',
          confidence: 0.65,
          evidenceIds: ['ev-growth'],
        },
      }) as never,
    );

    await analysis.getDemandAnalysis({ productId: 'p1', market: MARKET, period: PERIOD });

    expect(scoring.replaceProductDimension).toHaveBeenCalledWith(
      'p1',
      'growth',
      expect.objectContaining({
        score: 60,
        confidence: 0.65,
        evidenceIds: ['ev-growth'],
        method: 'growth_rate_centered_50',
        assessedAt: SCORING_NOW,
      }),
    );
  });

  it('clears growth when demand growth has no evidence or is absent', async () => {
    const { analysis, scoring } = scoredService();
    intelligence.validateMarket.mockReturnValue(
      marketResult({
        growthRate: marketMetric(0.1, 'ratio', []),
      }) as never,
    );

    await analysis.getDemandAnalysis({ productId: 'p1', market: MARKET, period: PERIOD });
    expect(scoring.replaceProductDimension).toHaveBeenLastCalledWith('p1', 'growth', undefined);

    intelligence.validateMarket.mockReturnValue(marketResult() as never);
    await analysis.getDemandAnalysis({ productId: 'p1', market: MARKET, period: PERIOD });
    expect(scoring.replaceProductDimension).toHaveBeenLastCalledWith('p1', 'growth', undefined);
  });

  it('does not fail analysis when the scoring write throws', async () => {
    const { analysis, scoring } = scoredService();
    scoring.replaceProductDimension.mockImplementation(() => {
      throw new Error('scoring down');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    intelligence.validateMarket.mockReturnValue(
      marketResult({
        growthRate: {
          value: 0.1,
          unit: 'ratio',
          sourceType: 'marketplace',
          methodology: 'fixture growth',
          confidence: 0.65,
          evidenceIds: ['ev-growth'],
        },
      }) as never,
    );

    const result = await analysis.getDemandAnalysis({
      productId: 'p1',
      market: MARKET,
      period: PERIOD,
    });
    expect(result.status).toBe('partial');
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('writes an evidenced competition assessment from HHI and clears without evidence', async () => {
    const { analysis, scoring } = scoredService();
    intelligence.analyzeCompetition.mockReturnValue(
      competitionResult({ hhi: 0.2, evidenceIds: ['ev-l2'], confidence: 0.75 }) as never,
    );

    await analysis.getCompetitionAnalysis({ productId: 'p1', market: MARKET });

    expect(scoring.replaceProductDimension).toHaveBeenCalledWith(
      'p1',
      'competition',
      expect.objectContaining({
        score: 80,
        confidence: 0.75,
        evidenceIds: ['ev-l2'],
        method: 'competition_hhi_inverse',
        assessedAt: SCORING_NOW,
      }),
    );

    scoring.replaceProductDimension.mockClear();
    intelligence.analyzeCompetition.mockReturnValue(
      competitionResult({ hhi: 0.2, evidenceIds: [] }) as never,
    );
    await analysis.getCompetitionAnalysis({ productId: 'p1', market: MARKET });
    expect(scoring.replaceProductDimension).toHaveBeenCalledWith('p1', 'competition', undefined);
  });

  it('normalizes the engine 0-10000 HHI scale before scoring competition', async () => {
    const { analysis, scoring } = scoredService();
    intelligence.analyzeCompetition.mockReturnValue(
      competitionResult({ hhi: 5000, evidenceIds: ['ev-l2'] }) as never,
    );

    await analysis.getCompetitionAnalysis({ productId: 'p1', market: MARKET });
    expect(scoring.replaceProductDimension).toHaveBeenCalledWith(
      'p1',
      'competition',
      expect.objectContaining({ score: 50 }),
    );
  });
});
