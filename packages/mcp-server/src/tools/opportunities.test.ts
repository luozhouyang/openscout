import { describe, expect, it, vi } from 'vitest';

import { createToolRegistry } from './index.ts';
import { createFakeRuns, createFakeServices, testListing } from '../testing.ts';

describe('opportunity persistence', () => {
  it('writes opportunities when researchId is present', async () => {
    const services = createFakeServices({
      listings: {
        findById: (id) => (id === testListing.id ? testListing : undefined),
        search: () => [
          testListing,
          { ...testListing, id: 'l2', externalId: 'e2', title: 'Botanical Wall Art Print Poster' },
        ],
      },
    });
    const registry = createToolRegistry(services);
    await registry.call(
      'discover_emerging_niches',
      { query: 'wall art', market: 'US', researchId: 'r1' },
      {},
    );
    expect(services.opportunities.written.length).toBeGreaterThan(0);
    expect(services.opportunities.scores.length).toBeGreaterThan(0);
    expect(services.opportunities.scores.every((score) => score.dimension === 'demand')).toBe(true);
    expect(services.opportunities.evidenceLinks.every((link) => link.dimension === 'demand')).toBe(
      true,
    );
    // Niche confidence is 0–1; persisted scores are 0–100.
    expect(
      services.opportunities.written.every(
        (opportunity) =>
          opportunity.score !== undefined &&
          opportunity.score > 0 &&
          opportunity.score <= 100 &&
          Number.isInteger(opportunity.score),
      ),
    ).toBe(true);
    expect(
      services.opportunities.scores.every((score) => score.score > 0 && score.score <= 100),
    ).toBe(true);
  });

  it('passes niche drafts with run markets and listing membership', async () => {
    const runs = createFakeRuns();
    const persistOpportunities = vi.fn();
    Object.assign(runs, { persistOpportunities });
    const services = createFakeServices({
      runs,
      listings: {
        findById: (id) => (id === testListing.id ? testListing : undefined),
        search: () => [
          testListing,
          { ...testListing, id: 'l2', externalId: 'e2', title: 'Botanical Wall Art Print Poster' },
        ],
      },
    });
    const registry = createToolRegistry(services);

    await registry.call('discover_emerging_niches', { query: 'wall art', researchId: 'r1' }, {});

    expect(persistOpportunities).toHaveBeenCalledTimes(1);
    const niches = persistOpportunities.mock.calls[0]?.[3];
    expect(niches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: expect.any(String),
          name: expect.any(String),
          // The fake run carries markets ['US']; the tool must not guess.
          marketIds: ['US'],
          keywords: expect.any(Array),
          listingIds: ['l1', 'l2'],
        }),
      ]),
    );
  });

  it('persists no market scope when the run has no markets', async () => {
    const runs = createFakeRuns();
    Object.assign(runs, {
      getContext: (researchId: string) => ({
        research: { ...runs.getBySession('sess-1')!, id: researchId, markets: [] },
        coverage: { listings: 1, priced: 1, sellers: 1, observationPoints: 2, reviews: 1 },
        unknowns: [],
        gaps: [],
        artifacts: [],
        notes: [],
        budget: { toolCalls: 0, collections: 0, elapsedMs: 0 },
      }),
    });
    const persistOpportunities = vi.fn();
    Object.assign(runs, { persistOpportunities });
    const services = createFakeServices({
      runs,
      listings: {
        findById: (id) => (id === testListing.id ? testListing : undefined),
        search: () => [
          testListing,
          { ...testListing, id: 'l2', externalId: 'e2', title: 'Botanical Wall Art Print Poster' },
        ],
      },
    });
    const registry = createToolRegistry(services);

    await registry.call('discover_emerging_niches', { query: 'wall art', researchId: 'r1' }, {});

    const niches = persistOpportunities.mock.calls[0]?.[3];
    expect(niches).toEqual(expect.arrayContaining([expect.objectContaining({ marketIds: [] })]));
  });
});
