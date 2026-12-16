import type { Evidence, ListingObservation } from '@product-scout/contracts';
import type { ListingRecord } from '@product-scout/database';
import { AppError } from '@product-scout/shared';
import { describe, expect, it } from 'vitest';

import { ListingTrendService } from './listing-trend-service.ts';

const NOW = '2026-12-15T00:00:00.000Z';

function makeListing(overrides: Partial<ListingRecord> = {}): ListingRecord {
  return {
    id: 'l1',
    platformId: 'etsy',
    externalId: 'ext-1',
    url: 'https://www.etsy.com/listing/ext-1',
    title: 'Mug',
    imageUrls: [],
    attributes: {},
    firstSeenAt: '2026-12-01T00:00:00.000Z',
    lastSeenAt: '2026-12-02T00:00:00.000Z',
    ...overrides,
  };
}

function makeObservation(
  values: Partial<ListingObservation> & Pick<ListingObservation, 'id' | 'observedAt'>,
): ListingObservation {
  return {
    listingId: 'l1',
    sourceId: 'amazon-browser',
    ...values,
  };
}

function makeEvidence(id: string, metadata: Evidence['metadata'] = {}): Evidence {
  return {
    id,
    sourceType: 'marketplace',
    collectedAt: NOW,
    metadata,
  };
}

function createService(
  input: {
    listings?: ListingRecord[];
    observationsByListing?: Record<string, ListingObservation[]>;
    evidence?: Evidence[];
  } = {},
) {
  const listings = input.listings ?? [makeListing()];
  const observationsByListing = input.observationsByListing ?? {};
  const rangeCalls: Array<{
    listingId: string;
    range?: { from?: string; to?: string };
  }> = [];
  const evidenceCalls: string[][] = [];
  const service = new ListingTrendService({
    listings: {
      findById: (id) => listings.find((row) => row.id === id),
      listByProduct: (productId) => listings.filter((row) => row.productId === productId),
    },
    observations: {
      listByListing: (listingId, range) => {
        rangeCalls.push({ listingId, ...(range === undefined ? {} : { range }) });
        return observationsByListing[listingId] ?? [];
      },
    },
    evidence: {
      findByIds: (ids) => {
        evidenceCalls.push([...ids]);
        return (input.evidence ?? []).filter((row) => ids.includes(row.id));
      },
    },
    now: () => NOW,
  });
  return { service, rangeCalls, evidenceCalls };
}

