import { createHash } from 'node:crypto';

import type {
  DataQuality,
  Evidence,
  EvidenceSourceType,
  JsonObject,
  NormalizedListing,
  NormalizedReview,
  ProductMatch,
  SellerObservation,
} from '@product-scout/contracts';
import { newId } from '@product-scout/shared';

import { deduplicateListings, deduplicateReviews } from './deduplication/deduplicator.ts';
import {
  ProductMatcher,
  type MatchCandidate,
  type ProductMatcherOptions,
} from './entity-resolution/product-matcher.ts';
import { generateEvidence } from './evidence/evidence-generator.ts';
import {
  normalizeListing,
  syntheticExternalId,
  type AdapterListing,
} from './normalization/listing-normalizer.ts';
import {
  tryBuildListingObservation,
  tryBuildSellerObservation,
} from './observations/observation-builder.ts';
import { assessQuality } from './quality/quality-assessor.ts';

/**
 * Collection result pipeline (Spec §10.1):
 *
 *   raw adapter payload -> normalization -> deduplication -> evidence
 *   -> injected repositories (listings, observations, reviews, evidence).
 *
 * The pipeline never opens files or a database itself. The desktop
 * `CollectionService` injects repository ports backed by
 * `@product-scout/database`, which keeps this package unit-testable and
 * free of Electron dependencies.
 *
 * Controller wiring (CollectionService, owned by Task 2.4):
 *
 * ```ts
 * sellers: {
 *   upsert: (input) => new SellerRepository(db).upsert(input),
 *   stats: (sellerId) => new SellerRepository(db).statsForSeller(sellerId),
 *   observe: (observation) => new SellerRepository(db).observe(observation),
 * }
 * matches: { insertMany: (matches) => new MatchRepository(db).insertMany(matches) }
 * matchCandidates: {
 *   findCandidates: (query) =>
 *     new ListingRepository(db).findMatchCandidates(query).map((listing) => ({
 *       listingId: listing.id,
 *       platform: listing.platformId,
 *       externalId: listing.externalId,
 *       title: listing.title,
 *       ...(listing.category === undefined ? {} : { category: listing.category }),
 *       attributes: listing.attributes,
 *     })),
 * }
 * unitOfWork: { run: (work) => db.$client.transaction(work)() }
 * ```
 */

export interface PipelineRawReview {
  listingExternalId: string;
  externalId: string;
  rating: number;
  content: string;
  language?: string;
  country?: string;
  createdAt: string;
}

/**
 * One seller-detail record from a platform adapter.
 *
 * Seller details are not listings: a seller page must never be normalized as a
 * fake product. The pipeline upserts the seller through `PipelineSellerPort`
 * and treats the chunk as valid even when it has no listing items.
 *
 * Profile fields are optional snapshots: a sparse shop page supplies only
 * identity, while a full page adds logo, banner, description, counts and
 * tenure. Counters are also mirrored into `metadata` so readers that only
 * inspect JSON keep working; `sellers` has had dedicated columns since
 * migration 0012.
 */
export interface PipelineSellerDetail {
  /** Adapter-provided stable id; `platform` + `externalId` still dedupe. */
  id?: string;
  platform: string;
  externalId: string;
  name?: string;
  country?: string;
  shopUrl?: string;
  logoUrl?: string;
  bannerUrl?: string;
  description?: string;
  announcement?: string;
  location?: string;
  currency?: string;
  salesCount?: number;
  reviewCount?: number;
  rating?: number;
  followerCount?: number;
  listingCount?: number;
  joinedYear?: number;
  /** When the adapter observed the profile fields above. */
  profileUpdatedAt?: string;
  metadata?: JsonObject;
}

export interface PipelineRawInput {
  items: AdapterListing[];
  reviews?: PipelineRawReview[];
  sellers?: PipelineSellerDetail[];
  /** Stable chunk id used for replay protection. Hash of the payload if omitted. */
  chunkId?: string;
  sourceId?: string;
  collectedAt?: string;
}

