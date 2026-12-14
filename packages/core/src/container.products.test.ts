import { createDatabase, ListingRepository } from '@product-scout/database';
import { beforeEach, afterEach, describe, expect, it } from 'vitest';

import { createCoreContainer } from './container.ts';

let handle: ReturnType<typeof createDatabase>;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  const listings = new ListingRepository(handle.db);
  listings.upsert({
    id: 'l1',
    platformId: 'etsy',
    externalId: 'ext-1',
    url: 'https://www.etsy.com/listing/1',
    title: 'Linen tote',
    imageUrls: [],
    attributes: {},
    firstSeenAt: '2026-12-01T00:00:00.000Z',
    lastSeenAt: '2026-12-09T00:00:00.000Z',
  });
});

afterEach(() => {
  handle.close();
});

describe('createCoreContainer product wiring', () => {
  it('backfills products during startup', () => {
    const container = createCoreContainer({ database: handle, runMigrations: false });
    expect(container.products.list({ limit: 10, offset: 0 }).total).toBe(1);
    expect(container.repositories.listings.findById('l1')?.productId).toBeDefined();
    container.close();
  });
});

describe('createCoreContainer live product grouping', () => {
  it('groups listings as soon as a collection task completes', async () => {
    const container = createCoreContainer({ database: handle, runMigrations: false });
    const task = await container.collectionService.createTask({
      goal: 'wall art',
      platforms: ['etsy'],
      marketId: 'US',
    });

    await container.collectionService.handleResult({
      taskId: `${task.id}::etsy`,
      platform: 'etsy',
      pageUrl: 'https://www.etsy.com/search?q=wall%20art',
      records: [
        {
          platform: 'etsy',
          externalId: 'live-1',
          title: 'Live collected listing',
          url: 'https://www.etsy.com/listing/9/live-collected-listing',
          images: [],
          attributes: {},
          source: {
            sourceUrl: 'https://www.etsy.com/search?q=wall%20art',
            collectedAt: '2026-12-10T00:00:00.000Z',
            extractionMethod: 'dom-selector',
          },
        },
      ],
      extractedAt: '2026-12-10T00:00:00.000Z',
      pageIndex: 0,
      chunkIndex: 0,
      totalChunks: 1,
      warnings: [],
    });

    container.collectionService.handleCompleted(`${task.id}::etsy`);
    expect(container.collectionService.status(task.id)?.status).toBe('completed');
    expect(
      container.repositories.listings.findByPlatformExternalId('etsy', 'live-1')?.productId,
    ).toBeDefined();
    const collected = container.products
      .list({ limit: 10, offset: 0 })
      .items.find((product) => product.canonicalName === 'Live collected listing');
    expect(collected?.keywords).toEqual([
      expect.objectContaining({ term: 'wall art', status: 'proposed' }),
    ]);
    expect(
      container.repositories.keywords.listKeywords('US').map((keyword) => keyword.term),
    ).toEqual(['wall art']);
    container.close();
  });
});
