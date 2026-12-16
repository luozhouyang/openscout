import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { Evidence, ListingObservation } from '@openscout/contracts';
import {
  createDatabase,
  EvidenceRepository,
  ListingRepository,
  ObservationRepository,
  PlatformRepository,
  type DatabaseHandle,
  type EvidenceInput,
  type ListingObservationInput,
  type ListingRecord,
  type PlatformRecord,
} from '@openscout/database';

import { FIXTURE_IDS } from '../ids.ts';
import { FIXED_NOW, fixedDaysAgo, fixedHoursAgo } from '../time.ts';

/**
 * `packages/database/src/migrations` resolved from this module instead of
 * `process.cwd()` so fixtures work from root, package and workspace test runs.
 */
export const TEST_MIGRATIONS_FOLDER = fileURLToPath(
  new URL('../../../packages/database/src/migrations', import.meta.url),
);

export interface CreateTestDatabaseOptions {
  /** Run the Drizzle migrations. Defaults to `true`. */
  runMigrations?: boolean;
  /** Override the migrations folder, mainly for migration tests. */
  migrationsFolder?: string;
}

/** Open a migrated in-memory SQLite database for a single test. */
export function createTestDatabase(options: CreateTestDatabaseOptions = {}): DatabaseHandle {
  const migrationsFolder = options.migrationsFolder ?? TEST_MIGRATIONS_FOLDER;

  if (!existsSync(migrationsFolder)) {
    throw new Error(
      `Test database migrations folder does not exist: ${migrationsFolder}. ` +
        'Run the command from the repository or check packages/database.',
    );
  }

  return createDatabase({
    path: ':memory:',
    runMigrations: options.runMigrations ?? true,
    migrationsFolder,
  });
}

export interface SeededSeller {
  id: string;
  platform: string;
  externalId: string;
  name: string;
}

export interface SeededReview {
  id: string;
  listingId: string;
  externalId: string;
  rating: number;
  content: string;
}

export interface SeededKeyword {
  id: string;
  term: string;
  normalizedTerm: string;
}

export interface MarketplaceFixtureCounts {
  platforms: number;
  sellers: number;
  listings: number;
  observations: number;
  reviews: number;
  keywords: number;
  evidence: number;
}

export interface MarketplaceFixture {
  ids: typeof FIXTURE_IDS;
  now: string;
  platforms: {
    etsy: PlatformRecord;
    temu: PlatformRecord;
  };
  sellers: {
    etsyBotanical: SeededSeller;
    temuHome: SeededSeller;
  };
  listings: {
    botanicalPrint: ListingRecord;
    lineArtPoster: ListingRecord;
    deskOrganizer: ListingRecord;
  };
  observations: {
    initial: ListingObservation;
    latest: ListingObservation;
  };
  reviews: {
    botanicalPrint: SeededReview;
    lineArtPoster: SeededReview;
  };
  keyword: SeededKeyword;
  evidence: Evidence[];
  counts: MarketplaceFixtureCounts;
}

const SELLERS = {
  etsyBotanical: {
    id: FIXTURE_IDS.sellerEtsyBotanical,
    platform: 'etsy',
    externalId: 'etsy-shop-1001',
    name: 'Botanical Studio',
  },
  temuHome: {
    id: FIXTURE_IDS.sellerTemuHome,
    platform: 'temu',
    externalId: 'temu-seller-2001',
    name: 'Temu Home Essentials',
  },
} satisfies Record<string, SeededSeller>;

const REVIEWS = {
  botanicalPrint: {
    id: FIXTURE_IDS.reviewEtsyBotanicalPrint,
    listingId: FIXTURE_IDS.listingEtsyBotanicalPrint,
    externalId: 'etsy-review-5001',
    rating: 5,
    content: 'Beautiful botanical print, exactly as pictured.',
  },
  lineArtPoster: {
    id: FIXTURE_IDS.reviewEtsyLineArtPoster,
    listingId: FIXTURE_IDS.listingEtsyLineArtPoster,
    externalId: 'etsy-review-5002',
    rating: 4,
    content: 'Lovely line art, shipping took a little longer than expected.',
  },
} satisfies Record<string, SeededReview>;

const KEYWORD = {
  id: FIXTURE_IDS.keywordBotanicalWallArt,
  term: 'botanical wall art',
  normalizedTerm: 'botanical wall art',
} satisfies SeededKeyword;

