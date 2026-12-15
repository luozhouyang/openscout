import { expect, test } from '@playwright/test';

import {
  externalIdsOf,
  fixtureCanonicalUrl,
  fixtureListingIds,
  fixtureReviewIds,
  fixtureReviewListingId,
  fixtureSellerDetail,
} from './marketplace-fixture-ids.ts';
import {
  MarketplaceChainUnavailableError,
  startMarketplaceChainHarness,
  withTaskLimits,
  type DbReviewRow,
  type DbSnapshot,
  type MarketplaceChainHarness,
  type PageTaskRun,
  type SearchTaskRun,
} from './marketplace-chain-harness.ts';
import {
  ChannelPortLockError,
  acquireChannelPortLock,
  type ChannelPortLock,
} from './channel-port-lock.ts';
import {
  resolveMarketplaceFixtureRoute,
  startFixtureServer,
  type FixturePlatform,
} from './fixtures-server.ts';

/**
 * Etsy/Temu full-chain collection E2E.
 *
 * Search is driven by the real `CollectionService.createTask/start` dispatch;
 * detail and reviews are driven by the real `ExtensionGateway.sendTask`. All
 * three run through the built extension in Chromium, the desktop channel and
 * the production data pipeline into a real SQLite file.
 *
 * Expectations are read from the same captured HTML the browser receives, so a
 * fixture update changes the expected identifier set instead of the assertion
 * passing vacuously.
 */

interface PlatformCase {
  platform: FixturePlatform;
  goal: string;
}

const PLATFORM_CASES: readonly PlatformCase[] = [
  { platform: 'etsy', goal: 'wall art print' },
  { platform: 'temu', goal: 'ceramic mug' },
];

// TODO(P1-5): add Amazon to the full search/detail/reviews chain once live
// amazon.com review pages no longer redirect to sign-in and captured search +
// listing fixtures exist. The reviews fixture is routed today so the future
// chain can reuse it without rework.

/**
 * Dedicated anti-bot codes each failure fixture must produce. Generic
 * `EXTRACTION_FAILED` and `CONNECTOR_UNSUPPORTED` are deliberately rejected:
 * they can mean a routing or page-detection bug rather than a real block.
 */
const BLOCKED_CODES: Record<'captcha' | 'forbidden', ReadonlySet<string>> = {
  captcha: new Set(['CAPTCHA', 'BLOCKED']),
  forbidden: new Set(['FORBIDDEN', 'BLOCKED']),
};

test('routes Amazon review URLs to the sanitized fixture capture', async () => {
  const fixtures = await startFixtureServer();
  try {
    expect(
      resolveMarketplaceFixtureRoute(
        new URL('https://www.amazon.com/product-reviews/B0AMZREV01?pageNumber=2'),
      ),
    ).toEqual({ platform: 'amazon', name: 'reviews' });
    expect(
      resolveMarketplaceFixtureRoute(
        new URL('https://www.amazon.com/gp/customer-reviews/B0AMZREV01'),
      ),
    ).toEqual({ platform: 'amazon', name: 'reviews' });
    expect(
      resolveMarketplaceFixtureRoute(new URL('https://www.amazon.com/sp?seller=A298HLTSQGKDEB')),
    ).toEqual({ platform: 'amazon', name: 'seller' });
    expect(
      resolveMarketplaceFixtureRoute(new URL('https://www.temu.com/mall.html?mall_id=45456903367')),
    ).toEqual({ platform: 'temu', name: 'seller' });
    expect(
      resolveMarketplaceFixtureRoute(new URL('https://www.temu.com/sindlan-m-45456903367.html')),
    ).toEqual({ platform: 'temu', name: 'seller' });

    const page = await fixtures.page('amazon', 'reviews');
    expect(page.html).toContain('id="cm_cr-review_list"');
    expect(page.html).toContain('data-hook="review"');
    expect(page.html).toContain('data-hook="review-star-rating"');
  } finally {
    await fixtures.close();
  }
});

