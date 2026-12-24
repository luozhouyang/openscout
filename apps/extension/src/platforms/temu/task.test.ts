import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  CONTRACT_VERSION,
  type ListingDetail,
  type NormalizedListing,
  type NormalizedReview,
  type PageHost,
  type PageLoadResult,
  type PlatformRequest,
  type SellerDetail,
} from '@openscout/contracts';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';

import { TemuPageDriver } from './task-body.ts';

const NOW = new Date('2026-12-16T00:00:00.000Z');
const SEARCH_URL = 'https://www.temu.com/search_result.html?search_key=ceramic+mug';
const PRODUCT_URL = 'https://www.temu.com/goods/601099500002.html';
const SELLER_URL = 'https://www.temu.com/mall.html?mall_id=634418221025002';
const DETAIL_EMPTY_URL = 'https://www.temu.com/sg/test-ceramic-cup-g-9100000009.html';

function fixtureRoot(): string {
  const roots = [
    process.cwd(),
    resolve(process.cwd(), '../..'),
    resolve(process.cwd(), '../../..'),
  ];
  const root = roots
    .map((cwd) => resolve(cwd, 'tests/fixtures/marketplace/temu'))
    .find((candidate) => existsSync(candidate));
  if (root === undefined) {
    throw new Error('Temu fixture directory was not found');
  }
  return root;
}

function fixtureDocument(name: string, url: string): Document {
  return new JSDOM(readFileSync(resolve(fixtureRoot(), name), 'utf8'), { url }).window.document;
}

function loaded(url: string, document: Document): PageLoadResult {
  return { ok: true, url, document };
}

function stubHost(loads: Record<string, Document | PageLoadResult>): PageHost {
  return {
    now: () => NOW,
    delay: async () => {},
    load: async (url) => {
      const entry = loads[url];
      if (entry === undefined) {
        return {
          ok: false,
          url,
          error: { code: 'CONNECTOR_UNAVAILABLE', message: 'missing', retryable: true },
        };
      }
      if (typeof entry === 'object' && entry !== null && 'ok' in entry) {
        return entry;
      }
      return { ok: true, url, document: entry };
    },
  };
}

const searchRequest: PlatformRequest<'marketplace.search'> = {
  contractVersion: CONTRACT_VERSION,
  platform: 'temu',
  operation: 'marketplace.search',
  input: { query: 'ceramic mug' },
};

describe('TemuPageDriver task execution', () => {
  const driver = new TemuPageDriver();

  it('executes a search task against the Temu search fixture', async () => {
    const result = await driver.execute(
      searchRequest,
      stubHost({
        'https://www.temu.com/search_result.html?search_key=ceramic%20mug': fixtureDocument(
          'search.html',
          SEARCH_URL,
        ),
      }),
    );

    expect(['success', 'partial']).toContain(result.status);
    expect(result.transport).toBe('page');
    const listings = result.data as NormalizedListing[];
    expect(listings.length).toBeGreaterThanOrEqual(4);
    expect(listings.some((item) => item.externalId === '601099500001')).toBe(true);
  });

  it('does not follow a stray next link on scroll-paginated search results', async () => {
    const document = fixtureDocument('search.html', SEARCH_URL);
    document.body.insertAdjacentHTML(
      'beforeend',
      '<a rel="next" href="https://www.temu.com/search_result.html?search_key=ceramic%20mug&page=2">Next</a>',
    );
    let calls = 0;
    const host: PageHost = {
      now: () => NOW,
      delay: async () => {},
      load: async (url) => {
        calls += 1;
        return loaded(url, document);
      },
    };
    const result = await driver.execute({ ...searchRequest, options: { maxPages: 2 } }, host);

    expect(calls).toBe(1);
    expect(result.pagination?.nextUrl).toBeUndefined();
    expect(result.data as NormalizedListing[]).toHaveLength(6);
  });

  it('extracts product detail with the ProductListing contract', async () => {
    const result = await driver.execute(
      {
        contractVersion: CONTRACT_VERSION,
        platform: 'temu',
        operation: 'marketplace.productDetail',
        input: { externalId: '601099500002' },
      },
      stubHost({
        'https://www.temu.com/goods/601099500002': loaded(
          PRODUCT_URL,
          fixtureDocument('product.html', PRODUCT_URL),
        ),
      }),
    );

    expect(result.status).toBe('success');
    const detail = result.data as ListingDetail;
    expect(detail).toMatchObject({
      platformId: 'temu',
      externalId: '601099500002',
      title: 'Handmade Speckled Ceramic Mug, 12 oz',
    });
  });

  it('extracts seller detail from the Temu seller fixture', async () => {
    const result = await driver.execute(
      {
        contractVersion: CONTRACT_VERSION,
        platform: 'temu',
        operation: 'marketplace.sellerDetail',
        input: { externalId: '634418221025002' },
      },
      stubHost({
        [SELLER_URL]: loaded(SELLER_URL, fixtureDocument('seller.html', SELLER_URL)),
      }),
    );

    expect(result.status).toBe('success');
    const seller = result.data as SellerDetail;
    expect(seller).toMatchObject({
      platformId: 'temu',
      externalId: '634418221025002',
      name: 'TG SpeakerPop',
    });
  });

  it('extracts reviews from a Temu review document', async () => {
    const requestUrl = 'https://www.temu.com/goods/601099500002/reviews';
    const result = await driver.execute(
      {
        contractVersion: CONTRACT_VERSION,
        platform: 'temu',
        operation: 'marketplace.reviews',
        input: { listingExternalId: '601099500002' },
      },
      stubHost({
        [requestUrl]: loaded(requestUrl, fixtureDocument('reviews.html', requestUrl)),
      }),
    );

    expect(['success', 'partial']).toContain(result.status);
    if (result.status === 'partial') {
      expect(result.warnings.length).toBeGreaterThan(0);
    }
    const reviews = result.data as NormalizedReview[];
    expect(reviews.length).toBeGreaterThan(0);
    expect(reviews.every((review) => review.listingId === '601099500002')).toBe(true);
  });

  it('fails a detail task when Temu renders an empty app shell', async () => {
    const result = await driver.execute(
      {
        contractVersion: CONTRACT_VERSION,
        platform: 'temu',
        operation: 'marketplace.productDetail',
        input: { externalId: '9100000009' },
      },
      stubHost({
        'https://www.temu.com/goods/9100000009': loaded(
          DETAIL_EMPTY_URL,
          fixtureDocument('detail-empty.html', DETAIL_EMPTY_URL),
        ),
      }),
    );

    expect(result.status).toBe('failed');
    expect(result.error?.code).toBe('EXTRACTION_FAILED');
  });

  it('returns a typed blocked result for a Temu captcha', async () => {
    const result = await driver.execute(
      searchRequest,
      stubHost({
        'https://www.temu.com/search_result.html?search_key=ceramic%20mug': fixtureDocument(
          'captcha.html',
          SEARCH_URL,
        ),
      }),
    );

    expect(result.status).toBe('blocked');
    expect(result.error).toMatchObject({ code: 'CAPTCHA', retryable: true });
  });
});
