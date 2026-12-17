import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { NormalizedReview } from '@openscout/contracts';
import {
  runDataPipeline,
  type PipelineDeps,
  type PipelineRawInput,
  type PipelineRawReview,
} from '@openscout/data-engine';
import {
  EvidenceRepository,
  ListingRepository,
  ObservationRepository,
  type DatabaseHandle,
} from '@openscout/database';
import { JSDOM } from 'jsdom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { EtsyAdapter } from '../../apps/extension/src/platforms/etsy/adapter.ts';
import { TemuAdapter } from '../../apps/extension/src/platforms/temu/adapter.ts';
import { createTestDatabase } from '../fixtures/database/seed.ts';

/**
 * Adapter -> pipeline -> SQLite integration.
 *
 * The extension adapters read captured marketplace HTML, the real data-engine
 * pipeline normalizes/deduplicates/generates evidence, and repository ports
 * write into a migrated in-memory database. This covers the contract between
 * collection, normalization and persistence without a browser or network.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE_ROOT = join(HERE, '..', 'fixtures', 'marketplace');
const COLLECTED_AT = '2026-12-08T00:00:00.000Z';

const ETSY_SEARCH_URL = 'https://www.etsy.com/search?q=wall+art+print';
const ETSY_LISTING_URL = 'https://www.etsy.com/listing/8123456001/botanical-wall-art-print';
const ETSY_REVIEWS_URL = `${ETSY_LISTING_URL}/reviews`;

const TEMU_SEARCH_URL = 'https://www.temu.com/search_result.html?search_key=ceramic+mug';
const TEMU_PRODUCT_URL = 'https://www.temu.com/goods/601099500002.html';
const TEMU_REVIEWS_URL = 'https://www.temu.com/reviews/601099500002.html';

function fixtureDocument(platform: 'etsy' | 'temu', file: string, url: string): Document {
  return new JSDOM(readFileSync(join(FIXTURE_ROOT, platform, file), 'utf8'), { url }).window
    .document;
}

function toRawReview(review: NormalizedReview): PipelineRawReview {
  return {
    listingExternalId: review.listingId,
    externalId: review.externalId,
    rating: review.rating,
    content: review.content,
    ...(review.language === undefined ? {} : { language: review.language }),
    ...(review.country === undefined ? {} : { country: review.country }),
    createdAt: review.createdAt,
  };
}

interface Harness {
  handle: DatabaseHandle;
  deps: PipelineDeps;
  listings: ListingRepository;
  observations: ObservationRepository;
  evidence: EvidenceRepository;
}

function createHarness(): Harness {
  const handle = createTestDatabase();
  const listings = new ListingRepository(handle.db);
  const observations = new ObservationRepository(handle.db);
  const evidence = new EvidenceRepository(handle.db);
  const chunks = new Set<string>();

  const insertReview = handle.sqlite.prepare(
    `INSERT OR IGNORE INTO reviews
       (id, listing_id, external_id, rating, content, language, country, created_at, collected_at, evidence_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  return {
    handle,
    listings,
    observations,
    evidence,
    deps: {
      listings: {
        upsert: (input) => listings.upsert(input),
        findByPlatformExternalId: (platform, externalId) =>
          listings.findByPlatformExternalId(platform, externalId),
      },
      observations: {
        insert: (input) => observations.insert(input),
        insertOrIgnore: (input) => observations.insertOrIgnore(input),
      },
      evidence: { insertMany: (inputs) => evidence.insertMany(inputs) },
      reviews: {
        insertMany: (inputs) => {
          for (const input of inputs) {
            insertReview.run(
              input.id,
              input.listingId,
              input.externalId,
              input.rating,
              input.content,
              input.language ?? null,
              input.country ?? null,
              input.createdAt,
              input.collectedAt,
              null,
            );
          }
        },
      },
      chunks: {
        has: (id) => chunks.has(id),
        save: (input) => {
          chunks.add(input.id);
        },
      },
      unitOfWork: {
        run: <T>(work: () => T): T => handle.sqlite.transaction(work)() as T,
      },
      sourceType: 'marketplace',
    },
  };
}

function countRows(handle: DatabaseHandle, table: string): number {
  const row = handle.sqlite.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as
    | { count: number }
    | undefined;
  return row?.count ?? 0;
}

function run(
  harness: Harness,
  input: Omit<PipelineRawInput, 'collectedAt'>,
): ReturnType<typeof runDataPipeline> {
  return runDataPipeline(
    {
      ...input,
      collectedAt: COLLECTED_AT,
    },
    harness.deps,
  );
}

let harness: Harness;

beforeEach(() => {
  harness = createHarness();
});

afterEach(() => {
  harness.handle.close();
});

describe('adapter to database pipeline', () => {
  it('persists Etsy search and review fixtures into listings, observations, reviews and evidence', async () => {
    const adapter = new EtsyAdapter();
    const search = await adapter.extractSearchResults(
      fixtureDocument('etsy', 'search.html', ETSY_SEARCH_URL),
    );
    const reviews = await adapter.extractReviews(
      fixtureDocument('etsy', 'reviews.html', ETSY_REVIEWS_URL),
    );

    expect(search.data).toHaveLength(6);
    expect(reviews.data).toHaveLength(5);

    const result = await run(harness, {
      chunkId: 'etsy-fixture-search',
      sourceId: 'etsy',
      items: search.data as never,
      reviews: reviews.data.map(toRawReview),
    });

    expect(result.skipped).toBe(false);
    expect(result.counts).toMatchObject({
      listings: 6,
      observations: 6,
      reviews: 5,
    });
    expect(result.counts.evidence).toBeGreaterThan(0);
    expect(result.warnings).toEqual([]);

    const listing = harness.listings.findByPlatformExternalId('etsy', '8123456001');
    expect(listing).toMatchObject({
      platformId: 'etsy',
      externalId: '8123456001',
      title: 'Botanical Wall Art Print',
      url: 'https://www.etsy.com/listing/8123456001',
      price: 24,
      currency: 'USD',
    });

    if (listing === undefined) {
      return;
    }

    const history = harness.observations.listByListing(listing.id);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      listingId: listing.id,
      observedAt: COLLECTED_AT,
      price: 24,
      currency: 'USD',
      rating: 4.9,
      reviewCount: 1284,
      sourceId: 'etsy',
    });
    expect(history[0]?.evidenceId).toBeDefined();

    const storedReviews = harness.handle.sqlite
      .prepare(
        `SELECT external_id, rating, content, collected_at
           FROM reviews
          WHERE listing_id = ?
          ORDER BY external_id`,
      )
      .all(listing.id) as Array<{
      external_id: string;
      rating: number;
      content: string;
      collected_at: string;
    }>;

    expect(storedReviews).toHaveLength(5);
    expect(storedReviews[0]).toMatchObject({
      external_id: 'review-9001',
      rating: 5,
      collected_at: COLLECTED_AT,
    });
    expect(storedReviews[0]?.content).toContain('colors are even richer');

    const evidence = harness.evidence.listBySource('marketplace', 'etsy');
    expect(evidence).toHaveLength(result.counts.evidence);
    expect(evidence.every((entry) => entry.sourceId === 'etsy')).toBe(true);
    expect(evidence.some((entry) => entry.fieldPath === 'price')).toBe(true);
    expect(evidence.some((entry) => entry.fieldPath === 'seller')).toBe(true);
    expect(evidence.every((entry) => entry.sourceUrl?.includes('etsy.com'))).toBe(true);

    expect(countRows(harness.handle, 'platform_listings')).toBe(6);
    expect(countRows(harness.handle, 'listing_observations')).toBe(6);
    expect(countRows(harness.handle, 'reviews')).toBe(5);
    expect(countRows(harness.handle, 'evidence')).toBe(result.counts.evidence);
  });

  it('persists Temu search, product detail and review fixtures with the same pipeline', async () => {
    const adapter = new TemuAdapter();
    const search = await adapter.extractSearchResults(
      fixtureDocument('temu', 'search.html', TEMU_SEARCH_URL),
    );
    const product = await adapter.extractListingDetail(
      fixtureDocument('temu', 'product.html', TEMU_PRODUCT_URL),
    );
    const reviews = await adapter.extractReviews(
      fixtureDocument('temu', 'reviews.html', TEMU_REVIEWS_URL),
    );

    expect(search.data).toHaveLength(6);
    expect(product.data).toHaveLength(1);
    expect(reviews.data).toHaveLength(3);

    const result = await run(harness, {
      chunkId: 'temu-fixture-search',
      sourceId: 'temu',
      items: [...search.data, ...product.data] as never,
      reviews: reviews.data.map(toRawReview),
    });

    expect(result.skipped).toBe(false);
    expect(result.counts).toMatchObject({
      listings: 7,
      observations: 7,
      reviews: 3,
    });
    expect(result.counts.evidence).toBeGreaterThan(0);

    const productListing = harness.listings.findByPlatformExternalId('temu', '601099500002');
    expect(productListing).toMatchObject({
      platformId: 'temu',
      externalId: '601099500002',
      title: 'Handmade Speckled Ceramic Mug, 12 oz',
      url: 'https://www.temu.com/goods/601099500002.html',
      price: 24.5,
      currency: 'USD',
    });

    if (productListing === undefined) {
      return;
    }

    const history = harness.observations.listByListing(productListing.id);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      observedAt: COLLECTED_AT,
      price: 24.5,
      currency: 'USD',
      rating: 4.6,
      reviewCount: 2341,
      sourceId: 'temu',
    });

    const storedReviews = harness.handle.sqlite
      .prepare(
        `SELECT external_id, rating, content, country, collected_at
           FROM reviews
          WHERE listing_id = ?
          ORDER BY external_id`,
      )
      .all(productListing.id) as Array<{
      external_id: string;
      rating: number;
      content: string;
      country: string | null;
      collected_at: string;
    }>;

    expect(storedReviews).toHaveLength(3);
    expect(storedReviews[0]).toMatchObject({
      external_id: 'rvw-1001',
      rating: 5,
      country: 'US',
      collected_at: COLLECTED_AT,
    });
    expect(storedReviews[0]?.content).toContain('glaze is beautiful');
    // The incomplete fixture review was skipped by the adapter, not invented.
    expect(storedReviews.some((review) => review.external_id === 'rvw-1004')).toBe(false);

    const evidence = harness.evidence.listBySource('marketplace', 'temu');
    expect(evidence).toHaveLength(result.counts.evidence);
    expect(evidence.every((entry) => entry.sourceId === 'temu')).toBe(true);
    expect(evidence.some((entry) => entry.fieldPath === 'price')).toBe(true);
    expect(evidence.every((entry) => entry.sourceUrl?.includes('temu.com'))).toBe(true);

    expect(countRows(harness.handle, 'platform_listings')).toBe(7);
    expect(countRows(harness.handle, 'listing_observations')).toBe(7);
    expect(countRows(harness.handle, 'reviews')).toBe(3);
    expect(countRows(harness.handle, 'evidence')).toBe(result.counts.evidence);
  });

  it('carries the page auth state into normalized sources and evidence metadata', async () => {
    const adapter = new EtsyAdapter();
    const search = await adapter.extractSearchResults(
      fixtureDocument('etsy', 'search.html', ETSY_SEARCH_URL),
    );
    const first = search.data[0];
    expect(first).toBeDefined();
    if (first === undefined) {
      return;
    }

    const result = await run(harness, {
      chunkId: 'etsy-auth-state',
      sourceId: 'etsy',
      items: [{ ...first, source: { ...first.source, authState: 'authenticated' } }] as never,
    });

    expect(result.counts.listings).toBe(1);
    expect(result.listings[0]?.source.authState).toBe('authenticated');

    const evidence = harness.evidence.listBySource('marketplace', 'etsy');
    expect(evidence.length).toBeGreaterThan(0);
    expect(evidence.every((entry) => entry.metadata.authState === 'authenticated')).toBe(true);
  });
});
