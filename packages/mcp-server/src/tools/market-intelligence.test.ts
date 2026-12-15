import { describe, expect, it } from 'vitest';

import { createToolRegistry } from './index.ts';
import { createFakeServices, testListing, testObservation } from '../testing.ts';

describe('market-intelligence observation growth proxy', () => {
  it('returns insufficient_data with the observation proxy warning when only one timestamp exists', async () => {
    const registry = createToolRegistry(createFakeServices());
    const result = (await registry.call(
      'analyze_market_growth',
      { query: 'wall art', market: 'US' },
      {},
    )) as { status: string; warnings: string[]; evidenceIds: string[]; method: string };

    expect(result.status).toBe('insufficient_data');
    expect(result.method).toBe('listing_observation_proxy');
    expect(result.warnings.join(' ')).toContain('listing-observation proxy');
    expect(result.warnings.join(' ')).toContain('two distinct observation timestamps');
    expect(result.evidenceIds).toEqual([]);
  });

  it('computes observed proxy growth from two evidence-backed timestamps and records a market artifact', async () => {
    const period = {
      start: '2026-12-01T00:00:00.000Z',
      end: '2026-12-31T00:00:00.000Z',
    };
    const observations = [
      {
        ...testObservation,
        id: 'og-1',
        observedAt: '2026-12-01T00:00:00.000Z',
        reviewCount: 100,
        evidenceId: 'ev-g1',
      },
      {
        ...testObservation,
        id: 'og-2',
        observedAt: '2026-12-11T00:00:00.000Z',
        reviewCount: 150,
        evidenceId: 'ev-g2',
      },
    ];
    const services = createFakeServices({
      observations: {
        listByListing: (listingId) => (listingId === testListing.id ? observations : []),
        latestForListing: (listingId) =>
          listingId === testListing.id ? observations[observations.length - 1] : undefined,
      },
    });
    const registry = createToolRegistry(services);
    const result = (await registry.call(
      'analyze_market_growth',
      { query: 'wall art', market: 'US', period, researchId: 'run-growth' },
      {},
    )) as {
      status: string;
      warnings: string[];
      evidenceIds: string[];
      method: string;
      analysis: { reviewVelocity?: { value: number }; reviewGrowthRate?: { value: number } };
    };

    expect(result.status).toBe('ok');
    expect(result.method).toBe('listing_observation_proxy');
    expect(result.analysis.reviewVelocity?.value).toBeCloseTo(5);
    expect(result.analysis.reviewGrowthRate?.value).toBeCloseTo(0.5);
    expect(result.warnings.join(' ')).toContain('listing-observation proxy');
    expect(result.evidenceIds).toEqual(expect.arrayContaining(['ev-g1', 'ev-g2']));
    expect(services.runs.artifacts.at(0)?.kind).toBe('market');
  });

  it('returns not_found with the market filter when no listings match', async () => {
    const services = createFakeServices({
      listings: {
        findById: () => undefined,
        search: () => [],
      },
    });
    const registry = createToolRegistry(services);
    const result = (await registry.call(
      'analyze_market_growth',
      { query: 'wall art', market: 'SG' },
      {},
    )) as { status: string; warnings: string[]; evidenceIds: string[] };

    expect(result.status).toBe('not_found');
    expect(result.warnings.join(' ')).toContain('no listings tagged with market SG');
    expect(result.evidenceIds).toEqual([]);
  });
});

describe('competition review rows', () => {
  it('passes persisted review rows into competition analysis and drops the unavailable warning', async () => {
    const services = createFakeServices({
      reviews: {
        listByListing: (id) =>
          id === testListing.id
            ? [
                { id: 'rv1', listingId: id, rating: 5, content: 'thin strap', evidenceId: 'ev-r1' },
                {
                  id: 'rv2',
                  listingId: id,
                  rating: 2,
                  content: 'thin strap broke',
                  evidenceId: 'ev-r2',
                },
              ]
            : [],
      },
    });
    const registry = createToolRegistry(services);
    const result = (await registry.call(
      'analyze_competition',
      { query: 'Botanical Wall Art Print', market: 'US' },
      {},
    )) as { warnings: string[]; evidenceIds: string[] };
    expect(result.warnings).not.toContain(
      'review rows are not available; review volume uses declared observation counts when present',
    );
    expect(result.evidenceIds).toEqual(expect.arrayContaining(['ev-r1', 'ev-r2']));
  });

  it('passes persisted review rows into gap discovery and only warns when rows are unavailable', async () => {
    const withReviews = createFakeServices({
      reviews: {
        listByListing: (id) =>
          id === testListing.id
            ? [{ id: 'rv1', listingId: id, rating: 5, content: 'thin strap', evidenceId: 'ev-r1' }]
            : [],
      },
    });
    const withResult = (await createToolRegistry(withReviews).call(
      'discover_product_gaps',
      { query: 'Botanical Wall Art Print', market: 'US' },
      {},
    )) as { warnings: string[]; evidenceIds: string[] };
    expect(withResult.warnings).not.toContain(
      'review rows are not available; review volume uses declared observation counts when present',
    );
    expect(withResult.evidenceIds).toEqual(expect.arrayContaining(['ev-r1']));

    const withoutResult = (await createToolRegistry(createFakeServices()).call(
      'analyze_competition',
      { query: 'Botanical Wall Art Print', market: 'US' },
      {},
    )) as { warnings: string[] };
    expect(withoutResult.warnings.join(' ')).toContain(
      'review rows are not available; review volume uses declared observation counts when present',
    );

    const gapsWithoutResult = (await createToolRegistry(createFakeServices()).call(
      'discover_product_gaps',
      { query: 'Botanical Wall Art Print', market: 'US' },
      {},
    )) as { warnings: string[] };
    const gapWarnings = gapsWithoutResult.warnings.join(' ');
    expect(gapWarnings).toContain(
      'review rows are not available; review-based gap signals are omitted',
    );
    expect(gapWarnings).not.toContain('review volume uses declared observation counts');
  });
});
