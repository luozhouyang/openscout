import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDatabase } from '../client.ts';
import { KeywordRepository } from './keyword-repository.ts';
import { ListingRepository } from './listing-repository.ts';
import { ObservationRepository } from './observation-repository.ts';
import { ProductLinkRepository } from './product-link-repository.ts';
import { ProductRepository } from './product-repository.ts';

let handle: ReturnType<typeof createDatabase>;
let products: ProductRepository;
let listings: ListingRepository;
let observations: ObservationRepository;
let keywords: KeywordRepository;
let links: ProductLinkRepository;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  products = new ProductRepository(handle.db);
  listings = new ListingRepository(handle.db);
  observations = new ObservationRepository(handle.db);
  keywords = new KeywordRepository(handle.db);
  links = new ProductLinkRepository(handle.db);
});

afterEach(() => {
  handle.close();
});

function seedListing(input: {
  id: string;
  productId: string;
  platformId?: string;
  price?: number;
  currency?: string;
  imageUrls?: string[];
}) {
  listings.upsert({
    id: input.id,
    productId: input.productId,
    platformId: input.platformId ?? 'etsy',
    externalId: `ext-${input.id}`,
    url: `https://www.etsy.com/listing/${input.id}`,
    title: `Listing ${input.id}`,
    price: input.price ?? 20,
    currency: input.currency ?? 'USD',
    imageUrls: input.imageUrls ?? [],
    attributes: {},
    firstSeenAt: '2026-12-01T00:00:00.000Z',
    lastSeenAt: '2026-12-09T00:00:00.000Z',
  });
}

