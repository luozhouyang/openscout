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
