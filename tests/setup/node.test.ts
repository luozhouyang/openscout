import { afterEach, describe, expect, it } from 'vitest';

import type { DatabaseHandle } from '@openscout/database';

import { createTestDatabase, seedMarketplaceFixture } from '../fixtures/database/seed.ts';
import { FIXED_NOW } from '../fixtures/time.ts';

let handle: DatabaseHandle | undefined;

afterEach(async () => {
  handle?.close();
  handle = undefined;
});

describe('test fixtures', () => {
  it('creates a migrated in-memory database', () => {
    handle = createTestDatabase();
    expect(handle.sqlite.prepare('SELECT 1 AS ok').get()).toEqual({ ok: 1 });
    expect(
      handle.sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'platforms'")
        .get(),
    ).toEqual({ name: 'platforms' });
  });

  it('seeds deterministic marketplace data and is idempotent', () => {
    handle = createTestDatabase();
    const fixture = seedMarketplaceFixture(handle);

    expect(fixture.now).toBe(FIXED_NOW);
    expect(fixture.counts).toEqual({
      platforms: 2,
      sellers: 2,
      listings: 3,
      observations: 2,
      reviews: 2,
      keywords: 1,
      evidence: 3,
    });
    expect(countRows(handle, 'platforms')).toBe(2);
    expect(countRows(handle, 'sellers')).toBe(2);
    expect(countRows(handle, 'platform_listings')).toBe(3);
    expect(countRows(handle, 'listing_observations')).toBe(2);
    expect(countRows(handle, 'reviews')).toBe(2);
    expect(countRows(handle, 'keywords')).toBe(1);
    expect(countRows(handle, 'evidence')).toBe(3);

    expect(fixture.platforms.etsy.name).toBe('etsy');
    expect(fixture.platforms.temu.name).toBe('temu');
    expect(fixture.listings.botanicalPrint.title).toContain('Botanical');
    expect(fixture.listings.deskOrganizer.platformId).toBe(fixture.platforms.temu.id);
    expect(fixture.observations.initial.price).toBe(22.5);
    expect(fixture.observations.latest.price).toBe(24.5);
    expect(fixture.evidence.map((entry) => entry.id)).toContain(
      fixture.ids.evidenceListingEtsyBotanicalPrint,
    );

    const ftsCount = handle.sqlite
      .prepare("SELECT COUNT(*) AS count FROM listing_fts WHERE listing_fts MATCH 'botanical'")
      .get() as { count: number };
    expect(ftsCount.count).toBe(1);

    // Re-seeding must not duplicate rows or fail on unique constraints.
    seedMarketplaceFixture(handle);
    expect(countRows(handle, 'platforms')).toBe(2);
    expect(countRows(handle, 'platform_listings')).toBe(3);
    expect(countRows(handle, 'listing_observations')).toBe(2);
    expect(countRows(handle, 'reviews')).toBe(2);
    expect(countRows(handle, 'keywords')).toBe(1);
    expect(countRows(handle, 'evidence')).toBe(3);
  });
});

function countRows(database: DatabaseHandle, table: string): number {
  const row = database.sqlite.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as {
    count: number;
  };
  return row.count;
}
