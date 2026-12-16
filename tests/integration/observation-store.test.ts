import { runDataPipeline, type PipelineDeps } from '@openscout/data-engine';
import {
  EvidenceRepository,
  ListingRepository,
  MatchRepository,
  ObservationRepository,
  SellerRepository,
  type DatabaseHandle,
} from '@openscout/database';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createTestDatabase } from '../fixtures/database/seed.ts';

const T1 = '2026-12-01T00:00:00.000Z';
const T2 = '2026-12-07T00:00:00.000Z';
const T3 = '2026-12-08T00:00:00.000Z';

interface Harness {
  deps: PipelineDeps;
  listings: ListingRepository;
  observations: ObservationRepository;
  sellers: SellerRepository;
  matches: MatchRepository;
  chunks: Set<string>;
}

let handle: DatabaseHandle;
let harness: Harness;

beforeEach(() => {
  handle = createTestDatabase();
  const listings = new ListingRepository(handle.db);
  const observations = new ObservationRepository(handle.db);
  const evidence = new EvidenceRepository(handle.db);
  const sellers = new SellerRepository(handle.db);
  const matches = new MatchRepository(handle.db);
  const chunks = new Set<string>();

  harness = {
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
          const statement = handle.sqlite.prepare(
            `INSERT OR IGNORE INTO reviews
               (id, listing_id, external_id, rating, content, language, country, created_at, collected_at, evidence_id)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          );
          for (const input of inputs) {
            statement.run(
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
      sellers: {
        upsert: (input) => sellers.upsert(input),
        stats: (sellerId) => {
          const { listingCount, totalReviewCount, averageRating } =
            sellers.statsForSeller(sellerId);
          return averageRating === undefined
            ? { listingCount, totalReviewCount }
            : { listingCount, totalReviewCount, averageRating };
        },
        observe: (input) => sellers.observe(input),
      },
      matches: { insertMany: (inputs) => matches.insertMany(inputs) },
      matchCandidates: {
        findCandidates: (query) =>
          listings.findMatchCandidates(query).map((listing) => ({
            listingId: listing.id,
            platform: listing.platformId,
            externalId: listing.externalId,
            title: listing.title,
            ...(listing.category === undefined ? {} : { category: listing.category }),
            attributes: listing.attributes,
          })),
      },
      chunks: { has: (id) => chunks.has(id), save: (input) => chunks.add(input.id) },
      unitOfWork: {
        run: <T>(work: () => T): T => handle.sqlite.transaction(work)() as T,
      },
      sourceId: 'etsy',
      sourceType: 'marketplace',
    },
    listings,
    observations,
    sellers,
    matches,
    chunks,
  };
});

afterEach(() => {
  handle.close();
});

function rawItem(overrides: Record<string, unknown> = {}) {
  return {
    platform: 'etsy',
    externalId: 'etsy-listing-1001',
    title: 'Botanical Wall Art Print Set',
    url: 'https://www.etsy.com/listing/1001',
    price: 20,
    currency: 'USD',
    rating: 4.8,
    reviewCount: 120,
    seller: { externalId: 'etsy-shop-1001', name: 'Botanical Studio' },
    images: ['https://images.example.com/etsy/1001.jpg'],
    category: 'art-prints',
    attributes: { material: 'paper', color: 'green' },
    ...overrides,
  };
}

function run(
  items: unknown[],
  collectedAt: string,
  chunkId: string,
  deps: PipelineDeps = harness.deps,
) {
  return runDataPipeline(
    {
      chunkId,
      collectedAt,
      items: items as never,
    },
    deps,
  );
}

describe('observation store', () => {
  it('appends one observation per listing and second without overwriting history', async () => {
    const first = await run([rawItem({ price: 20 })], T1, 'chunk-1');
    const second = await run([rawItem({ price: 25 })], T2, 'chunk-2');
    const replay = await run([rawItem({ price: 30 })], T2, 'chunk-3');

    expect(first.counts.observations).toBe(1);
    expect(second.counts.observations).toBe(1);
    // Replay at the same second is deduplicated by the observation store.
    expect(replay.counts.observations).toBe(0);

    const listing = harness.listings.findByPlatformExternalId('etsy', 'etsy-listing-1001');
    expect(listing).toBeDefined();
    if (listing === undefined) {
      return;
    }

    const history = harness.observations.listByListing(listing.id);
    expect(history).toHaveLength(2);
    expect(history.map((entry) => entry.price)).toEqual([20, 25]);
    expect(history[0]?.observedAt).toBe(T1);
    expect(history[1]?.observedAt).toBe(T2);
    expect(history[0]?.reviewCount).toBe(120);
    expect(history[0]?.rating).toBe(4.8);
    expect(history[0]?.evidenceId).toBeDefined();

    // The latest collection updates the listing snapshot but not the history.
    expect(harness.listings.findById(listing.id)?.price).toBe(30);
    expect(harness.observations.latestForListing(listing.id)?.price).toBe(25);
  });

  it('deduplicates sellers and writes repository-wide seller history', async () => {
    await run([rawItem({ seller: { externalId: 'etsy-shop-1001', name: 'Studio A' } })], T1, 'c1');

    await runDataPipeline(
      {
        chunkId: 'c2',
        collectedAt: T2,
        items: [rawItem({ seller: { externalId: 'etsy-shop-1001', name: 'Studio B' } })],
        reviews: [
          {
            listingExternalId: 'etsy-listing-1001',
            externalId: 'review-1',
            rating: 5,
            content: 'Nice print',
            createdAt: T2,
          },
        ],
      },
      harness.deps,
    );
    await runDataPipeline(
      {
        chunkId: 'c3',
        collectedAt: T3,
        items: [rawItem({ seller: { externalId: 'etsy-shop-1001', name: 'Studio C' } })],
        reviews: [
          {
            listingExternalId: 'etsy-listing-1001',
            externalId: 'review-2',
            rating: 4,
            content: 'Still nice',
            createdAt: T3,
          },
        ],
      },
      harness.deps,
    );

    expect(harness.sellers.list()).toHaveLength(1);
    const seller = harness.sellers.findByPlatformExternalId('etsy', 'etsy-shop-1001');
    expect(seller).toMatchObject({ name: 'Studio C' });

    const listing = harness.listings.findByPlatformExternalId('etsy', 'etsy-listing-1001');
    expect(listing?.sellerId).toBe(seller?.id);

    if (seller === undefined) {
      return;
    }
    expect(harness.sellers.statsForSeller(seller.id)).toMatchObject({
      listingCount: 1,
      totalReviewCount: 2,
      averageRating: 4.5,
    });

    const history = harness.sellers.listObservations(seller.id);
    expect(history).toHaveLength(2);
    expect(history.at(-1)).toMatchObject({
      listingCount: 1,
      totalReviewCount: 2,
      averageRating: 4.5,
    });
  });

  it('proposes matches across collection runs using the candidate port', async () => {
    await run(
      [
        rawItem({
          platform: 'etsy',
          externalId: 'etsy-1',
          title: 'Botanical Wall Art Print Poster Set',
          attributes: { category: 'art-prints', material: 'paper', color: 'green' },
        }),
      ],
      T1,
      'cross-1',
    );

    expect(harness.matches.listPending()).toHaveLength(0);

    const result = await run(
      [
        rawItem({
          platform: 'temu',
          externalId: 'temu-1',
          title: 'Botanical Wall Art Print Poster',
          url: 'https://www.temu.com/goods.html?id=1',
          attributes: { category: 'art-prints', material: 'paper', color: 'green' },
        }),
      ],
      T2,
      'cross-2',
    );

    expect(result.matches.length).toBe(1);
    expect(harness.matches.listPending()).toHaveLength(1);

    const proposal = harness.matches.listPending()[0];
    expect(proposal).toMatchObject({ matchType: 'similar_product' });
    const byId = (left: string | undefined, right: string | undefined) =>
      String(left).localeCompare(String(right));
    expect([proposal?.sourceListingId, proposal?.targetListingId].sort(byId)).toEqual(
      [
        harness.listings.findByPlatformExternalId('etsy', 'etsy-1')?.id,
        harness.listings.findByPlatformExternalId('temu', 'temu-1')?.id,
      ].sort(byId),
    );
  });

  it('keeps one proposal when the same pair is collected in reverse order', async () => {
    const etsy = rawItem({
      platform: 'etsy',
      externalId: 'etsy-1',
      title: 'Botanical Wall Art Print Poster Set',
      attributes: { category: 'art-prints', material: 'paper', color: 'green' },
    });
    const temu = rawItem({
      platform: 'temu',
      externalId: 'temu-1',
      title: 'Botanical Wall Art Print Poster',
      url: 'https://www.temu.com/goods.html?id=1',
      attributes: { category: 'art-prints', material: 'paper', color: 'green' },
    });

    await run([etsy, temu], T1, 'reverse-1');
    expect(harness.matches.listPending()).toHaveLength(1);

    await run([temu, etsy], T2, 'reverse-2');

    expect(harness.matches.listPending()).toHaveLength(1);
  });

  it('does not create a seller when the platform identity is blank', async () => {
    const result = await run(
      [rawItem({ seller: { externalId: '   ', name: 'Anonymous' } })],
      T1,
      'blank-seller',
    );

    expect(harness.sellers.list()).toHaveLength(0);
    expect(result.listings).toHaveLength(1);
    expect(result.warnings).toEqual([]);
  });

  it('rolls back all writes when a later port fails, then succeeds on retry', async () => {
    const failing: PipelineDeps = {
      ...harness.deps,
      evidence: {
        insertMany: () => {
          throw new Error('evidence write failed');
        },
      },
    };

    await expect(run([rawItem()], T1, 'retry-1', failing)).rejects.toThrow('evidence write failed');

    expect(harness.listings.findByPlatformExternalId('etsy', 'etsy-listing-1001')).toBeUndefined();
    expect(harness.sellers.list()).toHaveLength(0);
    expect(harness.chunks.size).toBe(0);
    expect(harness.matches.listPending()).toHaveLength(0);

    await run([rawItem()], T1, 'retry-1');

    const listing = harness.listings.findByPlatformExternalId('etsy', 'etsy-listing-1001');
    expect(listing).toBeDefined();
    expect(harness.chunks.has('retry-1')).toBe(true);
    if (listing !== undefined) {
      expect(harness.observations.listByListing(listing.id)).toHaveLength(1);
    }
  });
});
