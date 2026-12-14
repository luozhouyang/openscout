import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDatabase } from '../client.ts';
import { ListingRepository } from './listing-repository.ts';
import { ProductRepository } from './product-repository.ts';

let handle: ReturnType<typeof createDatabase>;
let products: ProductRepository;
let listings: ListingRepository;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  products = new ProductRepository(handle.db);
  listings = new ListingRepository(handle.db);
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