export interface PipelineListingUpsert {
  id: string;
  platformId: string;
  marketId?: string;
  externalId: string;
  url: string;
  title: string;
  description?: string;
  price?: number;
  currency?: string;
  sellerId?: string;
  category?: string;
  imageUrls: string[];
  attributes: JsonObject;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface PipelineObservationInsert {
  id: string;
  listingId: string;
  observedAt: string;
  price?: number | undefined;
  currency?: string | undefined;
  reviewCount?: number | undefined;
  rating?: number | undefined;
  salesEstimate?: number | undefined;
  revenueEstimate?: number | undefined;
  rank?: number | undefined;
  stockStatus?: string | undefined;
  sourceId: string;
  evidenceId?: string | undefined;
}

export interface PipelineReviewInsert {
  id: string;
  listingId: string;
  externalId: string;
  rating: number;
  content: string;
  language?: string;
  country?: string;
  createdAt: string;
  collectedAt: string;
}

export interface PipelineListingPort {
  upsert(input: PipelineListingUpsert): { id: string };
  findByPlatformExternalId?(platform: string, externalId: string): { id: string } | undefined;
}

export interface PipelineObservationPort {
  insert(input: PipelineObservationInsert): unknown;
  /** Optional replay-safe write; used when the database supports it. */
  insertOrIgnore?(input: PipelineObservationInsert): unknown;
}

export interface PipelineSellerUpsert {
  id: string;
  platform: string;
  externalId: string;
  name?: string;
  country?: string;
  shopUrl?: string;
  logoUrl?: string;
  bannerUrl?: string;
  description?: string;
  announcement?: string;
  location?: string;
  currency?: string;
  salesCount?: number;
  reviewCount?: number;
  rating?: number;
  followerCount?: number;
  listingCount?: number;
  joinedYear?: number;
  profileUpdatedAt?: string;
  metadata?: JsonObject;
}

export interface PipelineSellerStats {
  listingCount: number;
  totalReviewCount: number;
  /** Omitted when the seller has no rated reviews. */
  averageRating?: number;
}

export interface PipelineSellerPort {
  upsert(input: PipelineSellerUpsert): { id: string };
  /**
   * Optional repository-wide stats. Seller observations are written only when
   * this port is provided, because chunk-local counts would misstate a
   * seller-level metric.
   */
  stats?(sellerId: string): PipelineSellerStats | undefined;
  /** Optional append-only seller history. */
  observe?(observation: SellerObservation): unknown;
}

export interface PipelineMatchCandidateQuery {
  /** Listing currently being matched; candidates must exclude it. */
  listingId: string;
  platform: string;
  category?: string;
  limit: number;
}

/**
 * Optional repository candidate lookup. Without it the pipeline still matches
 * within the current chunk, but cross-run/cross-platform proposals need it.
 */
export interface PipelineMatchCandidatePort {
  findCandidates(query: PipelineMatchCandidateQuery): MatchCandidate[];
}

/**
 * Transaction boundary. Callers that own a database should run the pipeline in
 * one unit of work so partial failures roll back listing, seller, observation,
 * match, evidence and review writes. The pipeline is synchronous once raw input
 * is normalized, so `run` can wrap the whole write phase.
 */
export interface PipelineUnitOfWorkPort {
  run<T>(work: () => T): T;
}

export interface PipelineMatchPort {
  insertMany(matches: ProductMatch[]): unknown;
}

export interface PipelineReviewPort {
  insertMany?(inputs: PipelineReviewInsert[]): unknown;
}

export interface PipelineEvidencePort {
  insertMany(inputs: Evidence[]): unknown;
}

export interface PipelineChunkPort {
  has(chunkId: string): boolean;
  save?(input: { id: string; sourceId: string; payload: unknown }): void;
}

export interface PipelineDeps {
  listings: PipelineListingPort;
  observations?: PipelineObservationPort;
  reviews?: PipelineReviewPort;
  evidence?: PipelineEvidencePort;
  sellers?: PipelineSellerPort;
  matches?: PipelineMatchPort;
  /** Repository candidate lookup for cross-run matching. */
  matchCandidates?: PipelineMatchCandidatePort;
  /** Runs the write phase atomically when provided. */
  unitOfWork?: PipelineUnitOfWorkPort;
  /** Optional audit log of raw collection chunks; replaying a chunk is a no-op. */
  chunks?: PipelineChunkPort;
  sourceId?: string;
  sourceType?: EvidenceSourceType;
  /** Tuning for entity-resolution proposals; defaults live in ProductMatcher. */
  matcherOptions?: ProductMatcherOptions;
  /** Candidate lookup cap per listing. Defaults to 50. */
  matchCandidateLimit?: number;
  /** Market id from the task input; omitted for untagged legacy collection. */
  marketId?: string;
  now?: string;
}

export interface PipelineQuality {
  platform: string;
  externalId: string;
  quality: DataQuality;
}

export interface PipelineResult {
  chunkId: string;
  skipped: boolean;
  listings: NormalizedListing[];
  reviews: NormalizedReview[];
  evidence: Evidence[];
  quality: PipelineQuality[];
  matches: ProductMatch[];
  warnings: string[];
  counts: {
    listings: number;
    sellers: number;
    observations: number;
    reviews: number;
    evidence: number;
    matches: number;
  };
}

function stableHash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function rawKey(raw: AdapterListing): string {
  const platform = raw.platform.trim().toLowerCase();
  const externalId = raw.externalId.trim();
  return `${platform}\u0000${externalId.length > 0 ? externalId : syntheticExternalId(raw)}`;
}

function listingKey(listing: NormalizedListing): string {
  return `${listing.platform}\u0000${listing.externalId.trim()}`;
}

type SellerResolution =
  | { kind: 'none' }
  | { kind: 'missing_external_id' }
  | { kind: 'persisted'; id: string };

interface SellerSeen {
  sellerId: string;
  platform: string;
  externalId: string;
}

function resolveSeller(
  listing: NormalizedListing,
  port: PipelineSellerPort | undefined,
): SellerResolution {
  if (listing.seller === undefined || port === undefined) {
    return { kind: 'none' };
  }
  if (listing.seller.externalId.trim().length === 0) {
    return { kind: 'missing_external_id' };
  }

  const seller = port.upsert({
    id: newId(),
    platform: listing.platform,
    externalId: listing.seller.externalId.trim(),
    ...(listing.seller.name === undefined ? {} : { name: listing.seller.name }),
  });
  return { kind: 'persisted', id: seller.id };
}

function accumulateSeller(
  seen: Map<string, SellerSeen>,
  listing: NormalizedListing,
  sellerId: string,
): void {
  if (listing.seller === undefined) {
    return;
  }

  const externalId = listing.seller.externalId.trim();
  const key = `${listing.platform}\u0000${externalId}`;
  if (!seen.has(key)) {
    seen.set(key, { sellerId, platform: listing.platform, externalId });
  }
}

function persistSellerHistory(
  seen: Map<string, SellerSeen>,
  port: PipelineSellerPort | undefined,
  collectedAt: string,
  sourceId: string | undefined,
  warnings: string[],
): void {
  if (port?.observe === undefined) {
    return;
  }

  for (const seller of seen.values()) {
    if (port.stats === undefined) {
      warnings.push(
        `seller observation skipped: repository stats unavailable (${seller.platform}:${seller.externalId})`,
      );
      continue;
    }

    const stats = port.stats(seller.sellerId);
    if (stats === undefined || stats.averageRating === undefined) {
      warnings.push(
        `seller observation skipped: no rated reviews (${seller.platform}:${seller.externalId})`,
      );
      continue;
    }

    const built = tryBuildSellerObservation({
      sellerId: seller.sellerId,
      observedAt: collectedAt,
      listingCount: stats.listingCount,
      totalReviewCount: stats.totalReviewCount,
      averageRating: stats.averageRating,
      sourceId: sourceId ?? seller.platform,
    });

    if (built.observation === undefined) {
      warnings.push(
        `seller observation skipped: ${built.issues.map((issue) => issue.field).join(', ')} (${seller.platform}:${seller.externalId})`,
      );
    } else {
      port.observe(built.observation);
    }
  }
}

/**
 * Upserts seller-detail records and returns the number of distinct sellers.
 *
 * Invalid records are skipped with a warning instead of being turned into a
 * listing or failing the whole chunk. Duplicate records within one chunk are
 * written once; the repository dedupes across chunks by platform + external id.
 */
function persistSellerDetails(
  details: readonly PipelineSellerDetail[],
  port: PipelineSellerPort | undefined,
  warnings: string[],
): number {
  if (details.length === 0) {
    return 0;
  }
  if (port === undefined) {
    warnings.push(
      `seller detail skipped: seller repository unavailable (${details.length} record${
        details.length === 1 ? '' : 's'
      })`,
    );
    return 0;
  }

  const seen = new Set<string>();
  for (const detail of details) {
    const platform = detail.platform.trim().toLowerCase();
    const externalId = detail.externalId.trim();
    const label = `${platform.length > 0 ? platform : 'unknown'}:${
      externalId.length > 0 ? externalId : 'unknown'
    }`;

    if (platform.length === 0 || externalId.length === 0) {
      warnings.push(
        `seller detail skipped: missing ${platform.length === 0 ? 'platform' : 'externalId'} (${label})`,
      );
      continue;
    }
    const invalidCount = (
      [
        ['listingCount', detail.listingCount],
        ['salesCount', detail.salesCount],
        ['reviewCount', detail.reviewCount],
        ['followerCount', detail.followerCount],
      ] as const
    ).find(([, value]) => value !== undefined && (!Number.isInteger(value) || value < 0));
    if (invalidCount !== undefined) {
      warnings.push(`seller detail skipped: invalid ${invalidCount[0]} (${label})`);
      continue;
    }
    if (
      detail.joinedYear !== undefined &&
      (!Number.isInteger(detail.joinedYear) || detail.joinedYear < 1990 || detail.joinedYear > 2100)
    ) {
      warnings.push(`seller detail skipped: invalid joinedYear (${label})`);
      continue;
    }
    if (
      detail.rating !== undefined &&
      (!Number.isFinite(detail.rating) || detail.rating < 0 || detail.rating > 5)
    ) {
      warnings.push(`seller detail skipped: invalid rating (${label})`);
      continue;
    }

    const key = `${platform}\u0000${externalId}`;
    if (seen.has(key)) {
      continue;
    }

    // Counters are written to their dedicated columns; the metadata mirror is
    // kept because seller chunks historically carried them only in JSON and
    // older readers still look there.
    const metadata: JsonObject = {
      ...detail.metadata,
      ...(detail.listingCount === undefined ? {} : { listingCount: detail.listingCount }),
      ...(detail.rating === undefined ? {} : { rating: detail.rating }),
    };

    port.upsert({
      id: detail.id !== undefined && detail.id.trim().length > 0 ? detail.id : newId(),
      platform,
      externalId,
      ...(detail.name === undefined ? {} : { name: detail.name }),
      ...(detail.country === undefined ? {} : { country: detail.country }),
      ...(detail.shopUrl === undefined ? {} : { shopUrl: detail.shopUrl }),
      ...(detail.logoUrl === undefined ? {} : { logoUrl: detail.logoUrl }),
      ...(detail.bannerUrl === undefined ? {} : { bannerUrl: detail.bannerUrl }),
      ...(detail.description === undefined ? {} : { description: detail.description }),
      ...(detail.announcement === undefined ? {} : { announcement: detail.announcement }),
      ...(detail.location === undefined ? {} : { location: detail.location }),
      ...(detail.currency === undefined ? {} : { currency: detail.currency }),
      ...(detail.salesCount === undefined ? {} : { salesCount: detail.salesCount }),
      ...(detail.reviewCount === undefined ? {} : { reviewCount: detail.reviewCount }),
      ...(detail.rating === undefined ? {} : { rating: detail.rating }),
      ...(detail.followerCount === undefined ? {} : { followerCount: detail.followerCount }),
      ...(detail.listingCount === undefined ? {} : { listingCount: detail.listingCount }),
      ...(detail.joinedYear === undefined ? {} : { joinedYear: detail.joinedYear }),
      ...(detail.profileUpdatedAt === undefined
        ? {}
        : { profileUpdatedAt: detail.profileUpdatedAt }),
      ...(Object.keys(metadata).length === 0 ? {} : { metadata }),
    });
    seen.add(key);
  }

  return seen.size;
}

function canonicalPairKey(first: string, second: string): string {
  return first <= second ? `${first}\u0000${second}` : `${second}\u0000${first}`;
}

function toMatchCandidate(entry: { listing: NormalizedListing; id: string }): MatchCandidate {
  return {
    listingId: entry.id,
    platform: entry.listing.platform,
    externalId: entry.listing.externalId,
    title: entry.listing.title,
    ...(entry.listing.category === undefined ? {} : { category: entry.listing.category }),
    attributes: entry.listing.attributes,
  };
}

export async function runDataPipeline(
  raw: PipelineRawInput,
  deps: PipelineDeps,
): Promise<PipelineResult> {
  if (deps.unitOfWork === undefined) {
    return executePipeline(raw, deps);
  }
  return deps.unitOfWork.run(() => executePipeline(raw, deps));
}

function executePipeline(raw: PipelineRawInput, deps: PipelineDeps): PipelineResult {
  const collectedAt = raw.collectedAt ?? deps.now ?? new Date().toISOString();
  const chunkId =
    raw.chunkId ??
    stableHash(
      JSON.stringify({
        items: raw.items,
        reviews: raw.reviews ?? [],
        sellers: raw.sellers ?? [],
      }),
    );

  if (deps.chunks?.has(chunkId) === true) {
    return {
      chunkId,
      skipped: true,
      listings: [],
      reviews: [],
      evidence: [],
      quality: [],
      matches: [],
      warnings: [],
      counts: { listings: 0, sellers: 0, observations: 0, reviews: 0, evidence: 0, matches: 0 },
    };
  }

  const warnings: string[] = [];
  const normalized = raw.items.map((item) => normalizeListing(item, { now: collectedAt }));
  const deduplicated = deduplicateListings(normalized);

  const rawByKey = new Map<string, AdapterListing>();
  for (const item of raw.items) {
    const key = rawKey(item);
    if (!rawByKey.has(key)) {
      rawByKey.set(key, item);
    }
  }

  const sourceId = raw.sourceId ?? deps.sourceId;
  const persisted: Array<{ listing: NormalizedListing; id: string; raw?: AdapterListing }> = [];
  const allEvidence: Evidence[] = [];
  const allReviews: NormalizedReview[] = [];
  const allMatches: ProductMatch[] = [];
  const quality: PipelineQuality[] = [];
  const sellerStats = new Map<string, SellerSeen>();
  let observationCount = 0;

  // Seller-only chunks are valid: detail pages carry identity and shop stats
  // but no listings, so this write must not depend on the listing loop below.
  const sellerDetailCount = persistSellerDetails(raw.sellers ?? [], deps.sellers, warnings);

  for (const listing of deduplicated) {
    const adapterRaw = rawByKey.get(listingKey(listing));
    const listingEvidence = generateEvidence({
      listing,
      ...(adapterRaw === undefined ? {} : { raw: adapterRaw }),
      ...(sourceId === undefined ? {} : { sourceId }),
      ...(deps.sourceType === undefined ? {} : { sourceType: deps.sourceType }),
      observedAt: collectedAt,
      collectedAt,
      ...(listing.rankKind === undefined ? {} : { metadata: { rankKind: listing.rankKind } }),
    });

    const seller = resolveSeller(listing, deps.sellers);
    if (seller.kind === 'missing_external_id') {
      warnings.push(
        `seller skipped: missing external id (${listing.platform}:${listing.externalId})`,
      );
    }
    if (seller.kind === 'persisted') {
      accumulateSeller(sellerStats, listing, seller.id);
    }

    const existing = deps.listings.findByPlatformExternalId?.(listing.platform, listing.externalId);
    const record = deps.listings.upsert({
      id: existing?.id ?? newId(),
      platformId: listing.platform,
      ...(deps.marketId === undefined ? {} : { marketId: deps.marketId }),
      externalId: listing.externalId,
      url: listing.url,
      title: listing.title,
      ...(listing.description === undefined ? {} : { description: listing.description }),
      ...(listing.price === undefined
        ? {}
        : { price: listing.price.amount, currency: listing.price.currency }),
      ...(seller.kind === 'persisted' ? { sellerId: seller.id } : {}),
      ...(listing.category === undefined ? {} : { category: listing.category }),
      imageUrls: listing.images,
      attributes: listing.attributes,
      firstSeenAt: collectedAt,
      lastSeenAt: collectedAt,
    });

    persisted.push({
      listing,
      id: record.id,
      ...(adapterRaw === undefined ? {} : { raw: adapterRaw }),
    });
    allEvidence.push(...listingEvidence);

    const presentFields = ['title', 'url'];
    if (listing.price !== undefined) {
      presentFields.push('price');
    }
    if (listing.description !== undefined) {
      presentFields.push('description');
    }
    if (listing.rating !== undefined) {
      presentFields.push('rating');
    }
    if (listing.reviewCount !== undefined) {
      presentFields.push('reviewCount');
    }
    if (listing.seller !== undefined) {
      presentFields.push('seller');
    }
    if (listing.images.length > 0) {
      presentFields.push('images');
    }
    if (listing.category !== undefined) {
      presentFields.push('category');
    }

    const fieldConfidences: Record<string, number> = {};
    for (const entry of listingEvidence) {
      if (entry.fieldPath !== undefined && entry.confidence !== undefined) {
        fieldConfidences[entry.fieldPath] = entry.confidence;
      }
    }

    quality.push({
      platform: listing.platform,
      externalId: listing.externalId,
      quality: assessQuality({
        requiredFields: ['title', 'price', 'url'],
        presentFields,
        fieldConfidences,
        sourceType: deps.sourceType ?? 'marketplace',
        lastUpdatedAt: collectedAt,
        now: collectedAt,
      }),
    });

    if (deps.observations !== undefined) {
      const observationEvidence = (['price', 'rating', 'reviewCount', 'rank'] as const)
        .map((field) => listingEvidence.find((entry) => entry.fieldPath === field))
        .find((entry) => entry !== undefined);
      const built = tryBuildListingObservation({
        listingId: record.id,
        observedAt: collectedAt,
        sourceId: sourceId ?? listing.platform,
        ...(listing.price === undefined
          ? {}
          : { price: listing.price.amount, currency: listing.price.currency }),
        ...(listing.reviewCount === undefined ? {} : { reviewCount: listing.reviewCount }),
        ...(listing.rating === undefined ? {} : { rating: listing.rating }),
        ...(listing.searchPosition === undefined ? {} : { rank: listing.searchPosition }),
        ...(observationEvidence === undefined ? {} : { evidenceId: observationEvidence.id }),
      });

      if (built.observation === undefined) {
        warnings.push(
          `observation skipped: ${built.issues.map((issue) => issue.field).join(', ')} (${listing.platform}:${listing.externalId})`,
        );
      } else {
        for (const issue of built.issues) {
          warnings.push(`observation ${issue.field} dropped (${issue.message})`);
        }
        if (deps.observations.insertOrIgnore !== undefined) {
          const inserted = deps.observations.insertOrIgnore(built.observation);
          // Convention: insertOrIgnore returns undefined when the row already existed.
          if (inserted !== undefined) {
            observationCount += 1;
          }
        } else {
          deps.observations.insert(built.observation);
          observationCount += 1;
        }
      }
    }
  }

  if (deps.matches !== undefined && persisted.length > 0) {
    const matcher = new ProductMatcher(deps.matcherOptions ?? {});
    const inChunk = persisted.map(toMatchCandidate);
    const seenPairs = new Set<string>();
    const candidateLimit = deps.matchCandidateLimit ?? 50;

    for (const entry of persisted) {
      const source = toMatchCandidate(entry);
      const pool = new Map<string, MatchCandidate>();
      for (const candidate of inChunk) {
        if (candidate.listingId !== source.listingId) {
          pool.set(candidate.listingId, candidate);
        }
      }

      if (deps.matchCandidates !== undefined) {
        const stored = deps.matchCandidates.findCandidates({
          listingId: source.listingId,
          platform: entry.listing.platform,
          ...(entry.listing.category === undefined ? {} : { category: entry.listing.category }),
          limit: candidateLimit,
        });
        for (const candidate of stored) {
          if (candidate.listingId !== source.listingId) {
            pool.set(candidate.listingId, candidate);
          }
        }
      }

      for (const match of matcher.match(source, [...pool.values()])) {
        const pairKey = canonicalPairKey(match.sourceListingId, match.targetListingId);
        if (seenPairs.has(pairKey)) {
          continue;
        }
        seenPairs.add(pairKey);
        allMatches.push(match);
      }
    }

    if (allMatches.length > 0) {
      deps.matches.insertMany(allMatches);
    }
  }

  if (deps.reviews !== undefined && raw.reviews !== undefined) {
    const listingsByExternalId = new Map<string, { id: string }>();
    for (const entry of persisted) {
      if (!listingsByExternalId.has(entry.listing.externalId)) {
        listingsByExternalId.set(entry.listing.externalId, { id: entry.id });
      }
    }

    // Review-only chunks have no items, so resolve already-stored listings by
    // the chunk's platform before skipping a review as unjoinable.
    const reviewPlatform = raw.sourceId ?? deps.sourceId;

    for (const review of raw.reviews) {
      let target = listingsByExternalId.get(review.listingExternalId);
      if (target === undefined && reviewPlatform !== undefined) {
        const existing = deps.listings.findByPlatformExternalId?.(
          reviewPlatform,
          review.listingExternalId,
        );
        if (existing !== undefined) {
          target = { id: existing.id };
        }
      }
      if (target === undefined) {
        warnings.push(`review skipped: listing not found (${review.listingExternalId})`);
        continue;
      }
      if (!Number.isFinite(review.rating) || review.rating < 0 || review.rating > 5) {
        warnings.push(`review skipped: invalid rating (${review.externalId})`);
        continue;
      }
      allReviews.push({
        id: `review-${stableHash(`${target.id}\u0000${review.externalId}`).slice(0, 32)}`,
        listingId: target.id,
        externalId: review.externalId,
        rating: review.rating,
        content: review.content,
        ...(review.language === undefined ? {} : { language: review.language }),
        ...(review.country === undefined ? {} : { country: review.country }),
        createdAt: review.createdAt,
        collectedAt,
      });
    }
  }

  const uniqueReviews = deduplicateReviews(allReviews);

  if (deps.evidence !== undefined && allEvidence.length > 0) {
    deps.evidence.insertMany(allEvidence);
  }
  if (deps.reviews?.insertMany !== undefined && uniqueReviews.length > 0) {
    deps.reviews.insertMany(
      uniqueReviews.map((review) => ({
        id: review.id,
        listingId: review.listingId,
        externalId: review.externalId,
        rating: review.rating,
        content: review.content,
        ...(review.language === undefined ? {} : { language: review.language }),
        ...(review.country === undefined ? {} : { country: review.country }),
        createdAt: review.createdAt,
        collectedAt: review.collectedAt,
      })),
    );
  }

  persistSellerHistory(sellerStats, deps.sellers, collectedAt, sourceId, warnings);

  deps.chunks?.save?.({
    id: chunkId,
    sourceId: sourceId ?? 'unknown',
    payload: raw,
  });

  return {
    chunkId,
    skipped: false,
    listings: persisted.map((entry) => entry.listing),
    reviews: uniqueReviews,
    evidence: allEvidence,
    quality,
    matches: allMatches,
    warnings,
    counts: {
      listings: persisted.length,
      sellers: sellerDetailCount,
      observations: observationCount,
      reviews: uniqueReviews.length,
      evidence: allEvidence.length,
      matches: allMatches.length,
    },
  };
}
