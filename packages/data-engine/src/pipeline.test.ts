import type { Evidence } from '@product-scout/contracts';
import { describe, expect, it, vi } from 'vitest';

import { deduplicateListings } from './deduplication/deduplicator.ts';
import { matchProducts } from './entity-resolution/product-matcher.ts';
import { generateEvidence } from './evidence/evidence-generator.ts';
import { normalizeListing, type AdapterListing } from './normalization/listing-normalizer.ts';
import {
  runDataPipeline,
  type PipelineDeps,
  type PipelineObservationInsert,
  type PipelineSellerUpsert,
} from './pipeline.ts';

const baseRaw: AdapterListing = {
  platform: 'etsy',
  externalId: 'p1',
  title: 'Botanical Wall Art Print',
  url: 'https://www.etsy.com/listing/p1',
  price: 24,
  currency: 'usd',
  rating: 4.8,
  reviewCount: 42,
  images: ['https://img.example.com/a.jpg'],
  attributes: { tags: ['botanical', 'poster'] },
  source: {
    sourceUrl: 'https://www.etsy.com/listing/p1',
    collectedAt: '2026-12-07T00:00:00.000Z',
    extractionMethod: 'dom',
  },
};

describe('deduplicateListings', () => {
  it('deduplicates by platform and external id while merging images', () => {
    const first = normalizeListing(baseRaw);
    const second = normalizeListing({
      ...baseRaw,
      title: 'Different title is ignored on merge',
      images: ['https://img.example.com/b.jpg'],
    });

    const result = deduplicateListings([first, second]);

    expect(result).toHaveLength(1);
    expect(result[0]?.title).toBe('Botanical Wall Art Print');
    expect(result[0]?.images).toEqual([
      'https://img.example.com/a.jpg',
      'https://img.example.com/b.jpg',
    ]);
  });

  it('merges records whose external id was synthesized', () => {
    const a = normalizeListing({ ...baseRaw, externalId: '' });
    const b = normalizeListing({ ...baseRaw, externalId: '   ' });

    // normalizeListing derives the same stable synthetic id for both records.
    expect(deduplicateListings([a, b])).toHaveLength(1);
  });
});

describe('matchProducts', () => {
  it('matches identical external ids as the same product', () => {
    const match = matchProducts(
      { listingId: 'l1', platform: 'etsy', externalId: 'p1', title: 'Botanical Wall Art' },
      { listingId: 'l2', platform: 'etsy', externalId: 'p1', title: 'Something else' },
    );

    expect(match?.matchType).toBe('same_product');
    expect(match?.confidence).toBe(1);
    expect(match?.sourceListingId).toBe('l1');
    expect(match?.targetListingId).toBe('l2');
  });

  it('does not treat platform-scoped ids as global identifiers', () => {
    expect(
      matchProducts(
        { listingId: 'l1', platform: 'etsy', externalId: '123', title: 'Ceramic mug' },
        { listingId: 'l2', platform: 'ebay', externalId: '123', title: 'Leather wallet' },
      ),
    ).toBeUndefined();
  });

  it('matches similar titles and consistent attributes above the thresholds', () => {
    const match = matchProducts(
      {
        listingId: 'l1',
        platform: 'etsy',
        externalId: 'a',
        title: 'Botanical Wall Art Print Poster',
        attributes: { material: 'paper', color: 'green', size: 'a3' },
      },
      {
        listingId: 'l2',
        platform: 'etsy',
        externalId: 'b',
        title: 'Botanical Wall Art Poster',
        attributes: { material: 'paper', color: 'green', size: 'a4' },
      },
    );

    expect(match?.matchType).toBe('similar_product');
    expect(match?.matchingMethod).toBe('text_similarity');
    expect(match?.confidence).toBeGreaterThanOrEqual(0.55);
  });

  it('does not match on title alone without the opt-in', () => {
    expect(
      matchProducts(
        { listingId: 'l1', platform: 'etsy', externalId: 'a', title: 'Botanical Wall Art Poster' },
        { listingId: 'l2', platform: 'etsy', externalId: 'b', title: 'Botanical Wall Art Print' },
      ),
    ).toBeUndefined();
  });

  it('returns undefined below the thresholds', () => {
    expect(
      matchProducts(
        { listingId: 'l1', platform: 'etsy', externalId: 'a', title: 'Ceramic mug' },
        { listingId: 'l2', platform: 'etsy', externalId: 'b', title: 'Leather wallet' },
      ),
    ).toBeUndefined();
  });
});

