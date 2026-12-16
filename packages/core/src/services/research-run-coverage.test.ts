import type { ResearchArtifact, ResearchCoverage } from '@openscout/contracts';
import { describe, expect, it } from 'vitest';

import { computeCoverage, deriveGaps, deriveUnknowns } from './research-run-coverage.ts';

const listings = [
  { id: 'l1', platformId: 'etsy', price: 20, sellerId: 's1' },
  { id: 'l2', platformId: 'etsy', price: 30, sellerId: 's1' },
  { id: 'l3', platformId: 'temu', sellerId: 's2' },
];

function input(listingRows = listings) {
  return {
    platforms: ['etsy'],
    listings: listingRows,
    observationsFor: (id: string) =>
      id === 'l1'
        ? [{ observedAt: '2026-12-01T00:00:00Z' }, { observedAt: '2026-12-08T00:00:00Z' }]
        : [],
    reviewsFor: (id: string) => (id === 'l1' ? [{}, {}] : []),
  };
}

function coverage(overrides: Partial<ResearchCoverage> = {}): ResearchCoverage {
  return { listings: 2, priced: 1, sellers: 1, observationPoints: 2, reviews: 2, ...overrides };
}

function artifact(status: ResearchArtifact['status'], id: string = status): ResearchArtifact {
  return {
    id,
    researchId: 'r1',
    kind: 'market',
    scope: {},
    output: {},
    evidenceIds: [],
    unknowns: [],
    inputHash: 'hash',
    status,
    computedAt: '2026-12-01T00:00:00Z',
  };
}

describe('research coverage', () => {
  it('scopes by platform and reports price coverage', () => {
    const result = computeCoverage(input());
    expect(result.listings).toBe(2);
    expect(result.priced).toBe(1);
    expect(result.sellers).toBe(1);
    expect(result.observationPoints).toBe(2);
    expect(result.reviews).toBe(2);
  });

  it('derives gaps with actionable messages and no invalid next calls', () => {
    const gaps = deriveGaps(computeCoverage(input([])), []);
    expect(gaps.map((gap) => gap.code)).toEqual(['no_listings', 'no_reviews']);
    expect(gaps[0]?.next).toBeUndefined();
    expect(gaps[0]?.message).toContain('search_marketplace_products');
    expect(gaps[1]?.next).toBeUndefined();
  });

  it('flags low price coverage below 90 percent', () => {
    const gaps = deriveGaps(coverage({ priced: 0.89 }), []);
    expect(gaps.map((gap) => gap.code)).toEqual(['low_price_coverage']);
    expect(gaps[0]?.message).toContain('89%');
    expect(gaps[0]?.message).toContain('get_listing_observations');
    expect(gaps[0]?.next).toBeUndefined();
  });

  it('accepts exactly 90 percent price coverage', () => {
    expect(deriveGaps(coverage({ priced: 0.9 }), [])).toEqual([]);
  });

  it('flags missing trend observation points', () => {
    const gaps = deriveGaps(coverage({ observationPoints: 1 }), []);
    expect(gaps.map((gap) => gap.code)).toEqual(['no_trend_points']);
    expect(gaps[0]?.next).toBeUndefined();
  });

  it('counts stale artifacts', () => {
    const artifacts = [
      artifact('fresh'),
      artifact('stale', 'a1'),
      artifact('stale', 'a2'),
      artifact('rejected'),
    ];
    const gaps = deriveGaps(coverage(), artifacts);
    expect(gaps.map((gap) => gap.code)).toEqual(['stale_artifacts']);
    expect(gaps[0]?.message).toBe('2 artifact(s) are stale; recompute before publishing.');
    expect(gaps[0]?.next).toBeUndefined();
  });

  it('marks unavailable dimensions as unknown', () => {
    expect(deriveUnknowns(computeCoverage(input()))).toEqual([]);
    expect(deriveUnknowns(computeCoverage(input([])))).toContain('listings');
  });

  it('unions unknown dimensions without duplicates', () => {
    const unknowns = deriveUnknowns({
      listings: 0,
      priced: 0,
      sellers: 0,
      observationPoints: 0,
      reviews: 0,
    });
    expect(unknowns).toEqual([
      'listings',
      'price',
      'growth',
      'seasonality',
      'customer_segments',
      'sellers',
    ]);
    expect(new Set(unknowns).size).toBe(unknowns.length);
    expect(
      deriveUnknowns({ listings: 3, priced: 0.5, sellers: 2, observationPoints: 1, reviews: 4 }),
    ).toEqual(['growth', 'seasonality']);
  });
});
