import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDatabase } from '../client.ts';
import { DiscoveryRunRepository } from './discovery-run-repository.ts';

let handle: ReturnType<typeof createDatabase>;
let runs: DiscoveryRunRepository;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  runs = new DiscoveryRunRepository(handle.db);
});
afterEach(() => handle.close());

describe('DiscoveryRunRepository', () => {
  it('returns undefined when no run was saved', () => {
    expect(runs.findLatest()).toBeUndefined();
  });

  it('saves and round-trips the latest run summary JSON fields', () => {
    runs.save({
      runId: 'run-1',
      discoveredAt: '2026-12-15T00:00:00.000Z',
      scope: {
        platformId: 'etsy',
        query: 'wall art',
        marketId: 'US',
        listingCount: 4,
        evidenceCoverage: 0.75,
        localCorpusOnly: true,
      },
      stats: { listingsScanned: 4, listingsWithEvidence: 3, clusters: 1, productLinksAdded: 2 },
      warnings: ['local_corpus_only', 'reviews_unavailable'],
      nicheIds: ['niche-1'],
    });
    runs.save({
      runId: 'run-2',
      discoveredAt: '2026-12-16T00:00:00.000Z',
      scope: { listingCount: 2, evidenceCoverage: 0, localCorpusOnly: true },
      stats: { listingsScanned: 2, listingsWithEvidence: 0, clusters: 0, productLinksAdded: 0 },
      warnings: ['no_matching_listings'],
      nicheIds: [],
    });

    expect(runs.findLatest()).toEqual({
      runId: 'run-2',
      discoveredAt: '2026-12-16T00:00:00.000Z',
      scope: { listingCount: 2, evidenceCoverage: 0, localCorpusOnly: true },
      stats: { listingsScanned: 2, listingsWithEvidence: 0, clusters: 0, productLinksAdded: 0 },
      warnings: ['no_matching_listings'],
      nicheIds: [],
    });
  });

  it('is idempotent for a duplicate run id', () => {
    const summary = {
      runId: 'run-1',
      discoveredAt: '2026-12-15T00:00:00.000Z',
      scope: { listingCount: 4, evidenceCoverage: 1, localCorpusOnly: true as const },
      stats: { listingsScanned: 4, listingsWithEvidence: 4, clusters: 1, productLinksAdded: 1 },
      warnings: ['local_corpus_only'],
      nicheIds: ['niche-1'],
    };
    runs.save(summary);
    runs.save({ ...summary, warnings: ['changed'] });
    expect(runs.findLatest()).toEqual(summary);
  });
});