/** Evidence supporting the seeded platform/listing/review data. */
const EVIDENCE_INPUTS: EvidenceInput[] = [
  {
    id: FIXTURE_IDS.evidenceListingEtsyBotanicalPrint,
    sourceType: 'marketplace',
    sourceId: 'etsy',
    sourceUrl: 'https://www.etsy.com/listing/1001',
    observedAt: FIXED_NOW,
    collectedAt: FIXED_NOW,
    fieldPath: 'price',
    rawValue: '$24.50',
    normalizedValue: '24.50',
    methodology: 'fixture',
    confidence: 0.95,
    metadata: { connector: 'etsy', kind: 'listing' },
  },
  {
    id: FIXTURE_IDS.evidenceReviewEtsyBotanicalPrint,
    sourceType: 'marketplace',
    sourceId: 'etsy',
    sourceUrl: 'https://www.etsy.com/listing/1001#reviews',
    observedAt: FIXED_NOW,
    collectedAt: FIXED_NOW,
    fieldPath: 'reviews[0].rating',
    rawValue: '5',
    normalizedValue: '5',
    methodology: 'fixture',
    confidence: 0.9,
    metadata: { connector: 'etsy', kind: 'review' },
  },
  {
    id: FIXTURE_IDS.evidenceListingTemuDeskOrganizer,
    sourceType: 'marketplace',
    sourceId: 'temu',
    sourceUrl: 'https://www.temu.com/goods.html?goods_id=2001',
    observedAt: FIXED_NOW,
    collectedAt: FIXED_NOW,
    fieldPath: 'price',
    rawValue: '$12.99',
    normalizedValue: '12.99',
    methodology: 'fixture',
    confidence: 0.85,
    metadata: { connector: 'temu', kind: 'listing' },
  },
];

/**
 * Seed deterministic Etsy/Temu marketplace data.
 *
 * The fixture is safe to call more than once on the same database: all inserts
 * use stable ids and conflict-tolerant upserts/ignores.
 */
