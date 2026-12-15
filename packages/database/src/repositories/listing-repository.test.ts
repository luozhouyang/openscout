import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDatabase } from '../client.ts';
import { ListingRepository } from './listing-repository.ts';
import { SellerRepository } from './seller-repository.ts';

let handle: ReturnType<typeof createDatabase>;
let repository: ListingRepository;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  repository = new ListingRepository(handle.db);
});

afterEach(() => {
  handle.close();
});

function seed(input: {
  id: string;
  productId?: string;
  platformId?: string;
  externalId?: string;
  title: string;
  sellerId?: string;
  lastSeenAt: string;
}): void {
  repository.upsert({
    id: input.id,
    productId: input.productId,
    platformId: input.platformId ?? 'etsy',
    externalId: input.externalId ?? `ext-${input.id}`,
    url: `https://www.etsy.com/listing/${input.externalId ?? input.id}`,
    title: input.title,
    price: 12.5,
    currency: 'USD',
    ...(input.sellerId === undefined ? {} : { sellerId: input.sellerId }),
    imageUrls: [],
    attributes: {},
    firstSeenAt: '2026-12-01T00:00:00.000Z',
    lastSeenAt: input.lastSeenAt,
  });
}

describe('ListingRepository.listByProduct', () => {
  it('returns a product cohort newest seen first, then id ascending', () => {
    seed({
      id: 'l-b',
      productId: 'product-1',
      title: 'Linen tote b',
      lastSeenAt: '2026-12-03T00:00:00.000Z',
    });
    seed({
      id: 'l-a',
      productId: 'product-1',
      title: 'Linen tote a',
      lastSeenAt: '2026-12-03T00:00:00.000Z',
    });
    seed({
      id: 'l-old',
      productId: 'product-1',
      title: 'Linen tote old',
      lastSeenAt: '2026-12-01T00:00:00.000Z',
    });
    seed({
      id: 'l-other',
      productId: 'product-2',
      title: 'Other product',
      lastSeenAt: '2026-12-04T00:00:00.000Z',
    });
    seed({ id: 'l-none', title: 'Unmatched listing', lastSeenAt: '2026-12-05T00:00:00.000Z' });

    expect(repository.listByProduct('product-1').map((listing) => listing.id)).toEqual([
      'l-a',
      'l-b',
      'l-old',
    ]);
    expect(repository.listByProduct('product-1', 2).map((listing) => listing.id)).toEqual([
      'l-a',
      'l-b',
    ]);
    expect(repository.listByProduct('missing')).toEqual([]);
  });
});

describe('ListingRepository.listPage', () => {
  it('returns newest listings first with a filtered total', () => {
    seed({ id: 'l1', title: 'Linen tote', lastSeenAt: '2026-12-03T00:00:00.000Z' });
    seed({ id: 'l2', title: 'Cotton scarf', lastSeenAt: '2026-12-05T00:00:00.000Z' });
    seed({
      id: 't1',
      platformId: 'temu',
      title: 'Temu mug',
      lastSeenAt: '2026-12-04T00:00:00.000Z',
    });

    const page = repository.listPage({ limit: 2, offset: 0 });

    expect(page.total).toBe(3);
    expect(page.items.map((listing) => listing.id)).toEqual(['l2', 't1']);

    const second = repository.listPage({ limit: 2, offset: 2 });
    expect(second.total).toBe(3);
    expect(second.items.map((listing) => listing.id)).toEqual(['l1']);
  });

  it('filters by platform without affecting the total of other platforms', () => {
    seed({ id: 'l1', title: 'Linen tote', lastSeenAt: '2026-12-03T00:00:00.000Z' });
    seed({
      id: 't1',
      platformId: 'temu',
      title: 'Temu mug',
      lastSeenAt: '2026-12-04T00:00:00.000Z',
    });

    expect(repository.listPage({ platformId: 'temu', limit: 10, offset: 0 })).toMatchObject({
      total: 1,
      items: [{ id: 't1' }],
    });
    expect(repository.listPage({ platformId: 'etsy', limit: 10, offset: 0 })).toMatchObject({
      total: 1,
      items: [{ id: 'l1' }],
    });
  });

  it('matches a title substring and treats LIKE wildcards literally', () => {
    seed({ id: 'l1', title: '100% Cotton Tote', lastSeenAt: '2026-12-03T00:00:00.000Z' });
    seed({ id: 'l2', title: '100 Linen Pants', lastSeenAt: '2026-12-02T00:00:00.000Z' });
    seed({ id: 'l3', title: 'Cotton Everyday Bag', lastSeenAt: '2026-12-01T00:00:00.000Z' });

    expect(repository.listPage({ query: 'Cotton', limit: 10, offset: 0 })).toMatchObject({
      total: 2,
      items: [{ id: 'l1' }, { id: 'l3' }],
    });
    expect(repository.listPage({ query: '100%', limit: 10, offset: 0 })).toMatchObject({
      total: 1,
      items: [{ id: 'l1' }],
    });
    expect(repository.listPage({ query: '%', limit: 10, offset: 0 })).toMatchObject({
      total: 1,
      items: [{ id: 'l1' }],
    });
  });

  it('returns an empty page when nothing matches', () => {
    seed({ id: 'l1', title: 'Linen tote', lastSeenAt: '2026-12-03T00:00:00.000Z' });

    expect(repository.listPage({ query: 'ceramic', limit: 10, offset: 0 })).toEqual({
      items: [],
      total: 0,
    });
  });
});