test('harness forwards maxItems and maxPages onto gateway task requests', () => {
  const mapped = withTaskLimits(
    {
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=test',
    },
    { maxItems: 20, maxPages: 1 },
  );
  expect(mapped).toMatchObject({ maxItems: 20, maxPages: 1 });
  expect(
    withTaskLimits(
      { platform: 'etsy', action: 'search', url: 'https://www.etsy.com/search?q=test' },
      undefined,
    ),
  ).not.toHaveProperty('maxPages');
});

let harness: MarketplaceChainHarness | undefined;
let portLock: ChannelPortLock | undefined;
let unavailable: string | undefined;

test.describe('marketplace collection chain', () => {
  test.describe.configure({ mode: 'serial', timeout: 180_000 });

  test.beforeAll(async () => {
    try {
      portLock = await acquireChannelPortLock({ owner: 'marketplace-collection-chain' });
    } catch (error) {
      if (error instanceof ChannelPortLockError) {
        unavailable = error.message;
        return;
      }
      throw error;
    }

    try {
      harness = await startMarketplaceChainHarness({ fixtureRouting: true });
    } catch (error) {
      if (error instanceof MarketplaceChainUnavailableError) {
        unavailable = error.message;
        return;
      }
      throw error;
    }
  });

  test.afterAll(async () => {
    try {
      await harness?.close();
    } finally {
      harness = undefined;
      await portLock?.release();
      portLock = undefined;
    }
  });

  test.beforeEach(() => {
    if (unavailable !== undefined) {
      test.skip(true, unavailable);
    }
  });

  for (const platformCase of PLATFORM_CASES) {
    test.describe(platformCase.platform, () => {
      test.describe.configure({ mode: 'serial' });

      let search: SearchTaskRun;
      let searchIds: string[] = [];
      let detailId = '';
      let reviewsExtensionTask = '';

      test('search returns every fixture listing and persists it', async () => {
        const active = requireHarness();
        const fixture = await active.fixturePage(platformCase.platform, 'search');
        searchIds = fixtureListingIds(platformCase.platform, fixture.html);
        expect(searchIds.length, 'the search fixture must render listing cards').toBeGreaterThan(0);

        // `maxPages: 1` is the real page cap; the record cap also prevents a
        // runaway first page. Together they prove one fixture page was read
        // without following the Etsy fixture's next-page link.
        search = await active.runSearchTask(platformCase.platform, platformCase.goal, {
          maxItems: searchIds.length,
          maxPages: 1,
        });
        expect(search.status, search.error ?? 'search task did not complete').toBe('completed');
        expect(search.chunkCount, 'search must stop after the first fixture page').toBe(1);
        expectServedFixture(active, platformCase.platform, 'search');

        const recordIds = externalIdsOf(search.records);
        expectSameIds(recordIds, searchIds, 'extension search records');
        for (const record of search.records) {
          expectListingRecord(record, platformCase.platform);
        }

        const db = active.readDb();
        const rows = listingsFor(db, platformCase.platform);
        expectSameIds(
          rows.map((row) => row.externalId),
          searchIds,
          'SQLite search listings',
        );
        for (const row of rows) {
          expectListingRow(row);
        }

        expectChunkProcessed(db, search.extensionTaskId);
      });

      test('detail returns the fixture listing with complete fields', async () => {
        const active = requireHarness();
        const fixture = await active.fixturePage(platformCase.platform, 'listing');
        const fixtureIds = fixtureListingIds(platformCase.platform, fixture.html);
        expect(fixtureIds, 'the detail fixture must identify one listing').toHaveLength(1);
        detailId = fixtureIds[0] ?? '';

        const detailUrl = fixtureCanonicalUrl(fixture.html);
        expect(detailUrl, 'the detail fixture must declare a canonical URL').toBeDefined();

        const run = requirePageSuccess(
          await active.runPageTask(platformCase.platform, 'listing_detail', detailUrl ?? ''),
        );
        expectSameIds(externalIdsOf(run.records), [detailId], 'extension detail records');
        expect(run.records).toHaveLength(1);
        expectListingRecord(run.records[0], platformCase.platform);

        const db = active.readDb();
        const rows = listingsFor(db, platformCase.platform);
        expectSameIds(
          rows.map((row) => row.externalId),
          [...searchIds, detailId],
          'SQLite listings after detail',
        );
        const detailRow = rows.find((row) => row.externalId === detailId);
        expect(detailRow, 'the detail listing must be persisted').toBeDefined();
        if (detailRow !== undefined) {
          expectListingRow(detailRow);
        }

        expectServedFixture(active, platformCase.platform, 'listing');
        expectChunkProcessed(db, run.taskId);
      });

      test('reviews persists every complete fixture review against the listing', async () => {
        const active = requireHarness();
        const fixture = await active.fixturePage(platformCase.platform, 'reviews');
        const reviewListing = fixtureReviewListingId(platformCase.platform, fixture.html);
        expect(reviewListing).toBe(detailId);

        const expected = fixtureReviewIds(platformCase.platform, fixture.html);
        expect(expected.all.length, 'the reviews fixture must render review cards').toBeGreaterThan(
          0,
        );
        expect(expected.complete.length).toBeGreaterThan(0);

        const listingUrl = fixtureCanonicalUrl(fixture.html);
        const reviewsUrl = `${(listingUrl ?? detailsUrl(platformCase.platform, detailId)).replace(/\/$/u, '')}/reviews`;

        const run = requirePageSuccess(
          await active.runPageTask(platformCase.platform, 'reviews', reviewsUrl),
        );
        reviewsExtensionTask = run.taskId;
        expectServedFixture(active, platformCase.platform, 'reviews');
        expectSameIds(externalIdsOf(run.records), expected.complete, 'extension review records');
        for (const record of run.records) {
          expectReviewRecord(record, detailId);
        }

        const db = active.readDb();
        const reviewRows = reviewsFor(db, platformCase.platform, detailId);
        expectSameIds(
          reviewRows.map((row) => row.externalId),
          expected.complete,
          'SQLite reviews',
        );
        for (const row of reviewRows) {
          expectReviewRow(row, detailId);
        }

        // Reviews must never leak into the listing table, including the
        // partial fixture review the adapter deliberately skips.
        expectSameIds(
          listingsFor(db, platformCase.platform).map((row) => row.externalId),
          [...searchIds, detailId],
          'SQLite listings after reviews',
        );

        expectChunkProcessed(db, run.taskId);
      });

      if (platformCase.platform === 'etsy') {
        test('seller detail persists the shop and never creates a fake listing', async () => {
          const active = requireHarness();
          const fixture = await active.fixturePage('etsy', 'seller');
          const expected = fixtureSellerDetail(fixture.html);
          expect(expected, 'the shop fixture must identify a seller').toBeDefined();
          if (expected === undefined) {
            return;
          }
          const shopUrl = fixtureCanonicalUrl(fixture.html);
          expect(shopUrl, 'the shop fixture must declare a canonical URL').toBeDefined();
          if (shopUrl === undefined) {
            return;
          }

          const before = active.readDb();
          const run = requirePageSuccess(
            await active.runPageTask('etsy', 'seller_detail', shopUrl),
          );
          expectServedFixture(active, 'etsy', 'seller');
          expect(run.records).toHaveLength(1);
          expectSameIds(
            externalIdsOf(run.records),
            [expected.externalId],
            'extension seller records',
          );

          const db = active.readDb();
          // Earlier listing chunks already created one seller row per card;
          // the shop detail must enrich its own identity, not replace them.
          const sellerRows = sellersFor(db, 'etsy').filter(
            (seller) => seller.externalId === expected.externalId,
          );
          expect(sellerRows, 'the shop detail must persist one seller row').toHaveLength(1);
          const row = sellerRows[0];
          expect(row?.shopUrl).toBe(shopUrl);
          expect(row?.country).toBe(expected.country);
          expect(row?.metadata['listingCount']).toBe(expected.listingCount);
          expect(row?.metadata['rating']).toBe(expected.rating);

          // The shop URL and name must never become a product row, even though
          // the generic listing mapper would accept both.
          expect(listingsFor(db, 'etsy')).toHaveLength(before.listings.length);
          expectSameIds(
            listingsFor(db, 'etsy').map((listing) => listing.externalId),
            [...searchIds, detailId],
            'SQLite listings after seller detail',
          );
          expectChunkProcessed(db, run.taskId);
        });
      }

      if (platformCase.platform === 'etsy') {
        test('real captured Etsy listing collects its inline reviews through the bounded review task', async () => {
          const active = requireHarness();
          const listingUrl =
            'https://www.etsy.com/sg-en/listing/4365102303/handmade-ceramic-sponge-holder-soap-dish';
          const listingId = '4365102303';
          const expectedReviews = ['5181127330', '5079982659', '5054457242', '4979451554'];

          active.routeFixture(listingUrl, 'etsy', 'capturedListing');

          const detail = requirePageSuccess(
            await active.runPageTask('etsy', 'listing_detail', listingUrl),
          );
          expectSameIds(externalIdsOf(detail.records), [listingId], 'real captured detail records');
          expectServedFixture(active, 'etsy', 'capturedListing');

          const run = await active.runReviewsTask('etsy', listingUrl, {
            maxItems: 100,
            maxPages: 13,
          });
          expect(run.status, run.error ?? 'real captured review task failed').toBe('completed');
          expect(run.records.length).toBeGreaterThan(0);
          expect(run.records.length).toBeLessThanOrEqual(100);
          for (const record of run.records) {
            expectReviewRecord(record, listingId);
          }
          expectSameIds(
            externalIdsOf(run.records),
            expectedReviews,
            'real captured Etsy review records',
          );

          const db = active.readDb();
          expectSameIds(
            reviewsFor(db, 'etsy', listingId).map((row) => row.externalId),
            expectedReviews,
            'real captured Etsy SQLite reviews',
          );
          for (const row of reviewsFor(db, 'etsy', listingId)) {
            expectReviewRow(row, listingId);
          }
          expectChunkProcessed(db, run.extensionTaskId);
        });
      }

      test('closing and reopening the database keeps rows; chunk replay is idempotent', async () => {
        const active = requireHarness();
        const before = active.readDb();
        const reopened = await active.reopenDb();

        expectSameIds(
          listingsFor(reopened, platformCase.platform).map((row) => row.externalId),
          [...searchIds, detailId],
          'SQLite listings after reopen',
        );
        const expectedReviews = fixtureReviewIds(
          platformCase.platform,
          (await active.fixturePage(platformCase.platform, 'reviews')).html,
        ).complete;
        expectSameIds(
          reviewsFor(reopened, platformCase.platform, detailId).map((row) => row.externalId),
          expectedReviews,
          'SQLite reviews after reopen',
        );
        expectChunkProcessed(reopened, search.extensionTaskId);
        expect(reviewsExtensionTask, 'reviews must run before replay').not.toBe('');
        expectChunkProcessed(reopened, reviewsExtensionTask);
        expect(active.lastChannelError()).toBeUndefined();

        await active.replayChunk(search.extensionTaskId);
        await active.replayChunk(reviewsExtensionTask);
        expect(active.lastChannelError()).toBeUndefined();
        const after = active.readDb();

        expectSameIds(
          listingsFor(after, platformCase.platform).map((row) => row.externalId),
          [...searchIds, detailId],
          'SQLite listings after replay',
        );
        expectSameIds(
          reviewsFor(after, platformCase.platform, detailId).map((row) => row.externalId),
          expectedReviews,
          'SQLite reviews after replay',
        );
        expect(after.chunks).toHaveLength(before.chunks.length);
        expectChunkProcessed(after, search.extensionTaskId);
        expectChunkProcessed(after, reviewsExtensionTask);
      });

      test('captcha and forbidden fixtures fail the task without business rows', async () => {
        const active = requireHarness();
        const before = active.readDb();
        const beforeChunkKeys = new Set(before.chunks.map(chunkKey));
        const violations: string[] = [];

        for (const fixtureName of ['captcha', 'forbidden'] as const) {
          // A captcha/403 pauses the platform. Clear it the same way the
          // options UI does so the second fixture is actually requested.
          await active.clearPacing(platformCase.platform);
          const url = blockedPageUrl(platformCase.platform, fixtureName);
          active.routeFixture(url, platformCase.platform, fixtureName);

          const run = await active.runPageTask(platformCase.platform, 'search', url);
          if (run.ok) {
            violations.push(`${fixtureName}: unexpectedly produced records`);
            continue;
          }

          const served = active
            .servedFixtures()
            .filter(
              (entry) => entry.platform === platformCase.platform && entry.name === fixtureName,
            );
          if (served.length === 0) {
            violations.push(`${fixtureName}: the local HTTPS fixture was never requested`);
          }

          const code = run.error.extensionErrorCode ?? run.error.code;
          if (code === undefined || !BLOCKED_CODES[fixtureName].has(code)) {
            violations.push(`${fixtureName}: ${JSON.stringify(run.error)}`);
          }
        }

        const after = active.readDb();
        expect(after.listings).toHaveLength(before.listings.length);
        expect(after.reviews).toHaveLength(before.reviews.length);

        const newChunks = after.chunks.filter((chunk) => !beforeChunkKeys.has(chunkKey(chunk)));
        expect(newChunks.every((chunk) => chunk.processedAt === null)).toBe(true);

        // Report every mismatch in one run. A generic EXTRACTION_FAILED or
        // CONNECTOR_UNSUPPORTED is a product page-detection gap, not a pass.
        expect(
          violations,
          `anti-bot fixtures must fail with ${[
            ...new Set([...BLOCKED_CODES.captcha, ...BLOCKED_CODES.forbidden]),
          ].join('|')}:\n${violations.join('\n')}`,
        ).toEqual([]);
      });
    });
  }
});

