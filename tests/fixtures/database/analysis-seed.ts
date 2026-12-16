import type {
  ListingObservation,
  PlatformFeeRule,
  Supplier,
  SupplierQuote,
} from '@openscout/contracts';
import {
  EvidenceRepository,
  ListingRepository,
  ObservationRepository,
  ProfitRepository,
  type DatabaseHandle,
  type EvidenceInput,
  type ListingObservationInput,
  type ListingRecord,
  type PlatformRecord,
} from '@openscout/database';

import { FIXED_NOW, fixedDaysAgo } from '../time.ts';
import { seedMarketplaceFixture, type MarketplaceFixture, type SeededKeyword } from './seed.ts';

/**
 * Deterministic analysis fixture (spec §11–§15).
 *
 * Builds on `seedMarketplaceFixture` so the shared stable ids stay in one
 * place, then adds enough listings, observations, review rows, keyword/trend
 * history, suppliers, quotes and fee rules to exercise the whole analysis
 * closed loop without the network.
 *
 * Every id is derived from `ANALYSIS_ID_GROUPS` and every timestamp from
 * `FIXED_NOW`, so repeated runs produce identical rows. The returned fixture
 * owns an explicit `cleanup()` that removes exactly the rows it added; the
 * shared base marketplace fixture is left in place.
 */

export const ANALYSIS_EXTRA_LISTINGS = 24;

const ID_GROUPS = {
  listing: 'a1000000',
  observation: 'a2000000',
  review: 'a3000000',
  keyword: 'a4000000',
  keywordObservation: 'a5000000',
  trendObservation: 'a6000000',
  evidence: 'a7000000',
  supplier: 'a8000000',
  quote: 'a9000000',
  feeRule: 'aa000000',
} as const;

type AnalysisIdGroup = keyof typeof ID_GROUPS;

