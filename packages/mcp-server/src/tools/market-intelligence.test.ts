import { describe, expect, it } from 'vitest';

import { createToolRegistry } from './index.ts';
import { createFakeServices, testListing } from '../testing.ts';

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