const paginationEnabled = process.env['PI_COLLECTION_PAGINATION'] === '1';

test.describe('pagination collection chain', () => {
  test.skip(
    !paginationEnabled,
    'Pagination chain is capability-gated. Set PI_COLLECTION_PAGINATION=1 after multi-page fixtures land.',
  );

  test('collects the next page without duplicating the first', async () => {
    throw new Error(
      'Multi-page marketplace fixtures are not implemented yet; this test is intentionally failing when the capability gate is enabled.',
    );
  });
});

const networkCaptureEnabled = process.env['PI_COLLECTION_NETWORK'] === '1';

test.describe('network capture collection chain', () => {
  test.skip(
    !networkCaptureEnabled,
    'Network capture chain is capability-gated. Set PI_COLLECTION_NETWORK=1 after network capture fixtures land.',
  );

  test('collects records from captured marketplace responses', async () => {
    throw new Error(
      'Network response capture fixtures are not implemented yet; this test is intentionally failing when the capability gate is enabled.',
    );
  });
});

function requireHarness(): MarketplaceChainHarness {
  if (harness === undefined) {
    throw new Error(unavailable ?? 'The marketplace chain harness was not started');
  }
  return harness;
}

/**
 * Proves the page came from the local TLS fixture, not the live marketplace.
 * This is the runtime guard for the host-resolver mechanism: a misconfigured
 * flag would serve live HTML and find no request in this log.
 */