/** Stable UUID-shaped id inside one fixture group. */
export function analysisId(group: AnalysisIdGroup, index: number): string {
  return `${ID_GROUPS[group]}-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

export interface AnalysisKeyword extends SeededKeyword {
  observations: AnalysisKeywordObservation[];
}

export interface AnalysisKeywordObservation {
  id: string;
  keywordId: string;
  observedAt: string;
  searchVolume: number;
  sourceId: string;
  evidenceId: string;
}

export interface AnalysisTrendObservation {
  id: string;
  keywordId: string;
  periodStart: string;
  periodEnd: string;
  value: number;
  sourceId: string;
  evidenceId: string;
}

export interface AnalysisReview {
  id: string;
  listingId: string;
  externalId: string;
  rating: number;
  content: string;
  country: string;
  evidenceId: string;
}

export interface AnalysisListing extends ListingRecord {
  observations: ListingObservation[];
  reviewCount: number;
}

export interface AnalysisFixtureCounts {
  platforms: number;
  listings: number;
  observations: number;
  reviews: number;
  keywords: number;
  keywordObservations: number;
  trendObservations: number;
  suppliers: number;
  quotes: number;
  feeRules: number;
  evidence: number;
}

export interface AnalysisFixture {
  now: string;
  base: MarketplaceFixture;
  platforms: { etsy: PlatformRecord; temu: PlatformRecord };
  listings: AnalysisListing[];
  reviews: AnalysisReview[];
  keywords: AnalysisKeyword[];
  keywordObservations: AnalysisKeywordObservation[];
  trendObservations: AnalysisTrendObservation[];
  suppliers: Supplier[];
  quotes: SupplierQuote[];
  feeRules: { etsyUs: PlatformFeeRule; temuUs: PlatformFeeRule };
  evidenceIds: string[];
  counts: AnalysisFixtureCounts;
  /** Remove exactly the rows this fixture added. Safe to call once or twice. */
  cleanup(): void;
}

interface SeededListingSpec {
  id: string;
  platform: 'etsy' | 'temu';
  title: string;
  category: string;
  price: number;
  reviewCount: number;
  sellerId: string;
  evidenceId: string;
}

const REVIEW_CONTENTS = [
  'Beautiful botanical print and fast shipping.',
  'Lovely wall art with great quality paper.',
  'Perfect gallery wall decor, exactly as pictured.',
  'Shipping was slower than expected but the print is worth it.',
  'The colors are vibrant and the frame looks premium.',
  'Great gift for a plant lover, arrived well packaged.',
] as const;

const KEYWORD_SPECS = [
  { term: 'printable wall art', market: 'US' },
  { term: 'bamboo desk organizer', market: 'US' },
  { term: 'home office storage', market: 'US' },
] as const;

/** Offsets in days before `FIXED_NOW` used for both keyword and trend history. */
const KEYWORD_DAY_OFFSETS = [90, 60, 30, 0] as const;

function listingSpecs(base: MarketplaceFixture): SeededListingSpec[] {
  const specs: SeededListingSpec[] = [];

  for (let index = 0; index < ANALYSIS_EXTRA_LISTINGS; index += 1) {
    const platform = index % 2 === 0 ? ('etsy' as const) : ('temu' as const);
    const variant = Math.floor(index / 2);
    specs.push({
      id: analysisId('listing', index + 1),
      platform,
      title:
        platform === 'etsy'
          ? `Botanical Wall Art Print ${variant + 1}`
          : `Bamboo Desk Organizer ${variant + 1}`,
      category: platform === 'etsy' ? 'art-prints' : 'home-office',
      price: 14.5 + variant * 2.25,
      reviewCount: 24 + ((index * 7) % 180),
      sellerId: platform === 'etsy' ? base.sellers.etsyBotanical.id : base.sellers.temuHome.id,
      evidenceId: analysisId('evidence', index + 1),
    });
  }

  return specs;
}

function quoteSpecs(
  suppliers: readonly Supplier[],
  evidenceIds: readonly string[],
): SupplierQuote[] {
  const quotes: SupplierQuote[] = [];

  suppliers.forEach((supplier, supplierIndex) => {
    for (let quoteIndex = 0; quoteIndex < 2; quoteIndex += 1) {
      const index = supplierIndex * 2 + quoteIndex;
      quotes.push({
        id: analysisId('quote', index + 1),
        supplierId: supplier.id,
        unitPrice: 3.5 + supplierIndex * 2 + quoteIndex * 0.75,
        currency: 'USD',
        minimumOrderQuantity: 10 + supplierIndex * 10,
        leadTimeDays: 7 + supplierIndex * 3 + quoteIndex,
        sourceUrl: `https://suppliers.example.com/${supplier.id}/quote-${quoteIndex + 1}`,
        verifiedAt: FIXED_NOW,
        evidenceId: evidenceIds[index] ?? analysisId('evidence', 100 + index),
      });
    }
  });

  return quotes;
}

function supplierSpecs(): Supplier[] {
  return [
    {
      id: analysisId('supplier', 1),
      name: 'Pacific Print Co.',
      platform: 'alibaba',
      url: 'https://suppliers.example.com/pacific-print',
      country: 'US',
      contact: 'sales@pacific-print.example',
      minimumOrderQuantity: 10,
      leadTimeDays: 7,
      verificationStatus: 'verified',
      verifiedAt: FIXED_NOW,
      metadata: { material: 'paper' },
    },
    {
      id: analysisId('supplier', 2),
      name: 'Bamboo Works',
      platform: '1688',
      url: 'https://suppliers.example.com/bamboo-works',
      country: 'CN',
      contact: 'sales@bamboo-works.example',
      minimumOrderQuantity: 20,
      leadTimeDays: 10,
      verificationStatus: 'verified',
      verifiedAt: FIXED_NOW,
      metadata: { material: 'bamboo' },
    },
    {
      id: analysisId('supplier', 3),
      name: 'Unverified Trading',
      platform: 'alibaba',
      country: 'VN',
      verificationStatus: 'unverified',
      metadata: {},
    },
  ];
}

function feeRules(): { etsyUs: PlatformFeeRule; temuUs: PlatformFeeRule } {
  return {
    etsyUs: {
      platform: 'etsy',
      market: 'US',
      effectiveFrom: '2026-01-01T00:00:00.000Z',
      transactionFeeRate: 0.065,
      paymentFeeRate: 0.03,
      fixedPaymentFee: 0.25,
      listingFee: 0.2,
      sourceUrl: 'https://www.etsy.com/legal/fees/',
      verifiedAt: FIXED_NOW,
    },
    temuUs: {
      platform: 'temu',
      market: 'US',
      effectiveFrom: '2026-01-01T00:00:00.000Z',
      referralFeeRate: 0.08,
      sourceUrl: 'https://seller.temu.com/help/fees',
      verifiedAt: FIXED_NOW,
    },
  };
}

