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

import { EtsyPageDriver } from './task-body.ts';

const NOW = new Date('2026-12-16T00:00:00.000Z');
const SEARCH_URL = 'https://www.etsy.com/search?q=wall+art+print';
const V2_SEARCH_URL = 'https://www.etsy.com/sg-en/search?q=ceramic+mug';
const V2_NEXT_URL = 'https://www.etsy.com/sg-en/search?q=ceramic+mug&ref=pagination&page=2';
const LISTING_URL = 'https://www.etsy.com/listing/8123456001/botanical-wall-art-print';
const V2_LISTING_URL = 'https://www.etsy.com/sg-en/listing/9100000001/handmade-ceramic-mug';

function fixtureRoot(): string {
  const roots = [
    process.cwd(),
    resolve(process.cwd(), '../..'),
    resolve(process.cwd(), '../../..'),
  ];
  const root = roots
    .map((cwd) => resolve(cwd, 'tests/fixtures/marketplace/etsy'))
    .find((candidate) => existsSync(candidate));
  if (root === undefined) {
    throw new Error('Etsy fixture directory was not found');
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
  platform: 'etsy',
  operation: 'marketplace.search',
  input: { query: 'mug' },
};

describe('EtsyPageDriver task execution', () => {
  const driver = new EtsyPageDriver();

  it('executes a search task against the Etsy search fixture', async () => {
    const result = await driver.execute(
      searchRequest,
      stubHost({ 'https://www.etsy.com/search?q=mug': fixtureDocument('search.html', SEARCH_URL) }),
    );

    expect(result.status).toBe('success');
    expect(result.transport).toBe('page');
    expect(result.provenance.extractorVersion).toBe('1.0.0');
    const listings = result.data as NormalizedListing[];
    expect(listings).toHaveLength(6);
    expect(listings[0]).toMatchObject({
      platform: 'etsy',
      externalId: '8123456001',
      title: 'Botanical Wall Art Print',
    });
  });

  it('walks Etsy next-page links and respects maxPages', async () => {
    const loads: string[] = [];
    const host: PageHost = {
      now: () => NOW,
      delay: async () => {},
      load: async (url) => {
        loads.push(url);
        if (loads.length === 1) {
          return loaded(V2_SEARCH_URL, fixtureDocument('search-v2.html', V2_SEARCH_URL));
        }
        return loaded(url, fixtureDocument('search.html', url));
      },
    };
    const result = await driver.execute(
      {
        contractVersion: CONTRACT_VERSION,
        platform: 'etsy',
        operation: 'marketplace.search',
        input: { query: 'ceramic mug' },
        options: { maxPages: 2 },
      },
      host,
    );

    expect(loads).toEqual(['https://www.etsy.com/search?q=ceramic%20mug', V2_NEXT_URL]);
    expect(result.status).toBe('success');
    expect(result.data as NormalizedListing[]).toHaveLength(9);
  });

  it('extracts listing detail with the ProductListing contract', async () => {
    const result = await driver.execute(
      {
        contractVersion: CONTRACT_VERSION,
        platform: 'etsy',
        operation: 'marketplace.productDetail',
        input: { externalId: '8123456001' },
      },
      stubHost({
        'https://www.etsy.com/listing/8123456001': loaded(
          LISTING_URL,
          fixtureDocument('listing.html', LISTING_URL),
        ),
      }),
    );

    expect(result.status).toBe('success');
    const detail = result.data as ListingDetail;
    expect(detail).toMatchObject({
      platformId: 'etsy',
      externalId: '8123456001',
      title: 'Botanical Wall Art Print',
    });
  });

  it('extracts seller detail from the shop fixture', async () => {
    const shopUrl = 'https://www.etsy.com/shop/FernAndInkStudio';
    const result = await driver.execute(
      {
        contractVersion: CONTRACT_VERSION,
        platform: 'etsy',
        operation: 'marketplace.sellerDetail',
        input: { externalId: 'FernAndInkStudio' },
      },
      stubHost({ [shopUrl]: fixtureDocument('shop.html', shopUrl) }),
    );

    expect(result.status).toBe('success');
    const seller = result.data as SellerDetail;
    expect(seller).toMatchObject({
      platformId: 'etsy',
      externalId: 'FernAndInkStudio',
      name: 'FernAndInkStudio',
    });
  });

  it('extracts inline reviews for a listing', async () => {
    const requestUrl = 'https://www.etsy.com/listing/9100000001';
    const result = await driver.execute(
      {
        contractVersion: CONTRACT_VERSION,
        platform: 'etsy',
        operation: 'marketplace.reviews',
        input: { listingExternalId: '9100000001' },
      },
      stubHost({
        [requestUrl]: loaded(
          V2_LISTING_URL,
          fixtureDocument('reviews-inline.html', V2_LISTING_URL),
        ),
      }),
    );

    expect(result.status).toBe('success');
    const reviews = result.data as NormalizedReview[];
    expect(reviews).toHaveLength(2);
    expect(reviews[0]).toMatchObject({
      listingId: '9100000001',
      externalId: '9200000101',
      rating: 5,
    });
  });

  it('returns a typed blocked result for an Etsy captcha', async () => {
    const result = await driver.execute(
      searchRequest,
      stubHost({
        'https://www.etsy.com/search?q=mug': fixtureDocument(
          'captcha.html',
          'https://www.etsy.com/search?q=mug',
        ),
      }),
    );

    expect(result.status).toBe('blocked');
    expect(result.error).toMatchObject({ code: 'CAPTCHA', retryable: false });
  });

  it('returns partial empty data for an empty Etsy results page', async () => {
    const result = await driver.execute(
      searchRequest,
      stubHost({
        'https://www.etsy.com/search?q=mug': fixtureDocument('empty.html', SEARCH_URL),
      }),
    );

    expect(result.status).toBe('partial');
    expect(result.data).toEqual([]);
    expect(result.warnings.length).toBeGreaterThan(0);
  });
});