function expectServedFixture(
  active: MarketplaceChainHarness,
  platform: FixturePlatform,
  name: string,
): void {
  const served = active
    .servedFixtures()
    .filter((entry) => entry.platform === platform && entry.name === name);
  expect(
    served.length,
    `expected the local HTTPS fixture to serve ${platform}/${name}`,
  ).toBeGreaterThan(0);
  expect(
    served.some((entry) => entry.url.startsWith(`https://www.${platform}.com/`)),
    'fixture request URL must keep the real marketplace origin',
  ).toBe(true);
}

function requirePageSuccess(run: PageTaskRun): Extract<PageTaskRun, { ok: true }> {
  if (!run.ok) {
    throw new Error(
      `Page task ${run.taskId} failed (${run.error.extensionErrorCode ?? run.error.code ?? 'unknown'}): ${run.error.message}`,
    );
  }
  return run;
}

function expectSameIds(
  actual: readonly string[],
  expected: readonly string[],
  label: string,
): void {
  expect(
    new Set(actual).size,
    `${label} must not contain duplicate ids: ${actual.join(', ')}`,
  ).toBe(actual.length);
  expect([...actual].sort(), label).toEqual([...new Set(expected)].sort());
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function expectNonEmptyString(value: unknown, label: string): void {
  expect(typeof value, `${label} must be a string`).toBe('string');
  expect((value as string).trim().length, `${label} must not be empty`).toBeGreaterThan(0);
}

function expectListingRecord(record: unknown, platform: FixturePlatform): void {
  const value = asRecord(record);
  expect(value, 'listing record must be an object').toBeDefined();
  expect(value?.['platform']).toBe(platform);
  expectNonEmptyString(value?.['title'], `${platform} listing title`);
  expectNonEmptyString(value?.['url'], `${platform} listing url`);

  // Every Etsy/Temu fixture listing carries a price, an image and a seller, so
  // losing one of those fields is a real extraction regression. Search records
  // use NormalizedListing's `{ amount, currency }`; detail records use the
  // platform listing's numeric price plus a separate currency.
  const price = value?.['price'];
  if (typeof price === 'number') {
    expect(typeof value?.['currency'], `${platform} listing currency`).toBe('string');
  } else {
    const amount = asRecord(price);
    expect(typeof amount?.['amount'], `${platform} listing price amount`).toBe('number');
    expect(typeof amount?.['currency'], `${platform} listing currency`).toBe('string');
  }

  const images = value?.['images'];
  expect(Array.isArray(images) && images.length > 0, `${platform} listing images`).toBe(true);

  const seller = asRecord(value?.['seller']);
  expectNonEmptyString(seller?.['externalId'], `${platform} listing seller`);
}

function expectListingRow(row: {
  title: string;
  url: string;
  price: number | null;
  sellerId: string | null;
  imageUrls: string[];
}): void {
  expectNonEmptyString(row.title, 'SQLite listing title');
  expectNonEmptyString(row.url, 'SQLite listing url');
  expect(row.price, 'fixture listings have a price').not.toBeNull();
  expect(row.sellerId, 'fixture listings have a seller').not.toBeNull();
  expect(row.imageUrls.length, 'fixture listings have an image').toBeGreaterThan(0);
}

function expectReviewRecord(record: unknown, listingId: string): void {
  const value = asRecord(record);
  expect(value, 'review record must be an object').toBeDefined();
  expectNonEmptyString(value?.['externalId'], 'review external id');
  expect(value?.['listingId']).toBe(listingId);
  expect(typeof value?.['rating']).toBe('number');
  expectNonEmptyString(value?.['content'], 'review content');
}

function expectReviewRow(row: DbReviewRow, listingId: string): void {
  expectNonEmptyString(row.externalId, 'SQLite review external id');
  expect(row.listingExternalId).toBe(listingId);
  expect(row.rating).toBeGreaterThanOrEqual(0);
  expect(row.rating).toBeLessThanOrEqual(5);
  expectNonEmptyString(row.content, 'SQLite review content');
}

function listingsFor(db: DbSnapshot, platform: FixturePlatform): DbSnapshot['listings'] {
  return db.listings.filter((row) => row.platformId === platform);
}

function sellersFor(db: DbSnapshot, platform: FixturePlatform): DbSnapshot['sellers'] {
  return db.sellers.filter((row) => row.platformId === platform);
}

function reviewsFor(
  db: DbSnapshot,
  platform: FixturePlatform,
  listingExternalId: string,
): DbReviewRow[] {
  return db.reviews.filter(
    (row) => row.platformId === platform && row.listingExternalId === listingExternalId,
  );
}

function expectChunkProcessed(db: DbSnapshot, taskId: string): void {
  const chunks = db.chunks.filter((chunk) => chunk.taskId === taskId);
  expect(chunks.length, `no collection_result_chunks row for ${taskId}`).toBeGreaterThan(0);
  expect(
    chunks.every((chunk) => chunk.processedAt !== null),
    `every chunk for ${taskId} must be processed`,
  ).toBe(true);
}

function chunkKey(chunk: { taskId: string; pageIndex: number; chunkIndex: number }): string {
  return `${chunk.taskId}:${chunk.pageIndex}:${chunk.chunkIndex}`;
}

function detailsUrl(platform: FixturePlatform, externalId: string): string {
  return platform === 'etsy'
    ? `https://www.etsy.com/listing/${externalId}`
    : `https://www.temu.com/goods/${externalId}.html`;
}

function blockedPageUrl(platform: FixturePlatform, fixture: 'captcha' | 'forbidden'): string {
  return platform === 'etsy'
    ? `https://www.etsy.com/search?q=lane-e-${fixture}`
    : `https://www.temu.com/search_result.html?search_key=lane-e-${fixture}`;
}