function insertIfMissing(
  handle: DatabaseHandle,
  repository: ObservationRepository,
  input: ListingObservationInput,
): ListingObservation {
  const found = handle.sqlite
    .prepare('SELECT 1 AS found FROM listing_observations WHERE id = ?')
    .get(input.id);
  if (found !== undefined) {
    const existing = repository
      .listByListing(input.listingId)
      .find((observation) => observation.id === input.id);
    if (existing !== undefined) {
      return existing;
    }
  }
  return repository.insert(input);
}

/** Seed the analysis fixture into an already-migrated database. */
export function seedAnalysisFixture(handle: DatabaseHandle): AnalysisFixture {
  const base = seedMarketplaceFixture(handle);

  const listingsRepository = new ListingRepository(handle.db);
  const observationsRepository = new ObservationRepository(handle.db);
  const evidenceRepository = new EvidenceRepository(handle.db);
  const profitRepository = new ProfitRepository(handle.db);

  const insertReview = handle.sqlite.prepare(
    `INSERT OR IGNORE INTO reviews
       (id, listing_id, external_id, rating, content, language, country, created_at, collected_at, evidence_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertKeyword = handle.sqlite.prepare(
    `INSERT OR IGNORE INTO keywords (id, term, normalized_term, market_id, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  );
  const insertKeywordObservation = handle.sqlite.prepare(
    `INSERT OR IGNORE INTO keyword_observations
       (id, keyword_id, observed_at, search_volume, trend_index, source_id, evidence_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertTrendObservation = handle.sqlite.prepare(
    `INSERT OR IGNORE INTO trend_observations
       (id, keyword_id, period_start, period_end, value, source_id, evidence_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  const specs = listingSpecs(base);
  const suppliers = supplierSpecs();
  const rules = feeRules();
  const quoteEvidenceIds = Array.from({ length: 6 }, (_, index) =>
    analysisId('evidence', 200 + index),
  );
  const quotes = quoteSpecs(suppliers, quoteEvidenceIds);

  const extraKeywords = KEYWORD_SPECS.map((spec, index) => {
    const keywordIndex = index + 2;
    return {
      id: analysisId('keyword', keywordIndex),
      term: spec.term,
      normalizedTerm: spec.term,
      market: spec.market,
      keywordIndex,
    };
  });

  const keywordSpecs = [
    {
      id: base.keyword.id,
      term: base.keyword.term,
      normalizedTerm: base.keyword.normalizedTerm,
      keywordIndex: 1,
    },
    ...extraKeywords,
  ];

  const evidenceInputs: EvidenceInput[] = [
    ...specs.map(
      (spec, index) =>
        ({
          id: spec.evidenceId,
          sourceType: 'marketplace',
          sourceId: spec.platform,
          sourceUrl: `https://www.${spec.platform}.com/listing/${spec.id}`,
          observedAt: FIXED_NOW,
          collectedAt: FIXED_NOW,
          fieldPath: 'price',
          rawValue: `$${spec.price.toFixed(2)}`,
          normalizedValue: spec.price.toFixed(2),
          methodology: 'fixture',
          confidence: 0.9,
          metadata: { connector: spec.platform, kind: 'listing', index },
        }) satisfies EvidenceInput,
    ),
    ...keywordSpecs.map(
      (keyword) =>
        ({
          id: analysisId('evidence', 50 + keyword.keywordIndex),
          sourceType: 'third_party',
          sourceId: 'fixture-trends',
          observedAt: FIXED_NOW,
          collectedAt: FIXED_NOW,
          fieldPath: 'searchVolume',
          rawValue: '1300',
          normalizedValue: '1300',
          methodology: 'fixture keyword panel',
          confidence: 0.8,
          metadata: { keyword: keyword.term },
        }) satisfies EvidenceInput,
    ),
    ...quotes.map(
      (quote) =>
        ({
          id: quote.evidenceId ?? analysisId('evidence', 200),
          sourceType: 'user_provided',
          sourceId: quote.supplierId,
          sourceUrl: quote.sourceUrl ?? 'https://suppliers.example.com',
          observedAt: FIXED_NOW,
          collectedAt: FIXED_NOW,
          fieldPath: 'unitPrice',
          rawValue: quote.unitPrice.toFixed(2),
          normalizedValue: quote.unitPrice.toFixed(2),
          methodology: 'fixture quote',
          confidence: 0.85,
          metadata: { supplierId: quote.supplierId },
        }) satisfies EvidenceInput,
    ),
  ];

  const run = handle.sqlite.transaction(() => {
    const seededListings: ListingRecord[] = [];
    const seededObservations: ListingObservation[] = [];
    const seededReviews: AnalysisReview[] = [];

    for (const spec of specs) {
      const platformId = spec.platform === 'etsy' ? base.platforms.etsy.id : base.platforms.temu.id;
      const listing = listingsRepository.upsert({
        id: spec.id,
        platformId,
        externalId: `${spec.platform}-analysis-${spec.id.slice(-4)}`,
        url: `https://www.${spec.platform}.com/listing/${spec.id}`,
        title: spec.title,
        description: `Seeded ${spec.title.toLowerCase()} for the analysis pipeline.`,
        price: spec.price,
        currency: 'USD',
        sellerId: spec.sellerId,
        category: spec.category,
        imageUrls: [`https://images.example.com/${spec.platform}/${spec.id}.jpg`],
        attributes: { seeded: true, material: spec.platform === 'etsy' ? 'paper' : 'bamboo' },
        firstSeenAt: fixedDaysAgo(90),
        lastSeenAt: FIXED_NOW,
      });
      seededListings.push(listing);

      const earlier = insertIfMissing(handle, observationsRepository, {
        id: analysisId('observation', seededListings.length * 2 - 1),
        listingId: listing.id,
        observedAt: fixedDaysAgo(7),
        price: spec.price - 0.5,
        currency: 'USD',
        reviewCount: Math.max(0, spec.reviewCount - 3),
        rating: 4.4 + (spec.reviewCount % 5) / 10,
        salesEstimate: 40 + (spec.reviewCount % 60),
        rank: 10 + (spec.reviewCount % 40),
        stockStatus: 'in_stock',
        sourceId: spec.platform,
        evidenceId: spec.evidenceId,
        createdAt: fixedDaysAgo(7),
      });
      const latest = insertIfMissing(handle, observationsRepository, {
        id: analysisId('observation', seededListings.length * 2),
        listingId: listing.id,
        observedAt: FIXED_NOW,
        price: spec.price,
        currency: 'USD',
        reviewCount: spec.reviewCount,
        rating: 4.4 + (spec.reviewCount % 5) / 10,
        salesEstimate: 45 + (spec.reviewCount % 60),
        rank: 9 + (spec.reviewCount % 40),
        stockStatus: 'in_stock',
        sourceId: spec.platform,
        evidenceId: spec.evidenceId,
        createdAt: FIXED_NOW,
      });
      seededObservations.push(earlier, latest);

      for (let reviewIndex = 0; reviewIndex < 2; reviewIndex += 1) {
        const reviewId = analysisId('review', seededListings.length * 2 - 1 + reviewIndex);
        const content =
          REVIEW_CONTENTS[(seededListings.length + reviewIndex) % REVIEW_CONTENTS.length] ??
          REVIEW_CONTENTS[0];
        insertReview.run(
          reviewId,
          listing.id,
          `${spec.platform}-analysis-review-${reviewId.slice(-6)}`,
          reviewIndex === 0 ? 5 : 4,
          content,
          'en',
          spec.platform === 'etsy' ? 'US' : 'DE',
          fixedDaysAgo(3 + reviewIndex),
          FIXED_NOW,
          spec.evidenceId,
        );
        seededReviews.push({
          id: reviewId,
          listingId: listing.id,
          externalId: `${spec.platform}-analysis-review-${reviewId.slice(-6)}`,
          rating: reviewIndex === 0 ? 5 : 4,
          content,
          country: spec.platform === 'etsy' ? 'US' : 'DE',
          evidenceId: spec.evidenceId,
        });
      }
    }

    const keywords: AnalysisKeyword[] = [];
    const keywordObservations: AnalysisKeywordObservation[] = [];
    const trendObservations: AnalysisTrendObservation[] = [];

    for (const keyword of keywordSpecs) {
      insertKeyword.run(keyword.id, keyword.term, keyword.normalizedTerm, null, FIXED_NOW);

      const observations: AnalysisKeywordObservation[] = [];
      KEYWORD_DAY_OFFSETS.forEach((daysAgo, offsetIndex) => {
        const observationId = analysisId(
          'keywordObservation',
          keyword.keywordIndex * 10 + offsetIndex,
        );
        const observedAt = daysAgo === 0 ? FIXED_NOW : fixedDaysAgo(daysAgo);
        const searchVolume = 900 + keyword.keywordIndex * 150 + offsetIndex * 100;
        const evidenceId = analysisId('evidence', 50 + keyword.keywordIndex);
        insertKeywordObservation.run(
          observationId,
          keyword.id,
          observedAt,
          searchVolume,
          null,
          'fixture-trends',
          evidenceId,
          FIXED_NOW,
        );
        const observation: AnalysisKeywordObservation = {
          id: observationId,
          keywordId: keyword.id,
          observedAt,
          searchVolume,
          sourceId: 'fixture-trends',
          evidenceId,
        };
        observations.push(observation);
        keywordObservations.push(observation);

        const trendId = analysisId('trendObservation', keyword.keywordIndex * 10 + offsetIndex);
        const trendValue = 45 + keyword.keywordIndex * 5 + offsetIndex * 4;
        insertTrendObservation.run(
          trendId,
          keyword.id,
          observedAt,
          observedAt,
          trendValue,
          'fixture-trends',
          evidenceId,
          FIXED_NOW,
        );
        trendObservations.push({
          id: trendId,
          keywordId: keyword.id,
          periodStart: observedAt,
          periodEnd: observedAt,
          value: trendValue,
          sourceId: 'fixture-trends',
          evidenceId,
        });
      });

      keywords.push({
        id: keyword.id,
        term: keyword.term,
        normalizedTerm: keyword.normalizedTerm,
        observations,
      });
    }

    for (const supplier of suppliers) {
      profitRepository.upsertSupplier({ ...supplier, createdAt: FIXED_NOW });
    }
    for (const quote of quotes) {
      profitRepository.upsertQuote({ ...quote, createdAt: FIXED_NOW });
    }
    profitRepository.upsertFeeProfile({
      id: analysisId('feeRule', 1),
      rule: rules.etsyUs,
      createdAt: FIXED_NOW,
    });
    profitRepository.upsertFeeProfile({
      id: analysisId('feeRule', 2),
      rule: rules.temuUs,
      createdAt: FIXED_NOW,
    });

    const existingEvidence = new Set(
      evidenceRepository
        .findByIds(evidenceInputs.map((input) => input.id))
        .map((entry) => entry.id),
    );
    evidenceRepository.insertMany(
      evidenceInputs.filter((input) => !existingEvidence.has(input.id)),
    );

    return { seededListings, seededObservations, seededReviews, keywords };
  });

  const seeded = run();

  const allListings: AnalysisListing[] = [
    base.listings.botanicalPrint,
    base.listings.lineArtPoster,
    base.listings.deskOrganizer,
    ...seeded.seededListings,
  ].map((listing) => {
    const observations = observationsRepository.listByListing(listing.id);
    const latest = observations[observations.length - 1];
    return {
      ...listing,
      observations,
      reviewCount: latest?.reviewCount ?? 0,
    };
  });

  const allReviews: AnalysisReview[] = [
    {
      id: base.reviews.botanicalPrint.id,
      listingId: base.reviews.botanicalPrint.listingId,
      externalId: base.reviews.botanicalPrint.externalId,
      rating: base.reviews.botanicalPrint.rating,
      content: base.reviews.botanicalPrint.content,
      country: 'US',
      evidenceId:
        base.evidence.find((entry) => entry.fieldPath?.startsWith('reviews'))?.id ??
        base.evidence[0]?.id ??
        analysisId('evidence', 1),
    },
    {
      id: base.reviews.lineArtPoster.id,
      listingId: base.reviews.lineArtPoster.listingId,
      externalId: base.reviews.lineArtPoster.externalId,
      rating: base.reviews.lineArtPoster.rating,
      content: base.reviews.lineArtPoster.content,
      country: 'GB',
      evidenceId:
        base.evidence.find((entry) => entry.id.endsWith('0003'))?.id ??
        base.evidence[0]?.id ??
        analysisId('evidence', 1),
    },
    ...seeded.seededReviews,
  ];

  const evidenceIds = [
    ...base.evidence.map((entry) => entry.id),
    ...evidenceInputs.map((input) => input.id),
  ];

  const counts: AnalysisFixtureCounts = {
    platforms: 2,
    listings: allListings.length,
    observations: allListings.reduce((total, listing) => total + listing.observations.length, 0),
    reviews: allReviews.length,
    keywords: seeded.keywords.length,
    keywordObservations: keywordObservationsTotal(seeded.keywords),
    trendObservations: keywordObservationsTotal(seeded.keywords),
    suppliers: suppliers.length,
    quotes: quotes.length,
    feeRules: 2,
    evidence: evidenceIds.length,
  };

  const cleanupIds = {
    listings: seeded.seededListings.map((listing) => listing.id),
    observations: seeded.seededObservations.map((observation) => observation.id),
    reviews: seeded.seededReviews.map((review) => review.id),
    keywords: seeded.keywords.map((keyword) => keyword.id),
    keywordObservations: seeded.keywords.flatMap((keyword) =>
      keyword.observations.map((observation) => observation.id),
    ),
    trendObservations: seeded.keywords.flatMap((keyword) =>
      keyword.observations.map((_, index) =>
        analysisId('trendObservation', keywordIndexFromId(keyword.id) * 10 + index),
      ),
    ),
    suppliers: suppliers.map((supplier) => supplier.id),
    quotes: quotes.map((quote) => quote.id),
    feeRules: [analysisId('feeRule', 1), analysisId('feeRule', 2)],
    evidence: evidenceInputs.map((input) => input.id),
  };

  const cleanup = (): void => {
    const runCleanup = handle.sqlite.transaction(() => {
      deleteIds(handle, 'listing_observations', cleanupIds.observations);
      deleteIds(handle, 'reviews', cleanupIds.reviews);
      deleteIds(handle, 'trend_observations', cleanupIds.trendObservations);
      deleteIds(handle, 'keyword_observations', cleanupIds.keywordObservations);
      deleteIds(handle, 'platform_listings', cleanupIds.listings);
      deleteIds(handle, 'keywords', cleanupIds.keywords);
      deleteIds(handle, 'supplier_quotes', cleanupIds.quotes);
      deleteIds(handle, 'suppliers', cleanupIds.suppliers);
      deleteIds(handle, 'fee_profiles', cleanupIds.feeRules);
      deleteIds(handle, 'evidence', cleanupIds.evidence);
    });
    runCleanup();
  };

  return {
    now: FIXED_NOW,
    base,
    platforms: base.platforms,
    listings: allListings,
    reviews: allReviews,
    keywords: seeded.keywords,
    keywordObservations: seeded.keywords.flatMap((keyword) => keyword.observations),
    trendObservations: keywordObservationsToTrends(seeded.keywords),
    suppliers,
    quotes,
    feeRules: rules,
    evidenceIds,
    counts,
    cleanup,
  };
}

function keywordObservationsTotal(keywords: readonly AnalysisKeyword[]): number {
  return keywords.reduce((total, keyword) => total + keyword.observations.length, 0);
}

function keywordIndexFromId(id: string): number {
  return Number.parseInt(id.slice(-12), 10);
}

function keywordObservationsToTrends(
  keywords: readonly AnalysisKeyword[],
): AnalysisTrendObservation[] {
  return keywords.flatMap((keyword) =>
    keyword.observations.map((observation, index) => ({
      id: analysisId('trendObservation', keywordIndexFromId(keyword.id) * 10 + index),
      keywordId: keyword.id,
      periodStart: observation.observedAt,
      periodEnd: observation.observedAt,
      value: 45 + keywordIndexFromId(keyword.id) * 5 + index * 4,
      sourceId: 'fixture-trends',
      evidenceId: observation.evidenceId,
    })),
  );
}

function deleteIds(handle: DatabaseHandle, table: string, ids: readonly string[]): void {
  if (ids.length === 0) {
    return;
  }
  const placeholders = ids.map(() => '?').join(', ');
  handle.sqlite.prepare(`DELETE FROM ${table} WHERE id IN (${placeholders})`).run(...ids);
}
