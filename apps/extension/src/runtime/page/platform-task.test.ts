import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';

import { etsyAdapter } from '../../platforms/etsy/adapter.ts';
import { TASK_DRIVERS } from '../../platforms/registry.ts';
import { temuAdapter } from '../../platforms/temu/adapter.ts';
import { runAmazonPlatformCollect } from './platform-task.ts';

interface CapturedRequest {
  platform?: string;
  operation?: string;
  input?: Record<string, unknown>;
}

function runWithFakeDriver(input: {
  platform: string;
  action: 'search' | 'listing_detail' | 'seller_detail' | 'reviews';
  url: string;
  query?: string;
}) {
  let captured: CapturedRequest | undefined;
  return runAmazonPlatformCollect({
    getDriver: () => ({
      execute: async (request) => {
        captured = request as unknown as CapturedRequest;
        return {
          status: 'success',
          platform: request.platform,
          operation: request.operation,
          transport: 'page',
          data: [],
          provenance: {
            capturedAt: '2026-12-18T00:00:00.000Z',
            extractorVersion: 'test',
            accessMethod: 'user-assisted',
            sourceUrl: input.url,
          },
          warnings: [],
          completeness: 1,
        } as never;
      },
    }),
    request: input,
    detection: { page: { platform: input.platform, pageType: 'search' } } as never,
    document: {} as Document,
    adapter: {} as never,
    liveUrl: input.url,
  }).then((outcome) => ({ outcome, captured }));
}

function marketplaceFixture(platform: 'etsy' | 'temu', name: string): Document {
  const root = [process.cwd(), resolve(process.cwd(), '../..')]
    .map((cwd) => resolve(cwd, 'tests/fixtures/marketplace', platform))
    .find((candidate) => existsSync(candidate));
  if (root === undefined) {
    throw new Error(`${platform} fixture directory was not found`);
  }
  const url =
    platform === 'etsy'
      ? 'https://www.etsy.com/search?q=ceramic%20mug'
      : 'https://www.temu.com/search_result.html?search_key=ceramic%20mug';
  return new JSDOM(readFileSync(resolve(root, name), 'utf8'), { url }).window.document;
}

describe('runAmazonPlatformCollect with real marketplace drivers', () => {
  it.each([
    ['etsy', 'search.html', 6],
    ['temu', 'search.html', 4],
  ] as const)(
    'runs the registered %s search driver from the live document',
    async (platform, fixture, minimum) => {
      const document = marketplaceFixture(platform, fixture);
      const adapter = platform === 'etsy' ? etsyAdapter : temuAdapter;
      const driver = TASK_DRIVERS.get(platform);
      if (driver === undefined) {
        throw new Error(`missing ${platform} task driver`);
      }
      const url = document.URL;
      const outcome = await runAmazonPlatformCollect({
        getDriver: (requested) => (requested === platform ? (driver as never) : undefined),
        request: {
          platform,
          action: 'search',
          url,
          query: 'ceramic mug',
        },
        detection: { adapter, page: adapter.detectPage(url, document) },
        document,
        adapter,
        liveUrl: url,
      });

      expect(outcome.ok).toBe(true);
      if (outcome.ok) {
        expect(outcome.result.data.length).toBeGreaterThanOrEqual(minimum);
        expect(outcome.result.sourceUrl).toBeTruthy();
      }
    },
  );
});

describe('runAmazonPlatformCollect', () => {
  it('parses Etsy search queries from the URL query string', async () => {
    const { outcome, captured } = await runWithFakeDriver({
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=ceramic+mug',
    });
    expect(outcome.ok).toBe(true);
    expect(captured?.input).toEqual({
      query: 'ceramic mug',
      cursor: 'https://www.etsy.com/search?q=ceramic+mug',
    });
  });

  it('prefers the query supplied by the desktop task', async () => {
    const { captured } = await runWithFakeDriver({
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search',
      query: ' ceramic mug ',
    });
    expect(captured?.input).toEqual({
      query: 'ceramic mug',
      cursor: 'https://www.etsy.com/search',
    });
  });

  it('parses Etsy listing, seller and review targets', async () => {
    const listing = await runWithFakeDriver({
      platform: 'etsy',
      action: 'listing_detail',
      url: 'https://www.etsy.com/listing/123456789/handmade-ceramic-mug',
    });
    expect(listing.captured?.input).toEqual({
      externalId: '123456789',
      url: 'https://www.etsy.com/listing/123456789/handmade-ceramic-mug',
    });

    const seller = await runWithFakeDriver({
      platform: 'etsy',
      action: 'seller_detail',
      url: 'https://www.etsy.com/shop/MugStudio',
    });
    expect(seller.captured?.input).toEqual({
      externalId: 'MugStudio',
      url: 'https://www.etsy.com/shop/MugStudio',
    });

    const reviews = await runWithFakeDriver({
      platform: 'etsy',
      action: 'reviews',
      url: 'https://www.etsy.com/listing/123456789/handmade-ceramic-mug',
    });
    expect(reviews.captured?.input).toEqual({
      listingExternalId: '123456789',
      cursor: 'https://www.etsy.com/listing/123456789/handmade-ceramic-mug',
    });
  });

  it('keeps Amazon and Temu target parsing platform-aware', async () => {
    const amazon = await runWithFakeDriver({
      platform: 'amazon',
      action: 'search',
      url: 'https://www.amazon.com/s?k=ceramic+mug',
    });
    expect(amazon.captured?.input).toEqual({
      query: 'ceramic mug',
      cursor: 'https://www.amazon.com/s?k=ceramic+mug',
    });

    const temuSearch = await runWithFakeDriver({
      platform: 'temu',
      action: 'search',
      url: 'https://www.temu.com/search_result.html?search_key=ceramic%20mug',
    });
    expect(temuSearch.captured?.input).toEqual({
      query: 'ceramic mug',
      cursor: 'https://www.temu.com/search_result.html?search_key=ceramic%20mug',
    });

    const temuListing = await runWithFakeDriver({
      platform: 'temu',
      action: 'reviews',
      url: 'https://www.temu.com/goods/601099512345678/reviews',
    });
    expect(temuListing.captured?.input).toEqual({
      listingExternalId: '601099512345678',
      cursor: 'https://www.temu.com/goods/601099512345678/reviews',
    });

    const amazonReviews = await runWithFakeDriver({
      platform: 'amazon',
      action: 'reviews',
      url: 'https://www.amazon.com/product-reviews/B08N5WRWNW',
    });
    expect(amazonReviews.captured?.input).toEqual({
      listingExternalId: 'B08N5WRWNW',
      cursor: 'https://www.amazon.com/product-reviews/B08N5WRWNW',
    });
  });
});
