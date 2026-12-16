import { describe, expect, it } from 'vitest';

import {
  ObservationBuildError,
  buildListingObservation,
  buildSellerObservation,
  tryBuildListingObservation,
  tryBuildSellerObservation,
} from './observation-builder.ts';

describe('buildListingObservation', () => {
  it('keeps review count and sales estimate as separate fields', () => {
    const observation = buildListingObservation({
      listingId: 'listing-1',
      observedAt: '2026-12-07T00:00:00.000Z',
      price: { amount: 19.99, currency: 'usd' },
      reviewCount: 120,
      salesEstimate: 40,
      rating: 4.8,
      sourceId: 'etsy',
      evidenceId: 'evidence-1',
    });

    expect(observation.reviewCount).toBe(120);
    expect(observation.salesEstimate).toBe(40);
    expect(observation).not.toHaveProperty('salesEstimate', 120);
  });

  it('normalizes price and observedAt while preserving evidence', () => {
    const observation = buildListingObservation({
      listingId: 'listing-1',
      observedAt: '2026-12-07T01:02:03.789Z',
      price: 24.5,
      currency: 'usd',
      reviewCount: 12,
      rating: 4.5,
      salesEstimate: 8,
      revenueEstimate: 196,
      rank: 7,
      stockStatus: 'in_stock',
      sourceId: 'etsy',
      evidenceId: 'evidence-1',
    });

    expect(observation).toMatchObject({
      listingId: 'listing-1',
      observedAt: '2026-12-07T01:02:03.000Z',
      price: 24.5,
      currency: 'USD',
      reviewCount: 12,
      rating: 4.5,
      salesEstimate: 8,
      revenueEstimate: 196,
      rank: 7,
      stockStatus: 'in_stock',
      sourceId: 'etsy',
      evidenceId: 'evidence-1',
    });
  });

  it('derives the same id for the same listing and second', () => {
    const first = buildListingObservation({
      listingId: 'listing-1',
      observedAt: '2026-12-07T01:02:03.100Z',
      price: 10,
      sourceId: 'etsy',
    });
    const replay = buildListingObservation({
      listingId: 'listing-1',
      observedAt: '2026-12-07T01:02:03.900Z',
      price: 99,
      sourceId: 'etsy',
    });
    const later = buildListingObservation({
      listingId: 'listing-1',
      observedAt: '2026-12-07T01:02:04.000Z',
      price: 10,
      sourceId: 'etsy',
    });

    expect(replay.id).toBe(first.id);
    expect(later.id).not.toBe(first.id);
  });

  it('throws instead of collapsing a missing listing identity', () => {
    expect(() =>
      buildListingObservation({
        listingId: '   ',
        observedAt: '2026-12-07T00:00:00.000Z',
        sourceId: 'etsy',
      }),
    ).toThrow(ObservationBuildError);

    expect(() =>
      buildListingObservation({
        listingId: 'listing-1',
        observedAt: '2026-12-07T00:00:00.000Z',
        sourceId: '',
      }),
    ).toThrow(ObservationBuildError);

    expect(() =>
      buildListingObservation({
        listingId: 'listing-1',
        observedAt: 'not-a-date',
        sourceId: 'etsy',
      }),
    ).toThrow(ObservationBuildError);
  });

  it('reports skipped identity fields without producing an observation', () => {
    const result = tryBuildListingObservation({
      listingId: '',
      observedAt: '2026-12-07T00:00:00.000Z',
      sourceId: 'etsy',
    });

    expect(result.observation).toBeUndefined();
    expect(result.issues).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: 'listingId', fatal: true })]),
    );
  });

  it('drops invalid optional measurements and flags them', () => {
    const result = tryBuildListingObservation({
      listingId: 'listing-1',
      observedAt: '2026-12-07T00:00:00.000Z',
      price: -1,
      currency: 'US',
      reviewCount: 1.5,
      rating: 7,
      sourceId: 'etsy',
    });

    expect(result.observation).toBeDefined();
    expect(result.observation?.price).toBeUndefined();
    expect(result.observation?.currency).toBeUndefined();
    expect(result.observation?.reviewCount).toBeUndefined();
    expect(result.observation?.rating).toBeUndefined();
    expect(result.issues.map((issue) => issue.field)).toEqual(
      expect.arrayContaining(['price', 'currency', 'reviewCount', 'rating']),
    );
    expect(result.issues.every((issue) => issue.fatal === false)).toBe(true);
  });

  it('strict builders tolerate non-fatal issues but reject fatal ones', () => {
    const observation = buildListingObservation({
      listingId: 'listing-1',
      observedAt: '2026-12-07T00:00:00.000Z',
      price: -1,
      sourceId: 'etsy',
    });

    expect(observation.price).toBeUndefined();
    expect(observation.listingId).toBe('listing-1');

    expect(() =>
      buildListingObservation({
        listingId: ' ',
        observedAt: '2026-12-07T00:00:00.000Z',
        sourceId: 'etsy',
      }),
    ).toThrow(ObservationBuildError);
  });

  it('omits a blank evidenceId so unlinked observations stay excluded from trends', () => {
    const observation = buildListingObservation({
      listingId: 'listing-1',
      observedAt: '2026-12-07T00:00:00.000Z',
      rating: 4.2,
      rank: 3,
      sourceId: 'etsy',
      evidenceId: '   ',
    });

    expect(observation).not.toHaveProperty('evidenceId');
    expect(observation).toMatchObject({ rating: 4.2, rank: 3 });
  });

  it('rejects date-only timestamps instead of accepting loose dates', () => {
    const result = tryBuildListingObservation({
      listingId: 'listing-1',
      observedAt: '2026-12-07',
      sourceId: 'etsy',
    });

    expect(result.observation).toBeUndefined();
    expect(result.issues).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: 'observedAt', fatal: true })]),
    );
  });
});