describe('ListingTrendService', () => {
  it('requires at least two evidence-backed observations for a trend', () => {
    const { service } = createService({
      observationsByListing: {
        l1: [
          makeObservation({
            id: 'o1',
            observedAt: '2026-12-01T00:00:00.000Z',
            price: 10,
            currency: 'USD',
            sourceId: 'etsy-browser',
            evidenceId: 'ev-1',
          }),
        ],
      },
      evidence: [makeEvidence('ev-1')],
    });
    const result = service.getListingView({ listingId: 'l1' });
    expect(result.status).toBe('insufficient_data');
    expect(result.warnings).toEqual(['local_observations', 'listing_observation_proxy']);
    expect(result.listings[0]?.status).toBe('insufficient_data');
    expect(result.listings[0]?.warnings).toContain('needs_at_least_two_observations');
    expect(result.listings[0]?.warnings).toContain('local_observations');
    expect(result.listings[0]?.coverage).toEqual({
      observationCount: 1,
      earliestAt: '2026-12-01T00:00:00.000Z',
      latestAt: '2026-12-01T00:00:00.000Z',
    });
  });

  it('builds price/rating/review/rank series and separates rankKind and currencies', () => {
    const { service, evidenceCalls } = createService({
      observationsByListing: {
        l1: [
          makeObservation({
            id: 'o2',
            observedAt: '2026-12-02T00:00:00.000Z',
            price: 12,
            currency: 'USD',
            rating: 4.6,
            reviewCount: 15,
            rank: 2,
            sourceId: 'amazon-browser',
            evidenceId: 'ev-2',
          }),
          makeObservation({
            id: 'o1',
            observedAt: '2026-12-01T00:00:00.000Z',
            price: 10,
            currency: 'USD',
            rating: 4.5,
            reviewCount: 10,
            rank: 3,
            sourceId: 'amazon-browser',
            evidenceId: 'ev-1',
          }),
        ],
      },
      evidence: [
        makeEvidence('ev-1', { rankKind: 'search_position' }),
        makeEvidence('ev-2', { rankKind: 'search_position' }),
      ],
    });
    const result = service.getListingView({ listingId: 'l1' });
    expect(result.status).toBe('ok');
    expect(result.listings[0]?.status).toBe('ok');
    expect(result.listings[0]?.listing).toEqual({
      id: 'l1',
      platform: 'etsy',
      externalId: 'ext-1',
      title: 'Mug',
    });
    expect(result.listings[0]?.series.map((row) => row.metric)).toEqual(
      expect.arrayContaining(['price', 'rating', 'reviewCount', 'rank']),
    );
    const byMetric = (metric: string) =>
      result.listings[0]?.series.find((row) => row.metric === metric);
    expect(byMetric('price')).toMatchObject({ sourceId: 'amazon-browser', unit: 'USD' });
    expect(byMetric('price')?.points.map((point) => point.value)).toEqual([10, 12]);
    expect(byMetric('rating')).toMatchObject({ unit: 'score' });
    expect(byMetric('reviewCount')).toMatchObject({ unit: 'count' });
    expect(byMetric('rank')).toMatchObject({
      rankKind: 'search_position',
      unit: 'position',
    });
    expect(byMetric('rank')?.points.map((point) => point.value)).toEqual([3, 2]);
    expect(byMetric('price')?.points.map((point) => point.evidenceId)).toEqual(['ev-1', 'ev-2']);
    expect(evidenceCalls).toEqual([['ev-2', 'ev-1']]);
    expect(result.listings[0]?.warnings).toContain('local_observations');
    expect(result.listings[0]?.warnings).not.toContain('mixed_currencies');
  });

  it('excludes observations without evidence and reports unknown rankKind', () => {
    const { service } = createService({
      observationsByListing: {
        l1: [
          makeObservation({
            id: 'o1',
            observedAt: '2026-12-01T00:00:00.000Z',
            rank: 3,
            sourceId: 'amazon-browser',
            evidenceId: 'ev-1',
          }),
          makeObservation({
            id: 'o2',
            observedAt: '2026-12-02T00:00:00.000Z',
            rank: 2,
            sourceId: 'amazon-browser',
            evidenceId: 'ev-2',
          }),
          makeObservation({
            id: 'o3',
            observedAt: '2026-12-03T00:00:00.000Z',
            rank: 1,
            sourceId: 'amazon-browser',
          }),
        ],
      },
      evidence: [makeEvidence('ev-1'), makeEvidence('ev-2')],
    });
    const result = service.getListingView({ listingId: 'l1' });
    expect(result.listings[0]?.series[0]).toMatchObject({
      metric: 'rank',
      rankKind: 'unknown',
    });
    expect(result.listings[0]?.coverage.observationCount).toBe(2);
    expect(result.listings[0]?.coverage.earliestAt).toBe('2026-12-01T00:00:00.000Z');
    expect(result.listings[0]?.coverage.latestAt).toBe('2026-12-02T00:00:00.000Z');
    expect(result.listings[0]?.warnings).toContain('observations_without_evidence_excluded');
  });

  it('separates rankKind, source and currency groups and warns on mixed currencies', () => {
    const { service } = createService({
      observationsByListing: {
        l1: [
          makeObservation({
            id: 'o1',
            observedAt: '2026-12-01T00:00:00.000Z',
            price: 10,
            currency: 'USD',
            rank: 3,
            sourceId: 'amazon-browser',
            evidenceId: 'ev-1',
          }),
          makeObservation({
            id: 'o2',
            observedAt: '2026-12-02T00:00:00.000Z',
            price: 12,
            currency: 'USD',
            rank: 2,
            sourceId: 'amazon-browser',
            evidenceId: 'ev-2',
          }),
          makeObservation({
            id: 'o3',
            observedAt: '2026-12-03T00:00:00.000Z',
            price: 9,
            currency: 'EUR',
            rank: 1,
            sourceId: 'amazon-browser',
            evidenceId: 'ev-3',
          }),
          makeObservation({
            id: 'o4',
            observedAt: '2026-12-04T00:00:00.000Z',
            price: 11,
            currency: 'EUR',
            rank: 4,
            sourceId: 'amazon-browser',
            evidenceId: 'ev-4',
          }),
        ],
      },
      evidence: [
        makeEvidence('ev-1', { rankKind: 'search_position' }),
        makeEvidence('ev-2', { rankKind: 'search_position' }),
        makeEvidence('ev-3', { rankKind: 'bestseller_rank' }),
        makeEvidence('ev-4', { rankKind: 'bestseller_rank' }),
      ],
    });
    const result = service.getListingView({ listingId: 'l1' });
    const series = result.listings[0]?.series ?? [];
    expect(series.filter((row) => row.metric === 'price').map((row) => row.unit)).toEqual([
      'EUR',
      'USD',
    ]);
    expect(series.filter((row) => row.metric === 'rank').map((row) => row.rankKind)).toEqual([
      'bestseller_rank',
      'search_position',
    ]);
    expect(result.listings[0]?.warnings).toContain('mixed_currencies');
    expect(result.status).toBe('ok');
  });

  it('returns one independent view per listing for productId and rejects a missing listing', () => {
    const listingA = makeListing({ id: 'l1', productId: 'p1', externalId: 'ext-1' });
    const listingB = makeListing({ id: 'l2', productId: 'p1', externalId: 'ext-2' });
    const { service } = createService({
      listings: [listingA, listingB],
      observationsByListing: {
        l1: [
          makeObservation({
            id: 'o1',
            listingId: 'l1',
            observedAt: '2026-12-01T00:00:00.000Z',
            price: 10,
            currency: 'USD',
            evidenceId: 'ev-1',
          }),
          makeObservation({
            id: 'o2',
            listingId: 'l1',
            observedAt: '2026-12-02T00:00:00.000Z',
            price: 12,
            currency: 'USD',
            evidenceId: 'ev-2',
          }),
        ],
        l2: [
          makeObservation({
            id: 'o3',
            listingId: 'l2',
            observedAt: '2026-12-01T00:00:00.000Z',
            price: 20,
            currency: 'USD',
            evidenceId: 'ev-3',
          }),
        ],
      },
      evidence: [makeEvidence('ev-1'), makeEvidence('ev-2'), makeEvidence('ev-3')],
    });
    const result = service.getListingView({ productId: 'p1' });
    expect(result.status).toBe('ok');
    expect(result.listings.map((view) => view.listing.id)).toEqual(['l1', 'l2']);
    expect(result.listings.map((view) => view.status)).toEqual(['ok', 'insufficient_data']);
    expect(result.listings.map((view) => view.coverage.observationCount)).toEqual([2, 1]);
    expect(() => service.getListingView({ listingId: 'missing' })).toThrow(AppError);
    expect(() => service.getListingView({ listingId: 'missing' })).toThrow(/LISTING_NOT_FOUND/);
  });

  it('passes the requested date range through to observations', () => {
    const { service, rangeCalls } = createService();
    const result = service.getListingView({
      listingId: 'l1',
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-10T00:00:00.000Z',
    });
    expect(rangeCalls).toEqual([
      {
        listingId: 'l1',
        range: { from: '2026-12-01T00:00:00.000Z', to: '2026-12-10T00:00:00.000Z' },
      },
    ]);
    expect(result.status).toBe('insufficient_data');
    expect(result.listings[0]?.warnings).toContain('needs_at_least_two_observations');
    expect(result.listings[0]?.series).toEqual([]);
  });

  it('omits invalid values, separates sources and warns per short series', () => {
    const { service } = createService({
      observationsByListing: {
        l1: [
          makeObservation({
            id: 'o1',
            observedAt: '2026-12-01T00:00:00.000Z',
            price: 10,
            currency: 'USD',
            rank: 0,
            rating: Number.NaN,
            sourceId: 'etsy-browser',
            evidenceId: 'ev-1',
          }),
          makeObservation({
            id: 'o2',
            observedAt: '2026-12-02T00:00:00.000Z',
            price: 12,
            currency: 'USD',
            rating: 4.5,
            reviewCount: -1,
            sourceId: 'etsy-browser',
            evidenceId: 'ev-2',
          }),
          makeObservation({
            id: 'o3',
            observedAt: '2026-12-01T00:00:00.000Z',
            price: 7,
            currency: 'USD',
            sourceId: 'amazon-browser',
            evidenceId: 'ev-3',
          }),
        ],
      },
      evidence: [makeEvidence('ev-1'), makeEvidence('ev-2'), makeEvidence('ev-3')],
    });
    const result = service.getListingView({ listingId: 'l1' });
    expect(result.status).toBe('ok');
    const series = result.listings[0]?.series ?? [];
    expect(series.map((row) => row.metric + ':' + row.sourceId)).toEqual([
      'price:amazon-browser',
      'price:etsy-browser',
      'rating:etsy-browser',
    ]);
    expect(
      series.find((row) => row.sourceId === 'etsy-browser' && row.metric === 'price')?.points,
    ).toHaveLength(2);
    expect(series.find((row) => row.metric === 'rating')?.points).toHaveLength(1);
    expect(series.some((row) => row.metric === 'rank' || row.metric === 'reviewCount')).toBe(false);
    expect(result.listings[0]?.warnings).toContain('price_needs_two_points:amazon-browser');
    expect(result.listings[0]?.warnings).toContain('rating_needs_two_points:etsy-browser');
  });

  it('returns insufficient_data when backed observations yield no two-point series', () => {
    const { service } = createService({
      observationsByListing: {
        l1: [
          makeObservation({
            id: 'o1',
            observedAt: '2026-12-01T00:00:00.000Z',
            price: 10,
            currency: 'USD',
            sourceId: 'etsy-browser',
            evidenceId: 'ev-1',
          }),
          makeObservation({
            id: 'o2',
            observedAt: '2026-12-02T00:00:00.000Z',
            price: 10,
            currency: 'USD',
            sourceId: 'amazon-browser',
            evidenceId: 'ev-2',
          }),
        ],
      },
      evidence: [makeEvidence('ev-1'), makeEvidence('ev-2')],
    });
    const result = service.getListingView({ listingId: 'l1' });
    expect(result.status).toBe('insufficient_data');
    expect(result.listings[0]?.status).toBe('insufficient_data');
    expect(result.listings[0]?.warnings).toContain('needs_at_least_two_observations');
  });
});