describe('ProductRepository', () => {
  it('creates and finds a product', () => {
    const created = products.create({
      id: 'product-1',
      canonicalName: 'Linen tote',
      productType: 'unknown',
      attributes: {},
      status: 'provisional',
      decision: 'undecided',
    });
    expect(created.status).toBe('provisional');
    expect(products.findById('product-1')?.canonicalName).toBe('Linen tote');
  });

  it('lists products with platform, price and listing aggregates', () => {
    products.create({
      id: 'product-1',
      canonicalName: 'Linen tote',
      productType: 'unknown',
      attributes: {},
      status: 'provisional',
      decision: 'undecided',
    });
    seedListing({ id: 'l-1', productId: 'product-1', platformId: 'etsy', price: 20 });
    seedListing({
      id: 'l-2',
      productId: 'product-1',
      platformId: 'temu',
      price: 30,
      imageUrls: [
        'https://img.example.com/tote-front.jpg',
        'https://img.example.com/tote-side.jpg',
      ],
    });

    const page = products.list({ limit: 10, offset: 0 });

    expect(page.total).toBe(1);
    expect(page.items[0]).toMatchObject({
      id: 'product-1',
      listingCount: 2,
      platforms: ['etsy', 'temu'],
      priceRanges: [{ currency: 'USD', min: 20, max: 30, count: 2 }],
      thumbnailUrl: 'https://img.example.com/tote-front.jpg',
    });
  });

  it('aggregates declared ratings and linked keywords', () => {
    products.create({
      id: 'product-1',
      canonicalName: 'Linen tote',
      productType: 'unknown',
      attributes: {},
      status: 'provisional',
      decision: 'undecided',
    });
    seedListing({ id: 'l-1', productId: 'product-1', platformId: 'etsy' });
    seedListing({ id: 'l-2', productId: 'product-1', platformId: 'temu' });
    observations.insert({
      id: 'o-1',
      listingId: 'l-1',
      observedAt: '2026-12-09T00:00:00.000Z',
      rating: 4,
      reviewCount: 10,
      sourceId: 'etsy',
    });
    observations.insert({
      id: 'o-2',
      listingId: 'l-2',
      observedAt: '2026-12-09T00:00:00.000Z',
      rating: 5,
      reviewCount: 30,
      sourceId: 'temu',
    });
    const keyword = keywords.ensureKeyword('linen tote', 'US');
    links.upsertKeyword({
      productId: 'product-1',
      keywordId: keyword.id,
      origin: 'derived',
      status: 'confirmed',
      confidence: 1,
    });

    const row = products.list({ limit: 10, offset: 0 }).items[0];

    expect(row?.averageRating).toBeCloseTo(4.75);
    expect(row?.ratingCoverage).toBe(1);
    expect(row?.keywords).toEqual([
      { keywordId: keyword.id, term: 'linen tote', status: 'confirmed' },
    ]);
  });

  it('filters by keyword and exposes keyword facets without archived products', () => {
    products.create({
      id: 'product-1',
      canonicalName: 'Linen tote',
      productType: 'unknown',
      attributes: {},
      status: 'provisional',
      decision: 'undecided',
    });
    products.create({
      id: 'product-2',
      canonicalName: 'Ceramic mug',
      productType: 'unknown',
      attributes: {},
      status: 'confirmed',
      decision: 'undecided',
    });
    products.create({
      id: 'product-3',
      canonicalName: 'Archived item',
      productType: 'unknown',
      attributes: {},
      status: 'archived',
      decision: 'undecided',
    });
    const tote = keywords.ensureKeyword('linen tote', 'US');
    const gift = keywords.ensureKeyword('gift', 'US');
    links.upsertKeyword({
      productId: 'product-1',
      keywordId: tote.id,
      origin: 'derived',
      status: 'confirmed',
    });
    links.upsertKeyword({
      productId: 'product-1',
      keywordId: gift.id,
      origin: 'derived',
      status: 'proposed',
    });
    links.upsertKeyword({
      productId: 'product-2',
      keywordId: gift.id,
      origin: 'manual',
      status: 'confirmed',
    });
    links.upsertKeyword({
      productId: 'product-3',
      keywordId: gift.id,
      origin: 'manual',
      status: 'confirmed',
    });

    expect(products.list({ keywordId: tote.id, limit: 10, offset: 0 }).items).toHaveLength(1);
    expect(products.list({ keywordId: gift.id, limit: 10, offset: 0 }).items).toHaveLength(2);
    expect(products.listKeywordFacets()).toEqual([
      { keywordId: gift.id, term: 'gift', productCount: 2 },
      { keywordId: tote.id, term: 'linen tote', productCount: 1 },
    ]);
  });

  it('excludes ignored keyword links from rows, keyword filters and facets', () => {
    products.create({
      id: 'product-1',
      canonicalName: 'Linen tote',
      productType: 'unknown',
      attributes: {},
      status: 'provisional',
      decision: 'undecided',
    });
    products.create({
      id: 'product-2',
      canonicalName: 'Ceramic mug',
      productType: 'unknown',
      attributes: {},
      status: 'provisional',
      decision: 'undecided',
    });
    const tote = keywords.ensureKeyword('linen tote', 'US');
    const gift = keywords.ensureKeyword('gift', 'US');
    links.upsertKeyword({
      productId: 'product-1',
      keywordId: tote.id,
      origin: 'manual',
      status: 'confirmed',
    });
    links.upsertKeyword({
      productId: 'product-2',
      keywordId: tote.id,
      origin: 'derived',
      status: 'confirmed',
    });
    links.upsertKeyword({
      productId: 'product-1',
      keywordId: gift.id,
      origin: 'manual',
      status: 'confirmed',
    });
    links.upsertKeyword({
      productId: 'product-2',
      keywordId: gift.id,
      origin: 'manual',
      status: 'confirmed',
    });
    links.ignoreKeyword('product-2', tote.id);

    expect(
      products.list({ keywordId: tote.id, limit: 10, offset: 0 }).items.map((row) => row.id),
    ).toEqual(['product-1']);
    expect(
      products.list({ limit: 10, offset: 0 }).items.find((row) => row.id === 'product-2')?.keywords,
    ).toEqual([{ keywordId: gift.id, term: 'gift', status: 'confirmed' }]);
    expect(products.listKeywordFacets()).toEqual([
      { keywordId: gift.id, term: 'gift', productCount: 2 },
      { keywordId: tote.id, term: 'linen tote', productCount: 1 },
    ]);
  });

  it('filters by status, decision, platform and title', () => {
    products.create({
      id: 'product-1',
      canonicalName: 'Linen tote',
      productType: 'unknown',
      attributes: {},
      status: 'provisional',
      decision: 'watch',
    });
    products.create({
      id: 'product-2',
      canonicalName: 'Ceramic mug',
      productType: 'unknown',
      attributes: {},
      status: 'confirmed',
      decision: 'undecided',
    });
    seedListing({ id: 'l-1', productId: 'product-1', platformId: 'etsy' });

    expect(products.list({ status: 'provisional', limit: 10, offset: 0 }).items).toHaveLength(1);
    expect(products.list({ decision: 'watch', limit: 10, offset: 0 }).items[0]?.id).toBe(
      'product-1',
    );
    expect(products.list({ platformId: 'etsy', limit: 10, offset: 0 }).items[0]?.id).toBe(
      'product-1',
    );
    expect(products.list({ query: 'ceramic', limit: 10, offset: 0 }).items[0]?.id).toBe(
      'product-2',
    );
  });
});
