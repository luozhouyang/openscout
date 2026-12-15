import { describe, expect, it } from 'vitest';

import { createToolRegistry } from './index.ts';
import { createFakeServices, testListing, testObservation } from '../testing.ts';

describe('market-scoped competition', () => {
  it('filters listings by marketId and reports not_found for another market', async () => {
    const { marketId: _ignored, ...legacyListing } = testListing;
    const canadaListing = {
      ...testListing,
      id: 'l2',
      marketId: 'CA',
      currency: 'CAD',
      title: 'Botanical Wall Art Print CA',
    };
    const legacyCanadaListing = { ...legacyListing, id: 'l3', currency: 'CAD' };
    const services = createFakeServices({
      listings: {
        findById: (id) => (id === testListing.id ? testListing : undefined),
        search: () => [testListing, canadaListing, legacyCanadaListing],
      },
    });
    const registry = createToolRegistry(services);
    const canada = (await registry.call(
      'analyze_competition',
      { query: 'wall art', market: 'CA' },
      {},
    )) as {
      status: string;
      listingCount: number;
      warnings?: string[];
    };
    expect(canada.status).toBe('ok');
    // CA-tagged listings plus unmarked legacy CAD rows fall back by currency,
    // matching the desktop market handler; USD listings are not mixed in.
    expect(canada.listingCount).toBe(2);
    expect(canada.warnings?.join(' ')).toContain('currency fallback');
    const germany = (await registry.call(
      'analyze_competition',
      { query: 'wall art', market: 'DE' },
      {},
    )) as {
      status: string;
      warnings: string[];
    };
    expect(germany.status).toBe('not_found');
    expect(germany.warnings.join(' ')).toContain('no listings tagged with market DE');
  });
});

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

  it('scopes observed growth to the requested market', async () => {
    const sgListing = {
      ...testListing,
      id: 'l-sg',
      marketId: 'SG',
      currency: 'SGD',
      title: 'Botanical Wall Art Print SG',
    };
    const observationsFor: Record<
      string,
      Array<{ id: string; observedAt: string; reviewCount: number; evidenceId: string }>
    > = {
      l1: [
        {
          id: 'ous-1',
          observedAt: '2026-12-01T00:00:00.000Z',
          reviewCount: 100,
          evidenceId: 'ev-us-1',
        },
        {
          id: 'ous-2',
          observedAt: '2026-12-11T00:00:00.000Z',
          reviewCount: 150,
          evidenceId: 'ev-us-2',
        },
      ],
      'l-sg': [
        {
          id: 'osg-1',
          observedAt: '2026-12-01T00:00:00.000Z',
          reviewCount: 10,
          evidenceId: 'ev-sg-1',
        },
        {
          id: 'osg-2',
          observedAt: '2026-12-11T00:00:00.000Z',
          reviewCount: 20,
          evidenceId: 'ev-sg-2',
        },
      ],
    };
    const services = createFakeServices({
      listings: {
        findById: (id) =>
          id === testListing.id ? testListing : id === 'l-sg' ? sgListing : undefined,
        search: () => [testListing, sgListing],
      },
      observations: {
        listByListing: (listingId) =>
          (observationsFor[listingId] ?? []).map((observation) => ({
            ...testObservation,
            ...observation,
            listingId,
          })),
        latestForListing: (listingId) => {
          const rows = observationsFor[listingId] ?? [];
          const last = rows[rows.length - 1];
          return last === undefined ? undefined : { ...testObservation, ...last, listingId };
        },
      },
    });
    const result = (await createToolRegistry(services).call(
      'analyze_market_growth',
      {
        query: 'wall art',
        market: 'SG',
        period: { start: '2026-12-01T00:00:00.000Z', end: '2026-12-31T00:00:00.000Z' },
      },
      {},
    )) as { status: string; warnings: string[]; evidenceIds: string[] };
    expect(result.status).toBe('ok');
    expect(result.evidenceIds).toEqual(expect.arrayContaining(['ev-sg-1', 'ev-sg-2']));
    expect(result.evidenceIds).not.toContain('ev-us-1');
    expect(result.evidenceIds).not.toContain('ev-us-2');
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
