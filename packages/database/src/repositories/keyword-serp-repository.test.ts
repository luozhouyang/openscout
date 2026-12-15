import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDatabase } from '../client.ts';
import { KeywordRepository } from './keyword-repository.ts';
import { KeywordSerpRepository } from './keyword-serp-repository.ts';
import { ListingRepository } from './listing-repository.ts';
import { ProductRepository } from './product-repository.ts';

let handle: ReturnType<typeof createDatabase>;
let keywords: KeywordRepository;
let serp: KeywordSerpRepository;
let products: ProductRepository;
let listings: ListingRepository;

function createIds(prefix: string): () => string {
  let counter = 0;
  return () => {
    counter += 1;
    return `${prefix}-${counter}`;
  };
}

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  keywords = new KeywordRepository(handle.db);
  serp = new KeywordSerpRepository(handle.db, createIds('id'), () => '2026-12-06T00:00:00.000Z');
  products = new ProductRepository(handle.db);
  listings = new ListingRepository(handle.db);
});

afterEach(() => {
  handle.close();
});

function seedProduct(id: string, name: string) {
  return products.create({
    id,
    canonicalName: name,
    productType: 'unknown',
    status: 'provisional',
  });
}

function seedListing(id: string, productId: string, externalId: string) {
  return listings.upsert({
    id,
    productId,
    platformId: 'etsy',
    externalId,
    url: `https://www.etsy.com/listing/${externalId}`,
    title: `Listing ${externalId}`,
    imageUrls: [],
    attributes: {},
    firstSeenAt: '2026-12-01T00:00:00.000Z',
    lastSeenAt: '2026-12-05T00:00:00.000Z',
  });
}

