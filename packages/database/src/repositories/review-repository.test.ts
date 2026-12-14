import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDatabase } from '../client.ts';
import { ListingRepository } from './listing-repository.ts';
import { ReviewRepository } from './review-repository.ts';

let handle: ReturnType<typeof createDatabase>;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
});

afterEach(() => {
  handle.close();
});

interface ReviewSeed {
  id: string;
  listingId: string;
  rating: number;
  content: string;
  createdAt: string;
  collectedAt?: string;
  language?: string;
  country?: string;
  evidenceId?: string;
}

function insertReview(seed: ReviewSeed): void {
  handle.sqlite
    .prepare(
      `INSERT INTO reviews
         (id, listing_id, external_id, rating, content, language, country, created_at, collected_at, evidence_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      seed.id,
      seed.listingId,
      `ext-${seed.id}`,
      seed.rating,
      seed.content,
      seed.language ?? null,
      seed.country ?? null,
      seed.createdAt,
      seed.collectedAt ?? '2026-12-07T00:00:00.000Z',
      seed.evidenceId ?? null,
    );
}

describe('ReviewRepository', () => {
  it('maps persisted reviews to narrow records, omitting absent columns', () => {
    const repository = new ReviewRepository(handle.db);
    insertReview({
      id: 'review-1',
      listingId: 'listing-1',
      rating: 4.5,
      content: 'Soft and warm',
      language: 'en',
      country: 'US',
      createdAt: '2026-12-06T00:00:00.000Z',
      collectedAt: '2026-12-07T00:00:00.000Z',
      evidenceId: 'evidence-1',
    });
    insertReview({
      id: 'review-2',
      listingId: 'listing-1',
      rating: 2,
      content: 'Rough fabric',
      createdAt: '2026-12-05T00:00:00.000Z',
    });

    expect(repository.listByListing('listing-1')).toEqual([
      {
        id: 'review-1',
        listingId: 'listing-1',
        rating: 4.5,
        content: 'Soft and warm',
        language: 'en',
        country: 'US',
        createdAt: '2026-12-06T00:00:00.000Z',
        collectedAt: '2026-12-07T00:00:00.000Z',
        evidenceId: 'evidence-1',
      },
      {
        id: 'review-2',
        listingId: 'listing-1',
        rating: 2,
        content: 'Rough fabric',
        createdAt: '2026-12-05T00:00:00.000Z',
        collectedAt: '2026-12-07T00:00:00.000Z',
      },
    ]);
  });

  it('orders newest first and breaks createdAt ties by id ascending', () => {
    const repository = new ReviewRepository(handle.db);
    insertReview({
      id: 'review-b',
      listingId: 'listing-1',
      rating: 5,
      content: 'Tie',
      createdAt: '2026-12-06T00:00:00.000Z',
    });
    insertReview({
      id: 'review-a',
      listingId: 'listing-2',
      rating: 3,
      content: 'Tie',
      createdAt: '2026-12-06T00:00:00.000Z',
    });
    insertReview({
      id: 'review-c',
      listingId: 'listing-2',
      rating: 1,
      content: 'Newest',
      createdAt: '2026-12-07T00:00:00.000Z',
    });

    expect(repository.listAll().map((review) => review.id)).toEqual([
      'review-c',
      'review-a',
      'review-b',
    ]);
  });

  it('scopes by listing, honours the limit and counts every row', () => {
    const repository = new ReviewRepository(handle.db);
    insertReview({
      id: 'review-1',
      listingId: 'listing-1',
      rating: 5,
      content: 'One',
      createdAt: '2026-12-05T00:00:00.000Z',
    });
    insertReview({
      id: 'review-2',
      listingId: 'listing-1',
      rating: 4,
      content: 'Two',
      createdAt: '2026-12-06T00:00:00.000Z',
    });
    insertReview({
      id: 'review-3',
      listingId: 'listing-2',
      rating: 3,
      content: 'Three',
      createdAt: '2026-12-07T00:00:00.000Z',
    });

    expect(repository.listByListing('listing-1').map((review) => review.id)).toEqual([
      'review-2',
      'review-1',
    ]);
    expect(repository.listAll(2).map((review) => review.id)).toEqual(['review-3', 'review-2']);
    expect(repository.listByListing('listing-1', 1).map((review) => review.id)).toEqual([
      'review-2',
    ]);
    expect(repository.count()).toBe(3);
    expect(repository.listByListing('missing')).toEqual([]);
  });

  it('reports zero on an empty database', () => {
    const repository = new ReviewRepository(handle.db);
    expect(repository.listAll()).toEqual([]);
    expect(repository.count()).toBe(0);
  });
});

describe('ReviewRepository product pages', () => {
  function seedListing(id: string, productId: string): void {
    new ListingRepository(handle.db).upsert({
      id,
      productId,
      platformId: 'etsy',
      externalId: `ext-${id}`,
      url: `https://www.etsy.com/listing/${id}`,
      title: `Listing ${id}`,
      imageUrls: [],
      attributes: {},
      firstSeenAt: '2026-12-01T00:00:00.000Z',
      lastSeenAt: '2026-12-09T00:00:00.000Z',
    });
  }

  it('pages a product review list newest first and joins its listing', () => {
    seedListing('l-1', 'p-1');
    seedListing('l-2', 'p-2');
    insertReview({
      id: 'r-1',
      listingId: 'l-1',
      rating: 4,
      content: 'Older review',
      createdAt: '2026-12-01T00:00:00.000Z',
    });
    insertReview({
      id: 'r-2',
      listingId: 'l-1',
      rating: 5,
      content: 'Newest review',
      createdAt: '2026-12-03T00:00:00.000Z',
    });
    insertReview({
      id: 'r-3',
      listingId: 'l-1',
      rating: 3,
      content: 'Middle review',
      createdAt: '2026-12-02T00:00:00.000Z',
    });
    insertReview({
      id: 'r-4',
      listingId: 'l-2',
      rating: 5,
      content: 'Other product',
      createdAt: '2026-12-04T00:00:00.000Z',
    });
    const repository = new ReviewRepository(handle.db);

    const page = repository.listByProduct('p-1', { limit: 2, offset: 0 });

    expect(page.total).toBe(3);
    expect(page.items.map((review) => review.id)).toEqual(['r-2', 'r-3']);
    expect(page.items[0]).toMatchObject({
      listingId: 'l-1',
      platform: 'etsy',
      listingTitle: 'Listing l-1',
      listingUrl: 'https://www.etsy.com/listing/l-1',
      rating: 5,
      content: 'Newest review',
    });
    expect(repository.listByProduct('p-1', { limit: 2, offset: 2 }).items.map((r) => r.id)).toEqual(
      ['r-1'],
    );
  });
});
