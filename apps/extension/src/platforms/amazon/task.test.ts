import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  CONTRACT_VERSION,
  type PageHost,
  type PageLoadResult,
  type PlatformRequest,
} from '@openscout/contracts';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';

import { AmazonPageDriver } from './adapter.ts';

const NOW = new Date('2026-12-16T00:00:00.000Z');
const doc = (html: string, url = 'https://www.amazon.com/s?k=mug'): Document =>
  new JSDOM(html, { url }).window.document;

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
      if (typeof entry === 'object' && entry !== null && 'ok' in entry) return entry;
      return { ok: true, url, document: entry as Document };
    },
  };
}

const listing = (id: string): never =>
  ({
    platform: 'amazon',
    externalId: id,
    title: id,
    url: 'https://www.amazon.com/dp/' + id,
    source: {
      sourceUrl: 'https://www.amazon.com/s?k=mug',
      collectedAt: NOW.toISOString(),
      extractionMethod: 'dom-selector',
    },
  }) as never;

const fakeAdapter = {
  platform: 'amazon',
  detectPage: () => ({
    platform: 'amazon',
    url: '',
    pageType: 'search',
    detectedAt: NOW.toISOString(),
  }),
  extractSearchResults: async () => ({
    data: [listing('A1'), listing('A2')],
    sourceUrl: 'https://www.amazon.com/s?k=mug',
    extractedAt: NOW.toISOString(),
    completeness: 1,
    warnings: [],
  }),
  extractListingDetail: async () => ({
    data: [{ externalId: 'A1' }],
    sourceUrl: 'https://www.amazon.com/dp/A1',
    extractedAt: NOW.toISOString(),
    completeness: 1,
    warnings: [],
  }),
  extractSellerDetail: async () => ({
    data: [{ externalId: 'S1' }],
    sourceUrl: 'https://www.amazon.com/sp?seller=S1',
    extractedAt: NOW.toISOString(),
    completeness: 1,
    warnings: [],
  }),
  extractReviews: async () => ({
    data: [],
    sourceUrl: 'https://www.amazon.com/product-reviews/A1',
    extractedAt: NOW.toISOString(),
    completeness: 1,
    warnings: [],
  }),
};

describe('AmazonPageDriver task execution', () => {
  it('runs a search task end-to-end and returns a PlatformResult', async () => {
    const driver = new AmazonPageDriver(fakeAdapter as never);
    const request: PlatformRequest<'marketplace.search'> = {
      contractVersion: CONTRACT_VERSION,
      platform: 'amazon',
      operation: 'marketplace.search',
      input: { query: 'mug' },
      options: { limit: 1 },
    };
    const result = await driver.execute(
      request,
      stubHost({ 'https://www.amazon.com/s?k=mug': doc('<html></html>') }),
    );
    expect(result.status).toBe('success');
    expect(result.data).toHaveLength(1);
    expect(result.transport).toBe('page');
    expect(result.provenance.extractorVersion).toBe('1.0.0');
  });

  it('walks next-page links up to maxPages', async () => {
    let calls = 0;
    const paginated = {
      ...fakeAdapter,
      extractSearchResults: async () => {
        calls += 1;
        return {
          data: [listing('A' + calls)],
          nextUrl: calls === 1 ? 'https://www.amazon.com/s?k=mug&page=2' : undefined,
          sourceUrl: 'https://www.amazon.com/s?k=mug',
          extractedAt: NOW.toISOString(),
          completeness: 1,
          warnings: [],
        };
      },
    } as never;
    const driver = new AmazonPageDriver(paginated as never);
    const result = await driver.execute(
      {
        contractVersion: CONTRACT_VERSION,
        platform: 'amazon',
        operation: 'marketplace.search',
        input: { query: 'mug' },
        options: { maxPages: 2 },
      },
      stubHost({
        'https://www.amazon.com/s?k=mug': doc('<html></html>'),
        'https://www.amazon.com/s?k=mug&page=2': doc('<html></html>'),
      }),
    );
    expect(calls).toBe(2);
    expect(result.data).toHaveLength(2);
  });

  it('maps a blocked page to blocked status with the original code', async () => {
    const blockedAdapter = {
      ...fakeAdapter,
      detectBlock: () => ({ code: 'CAPTCHA', reason: 'captcha', message: 'captcha' }),
    } as never;
    const driver = new AmazonPageDriver(blockedAdapter as never);
    const result = await driver.execute(
      {
        contractVersion: CONTRACT_VERSION,
        platform: 'amazon',
        operation: 'marketplace.search',
        input: { query: 'mug' },
      },
      stubHost({ 'https://www.amazon.com/s?k=mug': doc('<html></html>') }),
    );
    expect(result.status).toBe('blocked');
    expect(result.error?.code).toBe('CAPTCHA');
  });

  it('lists operations and reads real review fixture pages', async () => {
    const driver = new AmazonPageDriver();
    expect(driver.operations).toContain('marketplace.reviews');
    const candidates = [
      resolve(process.cwd(), 'tests/fixtures/marketplace/amazon/reviews.html'),
      resolve(process.cwd(), '../../tests/fixtures/marketplace/amazon/reviews.html'),
    ];
    const fixturePath = candidates.find((candidate) => existsSync(candidate));
    if (fixturePath === undefined) {
      throw new Error('Amazon reviews fixture is missing');
    }
    const html = readFileSync(fixturePath, 'utf8');
    const result = await driver.execute(
      {
        contractVersion: CONTRACT_VERSION,
        platform: 'amazon',
        operation: 'marketplace.reviews',
        input: { listingExternalId: 'B0AMZREV01' },
      },
      stubHost({
        'https://www.amazon.com/product-reviews/B0AMZREV01': doc(
          html,
          'https://www.amazon.com/product-reviews/B0AMZREV01',
        ),
      }),
    );
    expect(result.status === 'success' || result.status === 'partial').toBe(true);
  });
});