describe('ListingRepository.listSellerSummariesByProductIds', () => {
  it('returns distinct seller summaries per product and ignores missing sellers', () => {
    const sellers = new SellerRepository(handle.db);
    sellers.upsert({ id: 's1', platform: 'etsy', externalId: 'shop-1', name: 'Linen Lab' });
    sellers.upsert({ id: 's2', platform: 'temu', externalId: 'shop-2', name: 'Temu Home' });
    seed({
      id: 'l1',
      productId: 'p1',
      title: 'Linen tote',
      sellerId: 's1',
      lastSeenAt: '2026-12-01T00:00:00.000Z',
    });
    seed({
      id: 'l2',
      productId: 'p1',
      title: 'Linen bag',
      sellerId: 's1',
      lastSeenAt: '2026-12-01T00:00:00.000Z',
    });
    seed({
      id: 'l3',
      productId: 'p1',
      title: 'Temu tote',
      sellerId: 's2',
      lastSeenAt: '2026-12-01T00:00:00.000Z',
    });
    seed({
      id: 'l4',
      productId: 'p2',
      title: 'Other',
      sellerId: 's2',
      lastSeenAt: '2026-12-01T00:00:00.000Z',
    });
    seed({ id: 'l5', productId: 'p1', title: 'No seller', lastSeenAt: '2026-12-01T00:00:00.000Z' });
    seed({
      id: 'l6',
      productId: 'p1',
      title: 'Dangling seller',
      sellerId: 'missing',
      lastSeenAt: '2026-12-01T00:00:00.000Z',
    });

    expect(repository.listSellerSummariesByProductIds(['p1'])).toEqual([
      { productId: 'p1', seller: { id: 's1', platform: 'etsy', name: 'Linen Lab' } },
      { productId: 'p1', seller: { id: 's2', platform: 'temu', name: 'Temu Home' } },
    ]);
    expect(repository.listSellerSummariesByProductIds([])).toEqual([]);
  });
});

describe('ListingRepository.upsert marketId', () => {
  it('keeps a tagged market when an untagged re-upsert arrives and lets a tag update it', () => {
    const base = {
      platformId: 'etsy',
      externalId: 'ext-market',
      url: 'https://www.etsy.com/listing/ext-market',
      title: 'Market tagged listing',
      imageUrls: [],
      attributes: {},
      firstSeenAt: '2026-12-01T00:00:00.000Z',
      lastSeenAt: '2026-12-01T00:00:00.000Z',
    };
    const tagged = repository.upsert({ id: 'l-market', ...base, marketId: 'SG' });
    expect(tagged).toMatchObject({ id: 'l-market', marketId: 'SG' });

    const untagged = repository.upsert({ id: 'l-replacement', ...base });
    expect(untagged).toMatchObject({ id: 'l-market', marketId: 'SG' });

    const retagged = repository.upsert({ id: 'l-replacement', ...base, marketId: 'US' });
    expect(retagged).toMatchObject({ id: 'l-market', marketId: 'US' });
    expect(repository.findByPlatformExternalId('etsy', 'ext-market')?.marketId).toBe('US');
  });
});