describe('KeywordSerpRepository', () => {
  it('saves a snapshot with results and keeps results whose listing is absent', () => {
    const keyword = keywords.ensureKeyword('linen tote', 'US');
    seedProduct('product-1', 'Linen tote');
    seedListing('l1', 'product-1', '123');

    const saved = serp.saveSnapshot({
      keywordId: keyword.id,
      platformId: 'etsy',
      marketId: 'US',
      queryText: 'linen tote',
      observedAt: '2026-12-01T00:00:00.000Z',
      sourceTaskId: 'task-1',
      pageIndex: 0,
      evidenceId: 'ev-1',
      results: [
        {
          id: 'r-2',
          position: 2,
          resultType: 'organic',
          platform: 'etsy',
          listingExternalId: '999',
          title: 'Remote listing',
        },
        {
          id: 'r-1',
          position: 1,
          resultType: 'organic',
          listingId: 'l1',
          platform: 'etsy',
          listingExternalId: '123',
          title: 'Local listing',
          price: 20,
          currency: 'USD',
          rating: 4.8,
          reviewCount: 12,
          evidenceId: 'ev-1',
        },
      ],
    });

    expect(saved.resultCount).toBe(2);
    const snapshots = serp.listSnapshots(keyword.id);
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).toMatchObject({
      id: saved.snapshotId,
      keywordId: keyword.id,
      platformId: 'etsy',
      marketId: 'US',
      queryText: 'linen tote',
      observedAt: '2026-12-01T00:00:00.000Z',
      sourceTaskId: 'task-1',
      pageIndex: 0,
      evidenceId: 'ev-1',
    });
    expect(snapshots[0]?.results.map((result) => result.position)).toEqual([1, 2]);
    expect(snapshots[0]?.results[0]).toMatchObject({
      listingId: 'l1',
      platform: 'etsy',
      listingExternalId: '123',
      price: 20,
      currency: 'USD',
      rating: 4.8,
      reviewCount: 12,
    });
    expect(snapshots[0]?.results[1]?.listingId).toBeUndefined();
  });

  it('aggregates product ranks, observed keywords and keyword summaries', () => {
    const keyword = keywords.ensureKeyword('linen tote', 'US');
    const other = keywords.ensureKeyword('ceramic mug', 'US');
    seedProduct('product-1', 'Linen tote');
    seedProduct('product-2', 'Gift set');
    seedListing('l1', 'product-1', '123');
    seedListing('l2', 'product-2', '456');

    serp.saveSnapshot({
      keywordId: keyword.id,
      platformId: 'etsy',
      marketId: 'US',
      queryText: 'linen tote',
      observedAt: '2026-12-01T00:00:00.000Z',
      evidenceId: 'ev-1',
      results: [
        {
          position: 1,
          resultType: 'organic',
          listingId: 'l1',
          platform: 'etsy',
          listingExternalId: '123',
        },
        {
          position: 2,
          resultType: 'organic',
          platform: 'etsy',
          listingExternalId: '999',
        },
        {
          position: 3,
          resultType: 'sponsored',
          listingId: 'l2',
          platform: 'etsy',
          listingExternalId: '456',
        },
      ],
    });
    serp.saveSnapshot({
      keywordId: keyword.id,
      platformId: 'etsy',
      marketId: 'US',
      queryText: 'linen tote',
      observedAt: '2026-12-05T00:00:00.000Z',
      evidenceId: 'ev-2',
      results: [
        {
          position: 1,
          resultType: 'sponsored',
          listingId: 'l2',
          platform: 'etsy',
          listingExternalId: '456',
        },
        {
          position: 2,
          resultType: 'organic',
          listingId: 'l1',
          platform: 'etsy',
          listingExternalId: '123',
        },
      ],
    });

    const ranks = new Map(
      serp.listProductsForKeyword(keyword.id).map((row) => [row.productId, row]),
    );
    expect(ranks.get('product-1')).toEqual({
      productId: 'product-1',
      productName: 'Linen tote',
      bestRank: 1,
      latestRank: 2,
      appearances: 2,
      sponsoredAppearances: 0,
      lastSeenAt: '2026-12-05T00:00:00.000Z',
      platforms: ['etsy'],
    });
    expect(ranks.get('product-2')).toMatchObject({
      bestRank: 1,
      latestRank: 1,
      appearances: 2,
      sponsoredAppearances: 2,
    });

    expect(serp.listObservedForProduct('product-1')).toEqual([
      {
        keywordId: keyword.id,
        term: 'linen tote',
        marketId: 'US',
        bestRank: 1,
        latestRank: 2,
        appearances: 2,
        sponsoredAppearances: 0,
        lastSeenAt: '2026-12-05T00:00:00.000Z',
        platforms: ['etsy'],
        latestEvidenceId: 'ev-2',
      },
    ]);

    const page = serp.listKeywordSummaries({ limit: 50, offset: 0 });
    expect(page.total).toBe(2);
    expect(page.items).toEqual([
      {
        id: keyword.id,
        term: 'linen tote',
        normalizedTerm: 'linen tote',
        marketId: 'US',
        snapshotCount: 2,
        resultCount: 5,
        productCount: 2,
        latestObservedAt: '2026-12-05T00:00:00.000Z',
        platforms: ['etsy'],
        bestRank: 1,
      },
      {
        id: other.id,
        term: 'ceramic mug',
        normalizedTerm: 'ceramic mug',
        marketId: 'US',
        snapshotCount: 0,
        resultCount: 0,
        productCount: 0,
        platforms: [],
      },
    ]);
  });

  it('filters keyword summaries by query, market and platform with pagination', () => {
    const observed = keywords.ensureKeyword('linen tote', 'US');
    const unobserved = keywords.ensureKeyword('ceramic mug', 'US');
    const gb = keywords.ensureKeyword('garden stake', 'GB');
    serp.saveSnapshot({
      keywordId: observed.id,
      platformId: 'etsy',
      marketId: 'US',
      queryText: 'linen tote',
      observedAt: '2026-12-05T00:00:00.000Z',
      results: [{ position: 1, resultType: 'organic', platform: 'etsy', listingExternalId: '1' }],
    });

    expect(
      serp.listKeywordSummaries({ query: 'linen', marketId: 'US', limit: 10, offset: 0 }).items,
    ).toHaveLength(1);
    expect(
      serp
        .listKeywordSummaries({ query: 'mug', marketId: 'US', limit: 10, offset: 0 })
        .items.map((item) => item.id),
    ).toEqual([unobserved.id]);
    expect(
      serp
        .listKeywordSummaries({ marketId: 'GB', limit: 10, offset: 0 })
        .items.map((item) => item.id),
    ).toEqual([gb.id]);
    expect(
      serp
        .listKeywordSummaries({ platformId: 'etsy', limit: 10, offset: 0 })
        .items.map((item) => item.id),
    ).toEqual([observed.id]);

    const secondPage = serp.listKeywordSummaries({ limit: 1, offset: 1 });
    expect(secondPage.total).toBe(3);
    expect(secondPage.items).toHaveLength(1);
    expect(secondPage.items[0]?.id).not.toBe(observed.id);
  });
});