describe('buildSellerObservation', () => {
  it('appends seller stats with a stable per-second id', () => {
    const observation = buildSellerObservation({
      sellerId: 'seller-1',
      observedAt: '2026-12-07T01:02:03.500Z',
      listingCount: 12,
      totalReviewCount: 480,
      averageRating: 4.6,
      sourceId: 'etsy',
      evidenceId: 'evidence-1',
    });
    const replay = buildSellerObservation({
      sellerId: 'seller-1',
      observedAt: '2026-12-07T01:02:03.000Z',
      listingCount: 12,
      totalReviewCount: 480,
      averageRating: 4.6,
      sourceId: 'etsy',
    });

    expect(observation).toMatchObject({
      sellerId: 'seller-1',
      observedAt: '2026-12-07T01:02:03.000Z',
      listingCount: 12,
      totalReviewCount: 480,
      averageRating: 4.6,
      sourceId: 'etsy',
      evidenceId: 'evidence-1',
    });
    expect(replay.id).toBe(observation.id);
  });

  it('refuses blank seller identity and invalid stats', () => {
    expect(() =>
      buildSellerObservation({
        sellerId: ' ',
        observedAt: '2026-12-07T00:00:00.000Z',
        listingCount: 0,
        totalReviewCount: 0,
        averageRating: 0,
        sourceId: 'etsy',
      }),
    ).toThrow(ObservationBuildError);

    const result = tryBuildSellerObservation({
      sellerId: 'seller-1',
      observedAt: '2026-12-07T00:00:00.000Z',
      listingCount: -1,
      totalReviewCount: 2.5,
      averageRating: 9,
      sourceId: 'etsy',
    });

    expect(result.observation).toBeUndefined();
    expect(result.issues.map((issue) => issue.field)).toEqual(
      expect.arrayContaining(['listingCount', 'totalReviewCount', 'averageRating']),
    );
  });
});
