import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDatabase } from '../client.ts';
import { ListingRepository } from './listing-repository.ts';
import { SellerRepository } from './seller-repository.ts';

let handle: ReturnType<typeof createDatabase>;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
});

afterEach(() => {
  handle.close();
});

describe('SellerRepository', () => {
  it('deduplicates sellers by platform and external id while keeping the surrogate id', () => {
    const sellers = new SellerRepository(handle.db);

    const first = sellers.upsert({
      id: 'seller-1',
      platform: 'etsy',
      externalId: 'etsy-shop-1001',
      name: 'Botanical Studio',
      country: 'US',
      shopUrl: 'https://www.etsy.com/shop/BotanicalStudio',
      metadata: { source: 'fixture' },
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    });
    const second = sellers.upsert({
      id: 'seller-2',
      platform: 'etsy',
      externalId: 'etsy-shop-1001',
      name: 'Botanical Studio Renamed',
      updatedAt: '2026-12-07T00:00:00.000Z',
    });

    expect(second.id).toBe(first.id);
    expect(sellers.findByPlatformExternalId('etsy', 'etsy-shop-1001')).toMatchObject({
      id: 'seller-1',
      name: 'Botanical Studio Renamed',
      country: 'US',
      metadata: { source: 'fixture' },
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-07T00:00:00.000Z',
    });
    expect(sellers.list()).toHaveLength(1);
  });

  it('refuses to collapse sellers without a platform-scoped identity', () => {
    const sellers = new SellerRepository(handle.db);

    expect(() => sellers.upsert({ platform: '', externalId: 'shop-1', name: 'Nameless' })).toThrow(
      /platform/,
    );
    expect(() => sellers.upsert({ platform: 'etsy', externalId: '   ', name: 'Nameless' })).toThrow(
      /externalId/,
    );
    expect(sellers.list()).toHaveLength(0);
  });

  it('does not clobber good fields with blanks and normalizes the platform', () => {
    const sellers = new SellerRepository(handle.db);

    const first = sellers.upsert({
      platform: 'Etsy',
      externalId: 'shop-1',
      name: 'Studio',
      country: 'US',
      shopUrl: 'https://www.etsy.com/shop/Studio',
      metadata: { source: 'catalog' },
    });
    const second = sellers.upsert({
      platform: ' etsy ',
      externalId: 'shop-1',
      name: '   ',
      country: '',
      shopUrl: '  ',
      metadata: {},
    });

    expect(first.platform).toBe('etsy');
    expect(second).toMatchObject({
      id: first.id,
      platform: 'etsy',
      name: 'Studio',
      country: 'US',
      shopUrl: 'https://www.etsy.com/shop/Studio',
      metadata: { source: 'catalog' },
    });
  });

  it('merges metadata across successive observations instead of replacing it', () => {
    const sellers = new SellerRepository(handle.db);

    const first = sellers.upsert({
      platform: 'etsy',
      externalId: 'shop-meta',
      metadata: { source: 'catalog', listingCount: 10, tags: ['paper'] },
    });
    const second = sellers.upsert({
      platform: 'etsy',
      externalId: 'shop-meta',
      metadata: { listingCount: 12, rating: 4.9 },
    });
    const third = sellers.upsert({
      platform: 'etsy',
      externalId: 'shop-meta',
      metadata: {},
    });
    const expected = { source: 'catalog', listingCount: 12, tags: ['paper'], rating: 4.9 };

    expect(second.id).toBe(first.id);
    expect(second.metadata).toEqual(expected);
    // An empty observation must not erase the merged snapshot either.
    expect(third.metadata).toEqual(expected);
  });

  it('persists rich profile fields, stamps freshness and merges partial refreshes', () => {
    const sellers = new SellerRepository(handle.db);

    const first = sellers.upsert({
      platform: 'etsy',
      externalId: 'BZceramics',
      name: 'BZceramics',
      logoUrl: 'https://i.etsystatic.com/logo.jpg',
      bannerUrl: 'https://i.etsystatic.com/banner.jpg',
      description: 'Handmade ceramics',
      location: 'Gold Coast, Australia',
      country: 'Australia',
      currency: 'aud',
      salesCount: 6700,
      reviewCount: 1649,
      rating: 4.9,
      followerCount: 4259,
      listingCount: 9,
      joinedYear: 2018,
      updatedAt: '2026-12-13T10:00:00.000Z',
    });

    expect(first).toMatchObject({
      logoUrl: 'https://i.etsystatic.com/logo.jpg',
      bannerUrl: 'https://i.etsystatic.com/banner.jpg',
      description: 'Handmade ceramics',
      location: 'Gold Coast, Australia',
      country: 'Australia',
      currency: 'AUD',
      salesCount: 6700,
      reviewCount: 1649,
      rating: 4.9,
      followerCount: 4259,
      joinedYear: 2018,
      profileUpdatedAt: '2026-12-13T10:00:00.000Z',
    });

    const refreshed = sellers.upsert({
      platform: 'etsy',
      externalId: 'BZceramics',
      salesCount: 7000,
      updatedAt: '2026-12-20T10:00:00.000Z',
    });

    expect(refreshed).toMatchObject({
      logoUrl: 'https://i.etsystatic.com/logo.jpg',
      description: 'Handmade ceramics',
      salesCount: 7000,
      reviewCount: 1649,
      profileUpdatedAt: '2026-12-20T10:00:00.000Z',
    });
    expect(sellers.findById(first.id)).toMatchObject({ salesCount: 7000 });
    expect(sellers.findByIds([first.id, first.id, 'missing'])).toHaveLength(1);
    expect(sellers.findByIds([])).toEqual([]);
  });

  it('computes repository-wide seller stats from listings and reviews', () => {
    const sellers = new SellerRepository(handle.db);
    const listings = new ListingRepository(handle.db);
    const seller = sellers.upsert({ platform: 'etsy', externalId: 'shop-1', name: 'Studio' });

    for (const [index, rating] of [5, 4].entries()) {
      const listingId = `listing-${index + 1}`;
      listings.upsert({
        id: listingId,
        platformId: 'etsy',
        externalId: `ext-${index + 1}`,
        url: `https://www.etsy.com/listing/${index + 1}`,
        title: `Listing ${index + 1}`,
        sellerId: seller.id,
        imageUrls: [],
        attributes: {},
        firstSeenAt: '2026-12-01T00:00:00.000Z',
        lastSeenAt: '2026-12-07T00:00:00.000Z',
      });
      handle.sqlite
        .prepare(
          `INSERT INTO reviews (id, listing_id, external_id, rating, content, created_at, collected_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          `review-${index + 1}`,
          listingId,
          `review-ext-${index + 1}`,
          rating,
          'Nice',
          '2026-12-07T00:00:00.000Z',
          '2026-12-07T00:00:00.000Z',
        );
    }

    expect(sellers.statsForSeller(seller.id)).toEqual({
      listingCount: 2,
      totalReviewCount: 2,
      averageRating: 4.5,
    });
    expect(sellers.statsForSeller('missing')).toEqual({
      listingCount: 0,
      totalReviewCount: 0,
    });
  });

  it('appends seller observation history and is idempotent per second', () => {
    const sellers = new SellerRepository(handle.db);
    sellers.upsert({ id: 'seller-1', platform: 'etsy', externalId: 'shop-1', name: 'Studio' });

    const first = sellers.observe({
      id: 'seller-obs-1',
      sellerId: 'seller-1',
      observedAt: '2026-12-06T00:00:00.100Z',
      listingCount: 10,
      totalReviewCount: 200,
      averageRating: 4.5,
      sourceId: 'etsy',
    });
    const replay = sellers.observe({
      id: 'seller-obs-replay',
      sellerId: 'seller-1',
      observedAt: '2026-12-06T00:00:00.900Z',
      listingCount: 99,
      totalReviewCount: 999,
      averageRating: 1,
      sourceId: 'etsy',
    });
    const later = sellers.observe({
      id: 'seller-obs-2',
      sellerId: 'seller-1',
      observedAt: '2026-12-07T00:00:00.000Z',
      listingCount: 12,
      totalReviewCount: 240,
      averageRating: 4.6,
      sourceId: 'etsy',
    });

    expect(replay.id).toBe(first.id);
    expect(sellers.listObservations('seller-1')).toEqual([
      expect.objectContaining({ observedAt: '2026-12-06T00:00:00.000Z', listingCount: 10 }),
      expect.objectContaining({ observedAt: '2026-12-07T00:00:00.000Z', listingCount: 12 }),
    ]);
    expect(later.id).not.toBe(first.id);
  });
});