export function seedMarketplaceFixture(handle: DatabaseHandle): MarketplaceFixture {
  const platforms = new PlatformRepository(handle.db);
  const listings = new ListingRepository(handle.db);
  const observations = new ObservationRepository(handle.db);
  const evidenceRepository = new EvidenceRepository(handle.db);

  const insertSeller = handle.sqlite.prepare(
    `INSERT INTO sellers
       (id, platform, external_id, name, country, shop_url, metadata_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT DO NOTHING`,
  );
  const insertReview = handle.sqlite.prepare(
    `INSERT INTO reviews
       (id, listing_id, external_id, rating, content, language, country, created_at, collected_at, evidence_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT DO NOTHING`,
  );
  const insertKeyword = handle.sqlite.prepare(
    `INSERT INTO keywords (id, term, normalized_term, market_id, created_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT DO NOTHING`,
  );
  const findObservation = handle.sqlite.prepare(
    'SELECT 1 AS found FROM listing_observations WHERE id = ?',
  );

  const insertObservationIfMissing = (input: ListingObservationInput): ListingObservation => {
    if (findObservation.get(input.id) !== undefined) {
      const existing = observations
        .listByListing(input.listingId)
        .find((observation) => observation.id === input.id);
      if (existing !== undefined) {
        return existing;
      }
    }
    return observations.insert(input);
  };

  const run = handle.sqlite.transaction(() => {
    const etsy = platforms.upsert({
      id: FIXTURE_IDS.platformEtsy,
      name: 'etsy',
      displayName: 'Etsy',
      enabled: true,
      createdAt: FIXED_NOW,
    });
    const temu = platforms.upsert({
      id: FIXTURE_IDS.platformTemu,
      name: 'temu',
      displayName: 'Temu',
      enabled: true,
      createdAt: FIXED_NOW,
    });

    for (const seller of Object.values(SELLERS)) {
      insertSeller.run(
        seller.id,
        seller.platform,
        seller.externalId,
        seller.name,
        seller.platform === 'etsy' ? 'US' : 'CN',
        seller.platform === 'etsy'
          ? 'https://www.etsy.com/shop/BotanicalStudio'
          : 'https://www.temu.com/store/2001',
        '{}',
        FIXED_NOW,
        FIXED_NOW,
      );
    }

    const botanicalPrint = listings.upsert({
      id: FIXTURE_IDS.listingEtsyBotanicalPrint,
      platformId: etsy.id,
      externalId: 'etsy-listing-1001',
      url: 'https://www.etsy.com/listing/1001',
      title: 'Botanical Wall Art Print Set',
      description: 'Set of three printable botanical posters for a gallery wall.',
      price: 24.5,
      currency: 'USD',
      sellerId: SELLERS.etsyBotanical.id,
      category: 'art-prints',
      imageUrls: ['https://images.example.com/etsy/listing-1001.jpg'],
      attributes: { digital: true, pieceCount: 3 },
      firstSeenAt: fixedDaysAgo(7),
      lastSeenAt: FIXED_NOW,
    });
    const lineArtPoster = listings.upsert({
      id: FIXTURE_IDS.listingEtsyLineArtPoster,
      platformId: etsy.id,
      externalId: 'etsy-listing-1002',
      url: 'https://www.etsy.com/listing/1002',
      title: 'Minimalist Line Art Poster',
      description: 'Single-line abstract poster in black and white.',
      price: 18,
      currency: 'USD',
      sellerId: SELLERS.etsyBotanical.id,
      category: 'art-prints',
      imageUrls: ['https://images.example.com/etsy/listing-1002.jpg'],
      attributes: { digital: true, pieceCount: 1 },
      firstSeenAt: fixedDaysAgo(7),
      lastSeenAt: FIXED_NOW,
    });
    const deskOrganizer = listings.upsert({
      id: FIXTURE_IDS.listingTemuDeskOrganizer,
      platformId: temu.id,
      externalId: 'temu-listing-2001',
      url: 'https://www.temu.com/goods.html?goods_id=2001',
      title: 'Bamboo Desk Organizer',
      description: 'Bamboo desktop storage with three compartments.',
      price: 12.99,
      currency: 'USD',
      sellerId: SELLERS.temuHome.id,
      category: 'home-office',
      imageUrls: ['https://images.example.com/temu/listing-2001.jpg'],
      attributes: { material: 'bamboo', compartmentCount: 3 },
      firstSeenAt: fixedDaysAgo(7),
      lastSeenAt: FIXED_NOW,
    });

    const initialObservation = insertObservationIfMissing({
      id: FIXTURE_IDS.observationEtsyBotanicalPrintInitial,
      listingId: botanicalPrint.id,
      observedAt: fixedDaysAgo(1),
      price: 22.5,
      currency: 'USD',
      reviewCount: 120,
      rating: 4.8,
      salesEstimate: 150,
      rank: 18,
      stockStatus: 'in_stock',
      sourceId: 'etsy',
      evidenceId: FIXTURE_IDS.evidenceListingEtsyBotanicalPrint,
      createdAt: fixedDaysAgo(1),
    });
    const latestObservation = insertObservationIfMissing({
      id: FIXTURE_IDS.observationEtsyBotanicalPrintLatest,
      listingId: botanicalPrint.id,
      observedAt: FIXED_NOW,
      price: 24.5,
      currency: 'USD',
      reviewCount: 135,
      rating: 4.8,
      salesEstimate: 165,
      rank: 16,
      stockStatus: 'in_stock',
      sourceId: 'etsy',
      evidenceId: FIXTURE_IDS.evidenceListingEtsyBotanicalPrint,
      createdAt: FIXED_NOW,
    });

    insertReview.run(
      REVIEWS.botanicalPrint.id,
      REVIEWS.botanicalPrint.listingId,
      REVIEWS.botanicalPrint.externalId,
      REVIEWS.botanicalPrint.rating,
      REVIEWS.botanicalPrint.content,
      'en',
      'US',
      fixedDaysAgo(2),
      FIXED_NOW,
      FIXTURE_IDS.evidenceReviewEtsyBotanicalPrint,
    );
    insertReview.run(
      REVIEWS.lineArtPoster.id,
      REVIEWS.lineArtPoster.listingId,
      REVIEWS.lineArtPoster.externalId,
      REVIEWS.lineArtPoster.rating,
      REVIEWS.lineArtPoster.content,
      'en',
      'GB',
      fixedDaysAgo(3),
      FIXED_NOW,
      null,
    );

    insertKeyword.run(KEYWORD.id, KEYWORD.term, KEYWORD.normalizedTerm, null, FIXED_NOW);

    const existingEvidence = new Set(
      evidenceRepository
        .findByIds(EVIDENCE_INPUTS.map((input) => input.id))
        .map((entry) => entry.id),
    );
    evidenceRepository.insertMany(
      EVIDENCE_INPUTS.filter((input) => !existingEvidence.has(input.id)),
    );

    return {
      ids: FIXTURE_IDS,
      now: FIXED_NOW,
      platforms: { etsy, temu },
      sellers: {
        etsyBotanical: SELLERS.etsyBotanical,
        temuHome: SELLERS.temuHome,
      },
      listings: {
        botanicalPrint,
        lineArtPoster,
        deskOrganizer,
      },
      observations: {
        initial: initialObservation,
        latest: latestObservation,
      },
      reviews: {
        botanicalPrint: REVIEWS.botanicalPrint,
        lineArtPoster: REVIEWS.lineArtPoster,
      },
      keyword: KEYWORD,
      evidence: evidenceRepository.findByIds(
        EVIDENCE_INPUTS.map((input) => input.id),
      ) as Evidence[],
      counts: {
        platforms: 2,
        sellers: 2,
        listings: 3,
        observations: 2,
        reviews: 2,
        keywords: 1,
        evidence: EVIDENCE_INPUTS.length,
      },
    } satisfies MarketplaceFixture;
  });

  return run();
}
