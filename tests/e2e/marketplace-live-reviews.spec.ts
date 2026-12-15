import { expect, test } from '@playwright/test';

import {
  MarketplaceChainUnavailableError,
  startMarketplaceChainHarness,
  type DbSnapshot,
  type MarketplaceChainHarness,
} from './marketplace-chain-harness.ts';
import type { FixturePlatform } from './fixtures-server.ts';

/**
 * Live review collection E2E.
 *
 * Opt-in because it reaches real marketplaces and may need a signed-in profile
 * (Amazon review pages redirect anonymous traffic to sign-in). The test drives
 * the production review task path: CollectionService mode=reviews -> extension
 * page runner -> adapter -> persisted SQLite rows.
 *
 * Required environment:
 *   PI_LIVE_REVIEWS=1
 *   PI_LIVE_REVIEW_URL=<real listing URL>
 * Optional:
 *   PI_LIVE_REVIEW_PLATFORM=etsy|temu|amazon (default: etsy)
 *   PI_LIVE_PROFILE_DIR=<copy of a signed-in Chromium profile>
 *   PI_LIVE_CHANNEL=chrome
 *   PI_LIVE_EXTENSION_DIR=<built extension copy with a free channel port>
 *   PI_LIVE_CHANNEL_PORT=<port matching that extension copy, default 47831>
 */

const ENABLED = process.env['PI_LIVE_REVIEWS'] === '1';
const PLATFORM = (process.env['PI_LIVE_REVIEW_PLATFORM'] ?? 'etsy') as FixturePlatform;
const LISTING_URL = process.env['PI_LIVE_REVIEW_URL']?.trim() ?? '';

let harness: MarketplaceChainHarness | undefined;
let unavailable: string | undefined;

test.describe('marketplace live reviews', () => {
  test.describe.configure({ mode: 'serial', timeout: 300_000 });

  test.skip(
    !ENABLED,
    'Live review collection is opt-in. Set PI_LIVE_REVIEWS=1 and PI_LIVE_REVIEW_URL to run it.',
  );

  test.beforeAll(async () => {
    if (!ENABLED) {
      return;
    }
    try {
      const extensionDir = process.env['PI_LIVE_EXTENSION_DIR']?.trim();
      const profileDir = process.env['PI_LIVE_PROFILE_DIR']?.trim();
      const channel = process.env['PI_LIVE_CHANNEL']?.trim();
      const portValue = process.env['PI_LIVE_CHANNEL_PORT']?.trim();
      const port = portValue === undefined || portValue === '' ? undefined : Number(portValue);
      harness = await startMarketplaceChainHarness({
        fixtureRouting: false,
        ...(extensionDir === undefined || extensionDir === '' ? {} : { extensionDir }),
        ...(profileDir === undefined || profileDir === '' ? {} : { profileDir }),
        ...(channel === undefined || channel === '' ? {} : { channel }),
        ...(port === undefined || !Number.isFinite(port) ? {} : { port }),
      });
    } catch (error) {
      if (error instanceof MarketplaceChainUnavailableError) {
        unavailable = error.message;
        return;
      }
      throw error;
    }
  });

  test.afterAll(async () => {
    await harness?.close();
    harness = undefined;
  });

  test('requires a real listing URL', () => {
    expect(LISTING_URL, 'PI_LIVE_REVIEW_URL must be a real listing URL').not.toBe('');
  });

  test(`${PLATFORM}: persists between 1 and 100 recent reviews without blocking product detail`, async () => {
    if (unavailable !== undefined) {
      test.skip(true, unavailable);
    }
    const active = harness;
    expect(active).toBeDefined();
    if (active === undefined) {
      return;
    }

    const detail = await active.runPageTask(PLATFORM, 'listing_detail', LISTING_URL);
    expect(detail.ok, detail.ok ? '' : detail.error.message).toBe(true);
    expect(detail.records.length).toBeGreaterThan(0);

    const run = await active.runReviewsTask(PLATFORM, LISTING_URL, {
      maxItems: 100,
      maxPages: 13,
      timeoutMs: 240_000,
    });
    expect(run.status, run.error ?? 'review task did not complete').toBe('completed');
    expect(run.records.length).toBeGreaterThan(0);
    expect(run.records.length).toBeLessThanOrEqual(100);

    const db: DbSnapshot = active.readDb();
    const rows = db.reviews.filter((row) => row.platformId === PLATFORM);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThanOrEqual(100);
    expect(new Set(rows.map((row) => `${row.listingExternalId}:${row.externalId}`)).size).toBe(
      rows.length,
    );
    for (const row of rows) {
      expect(row.rating).toBeGreaterThanOrEqual(0);
      expect(row.rating).toBeLessThanOrEqual(5);
      expect(row.content.trim().length).toBeGreaterThan(0);
    }
  });
});
