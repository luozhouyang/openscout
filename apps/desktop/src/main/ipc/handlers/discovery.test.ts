import { describe, expect, it, vi } from 'vitest';

import {
  createDiscoveryIpcHandlers,
  DISCOVERY_IPC_CHANNELS,
  type DiscoveryServicePort,
} from './discovery';

const NICHE = {
  id: 'niche-1',
  name: 'botanical wall art',
  keywords: ['botanical', 'wall art'],
  productCount: 2,
  keywordCount: 2,
  listingCount: 2,
  opportunityCount: 1,
  confidence: 0.7,
  createdAt: '2026-12-15T00:00:00.000Z',
};

const RUN_RESULT = {
  runId: 'run-1',
  discoveredAt: '2026-12-15T00:00:00.000Z',
  scope: { listingCount: 2, evidenceCoverage: 1, localCorpusOnly: true as const },
  niches: [],
  warnings: ['local_corpus_only'],
  stats: { listingsScanned: 2, listingsWithEvidence: 2, clusters: 0, productLinksAdded: 0 },
};

const RUN_SUMMARY = {
  runId: 'run-1',
  discoveredAt: '2026-12-15T00:00:00.000Z',
  scope: { listingCount: 2, evidenceCoverage: 1, localCorpusOnly: true as const },
  warnings: ['local_corpus_only'],
  stats: { listingsScanned: 2, listingsWithEvidence: 2, clusters: 0, productLinksAdded: 0 },
  nicheIds: [],
};

function createService(overrides: Partial<DiscoveryServicePort> = {}): DiscoveryServicePort {
  return {
    listNiches: vi.fn(() => [NICHE]),
    discover: vi.fn(() => RUN_RESULT),
    getLastRun: vi.fn(() => RUN_SUMMARY),
    ...overrides,
  };
}

describe('discovery IPC handlers', () => {
  it('registers exactly the discovery channels', () => {
    const handlers = createDiscoveryIpcHandlers({ discovery: createService() });
    expect(Object.keys(handlers).sort()).toEqual([...DISCOVERY_IPC_CHANNELS].sort());
  });

  it('delegates getNiches, discoverNiches and getLastRun unchanged', async () => {
    const service = createService();
    const handlers = createDiscoveryIpcHandlers({ discovery: service });

    await expect(handlers['discovery.getNiches'](undefined)).resolves.toEqual([NICHE]);
    expect(service.listNiches).toHaveBeenCalledTimes(1);

    const input = { query: 'wall art', minClusterSize: 2, similarityThreshold: 0.35 };
    await expect(handlers['discovery.discoverNiches'](input)).resolves.toEqual(RUN_RESULT);
    expect(service.discover).toHaveBeenCalledWith(input);

    await expect(handlers['discovery.getLastRun'](undefined)).resolves.toEqual(RUN_SUMMARY);
    expect(service.getLastRun).toHaveBeenCalledTimes(1);
  });
});
