import {
  createDatabase,
  ListingRepository,
  ProductLinkRepository,
  ProductRepository,
  ReviewRepository,
} from '@product-scout/database';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ProductAnalysisService } from './product-analysis-service.ts';

let handle: ReturnType<typeof createDatabase>;
let service: ProductAnalysisService;
let links: ProductLinkRepository;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  const products = new ProductRepository(handle.db);
  const listings = new ListingRepository(handle.db);
  products.create({
    id: 'p1',
    canonicalName: 'Linen tote',
    productType: 'unknown',
    attributes: {},
    status: 'confirmed',
    decision: 'undecided',
  });
  listings.upsert({
    id: 'l1',
    productId: 'p1',
    platformId: 'etsy',
    externalId: 'e1',
    url: 'https://e.test/1',
    title: 'Linen tote',
    price: 20,
    currency: 'USD',
    imageUrls: [],
    attributes: {},
    firstSeenAt: '2026-12-01T00:00:00.000Z',
    lastSeenAt: '2026-12-02T00:00:00.000Z',
  });
  links = new ProductLinkRepository(handle.db);
  links.upsertKeyword({ productId: 'p1', keywordId: 'k1', origin: 'manual', status: 'confirmed' });
  links.upsertCompetitor({
    productId: 'p1',
    listingId: 'l2',
    origin: 'manual',
    status: 'confirmed',
  });
  service = new ProductAnalysisService({
    products,
    links,
    listings,
    reviews: new ReviewRepository(handle.db),
    keywords: { listObservations: () => [], listTrends: () => [] } as never,
    intelligence: {
      validateMarket: vi.fn(),
      analyzeCompetition: vi.fn(),
      extractReviewThemes: vi.fn(() => []),
      analyzeCustomerSegmentsDetailed: vi.fn(() => ({ segments: [], warnings: [] })),
    } as never,
  });
});

afterEach(() => handle.close());

const MARKET = { id: 'US', countryCode: 'US', name: 'United States', currency: 'USD' } as const;
const PERIOD = {
  start: '2026-09-01T00:00:00.000Z',
  end: '2026-12-01T00:00:00.000Z',
};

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