describe('generateEvidence', () => {
  it('keeps raw, normalized and methodology values per key field', () => {
    const evidence = generateEvidence({
      listing: normalizeListing(baseRaw),
      raw: baseRaw,
      collectedAt: '2026-12-07T00:00:00.000Z',
    });

    expect(evidence.map((entry) => entry.fieldPath)).toEqual(
      expect.arrayContaining(['title', 'url', 'price', 'rating', 'reviewCount']),
    );

    const price = evidence.find((entry) => entry.fieldPath === 'price');
    expect(price?.rawValue).toBe('24');
    expect(price?.normalizedValue).toBe('24 USD');
    expect(price?.methodology).toContain('price');
    expect(price?.sourceUrl).toBe('https://www.etsy.com/listing/p1');
  });
});

describe('runDataPipeline', () => {
  it('persists the task marketId on the listing upsert', async () => {
    const upsert = vi.fn((input) => ({ id: input.id, ...input }));
    const deps: PipelineDeps = {
      listings: { upsert },
      now: '2026-12-07T00:00:00.000Z',
      marketId: 'US',
    };
    await runDataPipeline(
      {
        chunkId: 'chunk-market',
        sourceId: 'etsy',
        collectedAt: '2026-12-07T00:00:00.000Z',
        items: [baseRaw],
      },
      deps,
    );
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(upsert.mock.calls[0]?.[0]).toMatchObject({ externalId: 'p1', marketId: 'US' });
  });

  it('normalizes, deduplicates and writes through injected ports once per chunk', async () => {
    const listings = new Map<string, { id: string }>();
    const observations: unknown[] = [];
    const reviews: unknown[] = [];
    const evidence: unknown[] = [];
    const chunks = new Set<string>();

    const deps: PipelineDeps = {
      listings: {
        upsert(input) {
          const key = `${input.platformId}:${input.externalId}`;
          const existing = listings.get(key);
          if (existing) {
            return existing;
          }
          const record = { id: input.id };
          listings.set(key, record);
          return record;
        },
      },
      observations: { insert: (input) => observations.push(input) },
      reviews: { insertMany: (inputs) => reviews.push(...inputs) },
      evidence: { insertMany: (inputs) => evidence.push(...inputs) },
      chunks: { has: (id) => chunks.has(id), save: (input) => chunks.add(input.id) },
      now: '2026-12-07T00:00:00.000Z',
    };

    const raw = {
      chunkId: 'chunk-1',
      sourceId: 'etsy',
      collectedAt: '2026-12-07T00:00:00.000Z',
      items: [baseRaw, { ...baseRaw, images: ['https://img.example.com/b.jpg'] }],
      reviews: [
        {
          listingExternalId: 'p1',
          externalId: 'review-1',
          rating: 5,
          content: 'Beautiful print',
          createdAt: '2026-12-06T00:00:00.000Z',
        },
      ],
    };

    const first = await runDataPipeline(raw, deps);

    expect(first.skipped).toBe(false);
    expect(first.listings).toHaveLength(1);
    expect(listings.size).toBe(1);
    expect(observations).toHaveLength(1);
    expect(reviews).toHaveLength(1);
    expect(evidence.length).toBeGreaterThan(0);
    expect(first.quality).toHaveLength(1);
    expect(first.quality[0]?.quality.completeness).toBe(1);
    expect(first.quality[0]?.quality.warnings).toContain('sales estimate unavailable');

    const second = await runDataPipeline(raw, deps);

    expect(second.skipped).toBe(true);
    expect(listings.size).toBe(1);
    expect(observations).toHaveLength(1);
    expect(reviews).toHaveLength(1);
  });

  it('synthesizes distinct external ids instead of collapsing blanks', async () => {
    const listings = new Map<string, { id: string }>();
    const observations: Array<{ id: string; listingId: string }> = [];
    const evidence: Evidence[] = [];

    const deps: PipelineDeps = {
      listings: {
        upsert(input) {
          const key = `${input.platformId}:${input.externalId}`;
          const existing = listings.get(key);
          if (existing) {
            return existing;
          }
          const record = { id: input.id };
          listings.set(key, record);
          return record;
        },
      },
      observations: {
        insert: (input) => observations.push({ id: input.id, listingId: input.listingId }),
      },
      evidence: {
        insertMany: (inputs) => evidence.push(...inputs),
      },
      now: '2026-12-07T00:00:00.000Z',
    };

    const result = await runDataPipeline(
      {
        items: [
          {
            ...baseRaw,
            externalId: '  ',
            title: '  Botanical   Wall Art ',
            price: 'Free shipping',
          },
          {
            ...baseRaw,
            externalId: '',
            title: 'Geometric Wall Art',
            url: 'https://www.etsy.com/listing/other',
          },
        ],
      },
      deps,
    );

    expect(result.listings).toHaveLength(2);
    const externalIds = result.listings.map((listing) => listing.externalId);
    expect(new Set(externalIds).size).toBe(2);
    expect(externalIds.every((id) => id.startsWith('synth-'))).toBe(true);
    expect(observations).toHaveLength(2);
    expect(observations[0]?.id).not.toBe(observations[1]?.id);
    expect(result.quality[0]?.quality.completeness).toBeCloseTo(2 / 3);

    // Raw evidence must follow the synthesized identity, not the blank id.
    const rawTitle = evidence.find(
      (entry) =>
        entry.fieldPath === 'title' && entry.metadata.externalId === result.listings[0]?.externalId,
    );
    expect(rawTitle?.rawValue).toBe('  Botanical   Wall Art ');
  });

  it('persists a seller-detail-only batch without writing a listing', async () => {
    const sellerUpserts: PipelineSellerUpsert[] = [];
    const listingUpserts: unknown[] = [];
    const deps: PipelineDeps = {
      listings: {
        upsert: (input) => {
          listingUpserts.push(input);
          return { id: input.id };
        },
      },
      sellers: {
        upsert: (input) => {
          sellerUpserts.push(input);
          return { id: input.id };
        },
      },
      now: '2026-12-07T00:00:00.000Z',
    };

    const result = await runDataPipeline(
      {
        items: [],
        sellers: [
          {
            id: 'etsy:seller:FernAndInkStudio',
            platform: 'etsy',
            externalId: 'FernAndInkStudio',
            name: 'Fern & Ink Studio',
            country: 'United States',
            shopUrl: 'https://www.etsy.com/shop/FernAndInkStudio',
            listingCount: 128,
            rating: 4.9,
            metadata: { joined: '2019' },
          },
          // A duplicate record in the same chunk must not double-count.
          { platform: 'etsy', externalId: 'FernAndInkStudio', listingCount: 129 },
        ],
      },
      deps,
    );

    expect(result.counts.listings).toBe(0);
    expect(result.counts.sellers).toBe(1);
    expect(result.warnings).toEqual([]);
    expect(listingUpserts).toHaveLength(0);
    expect(sellerUpserts).toEqual([
      {
        id: 'etsy:seller:FernAndInkStudio',
        platform: 'etsy',
        externalId: 'FernAndInkStudio',
        name: 'Fern & Ink Studio',
        country: 'United States',
        shopUrl: 'https://www.etsy.com/shop/FernAndInkStudio',
        listingCount: 128,
        rating: 4.9,
        metadata: { joined: '2019', listingCount: 128, rating: 4.9 },
      },
    ]);
  });

  it('warns and skips malformed seller details instead of listing them', async () => {
    const sellerUpserts: PipelineSellerUpsert[] = [];
    const listingUpserts: unknown[] = [];
    const deps: PipelineDeps = {
      listings: {
        upsert: (input) => {
          listingUpserts.push(input);
          return { id: input.id };
        },
      },
      sellers: {
        upsert: (input) => {
          sellerUpserts.push(input);
          return { id: input.id };
        },
      },
      now: '2026-12-07T00:00:00.000Z',
    };

    const result = await runDataPipeline(
      {
        items: [],
        sellers: [
          { platform: 'etsy', externalId: 'BrokenShop', listingCount: -1 },
          { platform: 'etsy', externalId: '', name: 'No id' },
        ],
      },
      deps,
    );

    expect(result.counts.sellers).toBe(0);
    expect(result.counts.listings).toBe(0);
    expect(listingUpserts).toHaveLength(0);
    expect(sellerUpserts).toHaveLength(0);
    expect(result.warnings).toEqual([
      'seller detail skipped: invalid listingCount (etsy:BrokenShop)',
      'seller detail skipped: missing externalId (etsy:unknown)',
    ]);
  });

  it('deduplicates sellers and writes match proposals through injected ports', async () => {
    const sellersById = new Map<string, { id: string }>();
    const sellerObservations: unknown[] = [];
    const matches: unknown[] = [];

    const deps: PipelineDeps = {
      listings: { upsert: (input) => ({ id: input.id }) },
      sellers: {
        upsert: (input) => {
          const key = `${input.platform}:${input.externalId}`;
          const existing = sellersById.get(key);
          if (existing !== undefined) {
            return existing;
          }
          const record = { id: `seller-${sellersById.size + 1}` };
          sellersById.set(key, record);
          return record;
        },
        stats: () => ({ listingCount: 2, totalReviewCount: 10, averageRating: 4.6 }),
        observe: (observation) => sellerObservations.push(observation),
      },
      matches: { insertMany: (inputs) => matches.push(...inputs) },
      now: '2026-12-07T00:00:00.000Z',
    };

    const result = await runDataPipeline(
      {
        items: [
          {
            ...baseRaw,
            externalId: 'a',
            title: 'Botanical Wall Art Print Poster Set',
            seller: { externalId: 'shop-1', name: 'Studio' },
            attributes: { material: 'paper', color: 'green' },
          },
          {
            ...baseRaw,
            externalId: 'b',
            title: 'Botanical Wall Art Print Poster',
            url: 'https://www.etsy.com/listing/b',
            seller: { externalId: 'shop-1', name: 'Studio' },
            attributes: { material: 'paper', color: 'green' },
          },
        ],
      },
      deps,
    );

    expect(sellersById.size).toBe(1);
    expect(sellerObservations).toHaveLength(1);
    expect(sellerObservations[0]).toMatchObject({ listingCount: 2, averageRating: 4.6 });
    expect(matches).toHaveLength(1);
    expect(result.counts.matches).toBe(1);
    expect(result.matches[0]).toMatchObject({ matchType: 'similar_product' });
  });

  it('links a rating-only observation to its rating evidence', async () => {
    const observations: PipelineObservationInsert[] = [];
    const evidence: Evidence[] = [];
    const ratingOnly: AdapterListing = {
      platform: 'etsy',
      externalId: 'rating-only',
      title: 'Rated listing without price',
      url: 'https://www.etsy.com/listing/rating-only',
      rating: 4.6,
      source: {
        sourceUrl: 'https://www.etsy.com/listing/rating-only',
        collectedAt: '2026-12-07T00:00:00.000Z',
        extractionMethod: 'dom',
      },
    };
    const deps: PipelineDeps = {
      listings: { upsert: (input) => ({ id: input.id }) },
      observations: { insert: (input) => observations.push(input) },
      evidence: { insertMany: (inputs) => evidence.push(...inputs) },
      now: '2026-12-07T00:00:00.000Z',
    };

    const result = await runDataPipeline(
      {
        chunkId: 'chunk-rating-only',
        sourceId: 'etsy',
        collectedAt: '2026-12-07T00:00:00.000Z',
        items: [ratingOnly],
      },
      deps,
    );

    const ratingEvidence = evidence.find((entry) => entry.fieldPath === 'rating');
    expect(result.counts.observations).toBe(1);
    expect(observations).toHaveLength(1);
    expect(observations[0]?.price).toBeUndefined();
    expect(ratingEvidence).toBeDefined();
    expect(observations[0]?.evidenceId).toBe(ratingEvidence?.id);
    expect(observations[0]?.evidenceId).toMatch(/^evidence-/);
    expect(evidence.every((entry) => !('rankKind' in entry.metadata))).toBe(true);
  });

  it('persists rankKind metadata, rank and stable ids for search observations on replay', async () => {
    const stored = new Map<string, PipelineObservationInsert>();
    const evidence: Evidence[] = [];
    let duplicateInserts = 0;
    let listingRecord: { id: string } | undefined;
    const ranked: AdapterListing = {
      ...baseRaw,
      externalId: 'search-ranked',
      title: 'Ranked search listing',
      url: 'https://www.etsy.com/listing/search-ranked',
      searchPosition: 2,
      searchResultType: 'organic',
      rankKind: 'search_position',
    };
    const deps: PipelineDeps = {
      listings: {
        upsert: (input) => {
          listingRecord ??= { id: input.id };
          return listingRecord;
        },
        findByPlatformExternalId: () => listingRecord,
      },
      observations: {
        insert: (input) => {
          stored.set(input.id, input);
          return input;
        },
        insertOrIgnore: (input) => {
          if (stored.has(input.id)) {
            duplicateInserts += 1;
            return undefined;
          }
          stored.set(input.id, input);
          return input;
        },
      },
      evidence: { insertMany: (inputs) => evidence.push(...inputs) },
      now: '2026-12-07T00:00:00.000Z',
    };
    const raw = {
      sourceId: 'etsy',
      collectedAt: '2026-12-07T00:00:00.000Z',
      items: [ranked],
    };

    const first = await runDataPipeline(raw, deps);
    const firstEvidenceIds = evidence.map((entry) => entry.id);
    const second = await runDataPipeline(raw, deps);

    expect(first.counts.observations).toBe(1);
    expect(second.counts.observations).toBe(0);
    expect(duplicateInserts).toBe(1);
    expect(stored.size).toBe(1);
    expect(evidence.length).toBeGreaterThan(0);
    expect(evidence.every((entry) => entry.metadata.rankKind === 'search_position')).toBe(true);
    expect(evidence.slice(firstEvidenceIds.length).map((entry) => entry.id)).toEqual(
      firstEvidenceIds,
    );
    const observation = [...stored.values()][0];
    expect(observation).toMatchObject({ rank: 2 });
    expect(observation?.evidenceId).toMatch(/^evidence-/);
    const priceEvidence = evidence.find((entry) => entry.fieldPath === 'price');
    expect(observation?.evidenceId).toBe(priceEvidence?.id);
  });
});
