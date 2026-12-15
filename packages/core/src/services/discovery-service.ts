import { createHash } from 'node:crypto';

import type {
  DiscoveryNiche,
  DiscoveryRunInput,
  DiscoveryRunResult,
  DiscoveryRunSummary,
  Keyword,
  ListingObservation,
  NicheSummary,
} from '@product-scout/contracts';
import type { ListingRecord, ReviewRecord } from '@product-scout/database';
import { discoverProductOpportunities } from '@product-scout/intelligence';
import { newId } from '@product-scout/shared';

import {
  marketMatchesListing,
  resolveMarketDefinition,
  type MarketDefinition,
} from '../market/market-matching.ts';
import { buildOpportunityScoreDraft } from './opportunity-scoring.ts';
import {
  persistOpportunityDrafts,
  type NicheWriteRepositoryPort,
  type OpportunityWriteRepositoryPort,
} from './opportunity-writer.ts';

export interface DiscoveryNicheStorePort extends NicheWriteRepositoryPort {
  list(): Array<{
    id: string;
    name: string;
    description?: string | undefined;
    marketId?: string | undefined;
    keywordIds: string[];
    createdAt: string;
  }>;
  listListings(nicheId: string): string[];
}

export interface DiscoveryOpportunityStorePort extends OpportunityWriteRepositoryPort {
  listByNiche(nicheId: string): ReadonlyArray<{ id: string; confidence?: number | undefined }>;
}

export interface DiscoveryServiceDeps {
  listings: {
    list(): ListingRecord[];
    findById(id: string): ListingRecord | undefined;
  };
  observations: { latestForListing(listingId: string): ListingObservation | undefined };
  reviews: { listAll(limit?: number): ReviewRecord[] };
  niches: DiscoveryNicheStorePort;
  opportunities: DiscoveryOpportunityStorePort;
  keywords: {
    ensureKeyword(term: string, marketId?: string): Keyword;
    findById(id: string): Keyword | undefined;
  };
  products: { linkDerivedOpportunity(productId: string, opportunityId: string): boolean };
  trends?:
    | {
        getDiscoveryInput(input: { marketId: string; from?: string; to?: string }): {
          keywordObservations: Array<{
            keyword: string;
            observedAt: string;
            value: number;
            evidenceId?: string;
          }>;
          trendObservations: Array<{
            keyword: string;
            observedAt: string;
            value: number;
            evidenceId?: string;
          }>;
          warnings: string[];
        };
      }
    | undefined;
  runs: {
    save(input: DiscoveryRunSummary): void;
    findLatest(): DiscoveryRunSummary | undefined;
  };
  now?: () => string;
  createId?: () => string;
}

export const DEFAULT_MAX_LISTINGS = 500;
const REVIEW_LIMIT = 1000;
const WARNING = {
  localCorpusOnly: 'local_corpus_only',
  missingTrend: 'keyword_and_trend_observations_missing',
  reviewsUnavailable: 'reviews_unavailable',
  listingsWithoutEvidence: 'n_listings_without_evidence',
  noMatchingListings: 'no_matching_listings',
  noClusters: 'no_clusters_formed',
  listingsTruncated: 'listings_truncated',
  listingsWithoutProduct: 'listings_without_product',
  marketScopeRequiredForTrends: 'market_scope_required_for_trends',
  marketScopeUnresolved: 'market_scope_unresolved',
} as const;

function uniqueStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function cleanKeywords(values: readonly string[]): string[] {
  return uniqueStrings(values).filter((term) => term.length >= 3 && !/^\d+$/.test(term));
}

type ResolvedMarket = MarketDefinition & { id: string };

/**
 * Appends a resolved market unless an alias (for example GB/UK) already
 * represents the same market. Only definitions from MARKET_DEFINITIONS are
 * accepted; unknown ids contribute no market attribution.
 */
function addResolvedMarket(markets: ResolvedMarket[], candidate: ResolvedMarket): void {
  const duplicate = markets.some(
    (existing) =>
      marketMatchesListing({ marketId: candidate.id, currency: candidate.currency }, existing) ===
      'matched',
  );
  if (!duplicate) {
    markets.push(candidate);
  }
}

function resolveCanonicalMarket(raw: string | undefined): ResolvedMarket | undefined {
  return resolveMarketDefinition(raw);
}

function deterministicId(
  prefix: 'niche' | 'opportunity',
  identityKey: string,
  name: string,
): string {
  const digest = createHash('sha256').update(`${identityKey}\0${name}`).digest('hex').slice(0, 16);
  return `${prefix}-${digest}`;
}

export class DiscoveryService {
  private readonly now: () => string;
  private readonly createId: () => string;

  constructor(private readonly deps: DiscoveryServiceDeps) {
    this.now = deps.now ?? (() => new Date().toISOString());
    this.createId = deps.createId ?? newId;
  }

  discover(input: DiscoveryRunInput): DiscoveryRunResult {
    const platformFilter = input.platformId?.trim().toLowerCase();
    const queryFilter = input.query?.trim().toLowerCase();
    const all = this.deps.listings.list().filter((listing) => {
      if (platformFilter !== undefined && listing.platformId.toLowerCase() !== platformFilter)
        return false;
      if (queryFilter !== undefined && !listing.title.toLowerCase().includes(queryFilter))
        return false;
      return true;
    });
    const limit = input.maxListings ?? DEFAULT_MAX_LISTINGS;
    const listings = all.slice(0, limit);
    const warnings: string[] = [WARNING.localCorpusOnly];
    if (all.length > listings.length) warnings.push(WARNING.listingsTruncated);
    const scope = {
      ...(input.platformId === undefined ? {} : { platformId: input.platformId }),
      ...(input.query === undefined ? {} : { query: input.query }),
      ...(input.marketId === undefined ? {} : { marketId: input.marketId }),
      listingCount: listings.length,
      evidenceCoverage: 0,
      localCorpusOnly: true as const,
    };

    if (listings.length === 0) {
      warnings.push(WARNING.noMatchingListings);
      const empty: DiscoveryRunResult = {
        runId: this.createId(),
        discoveredAt: this.now(),
        scope,
        niches: [],
        warnings,
        stats: { listingsScanned: 0, listingsWithEvidence: 0, clusters: 0, productLinksAdded: 0 },
      };
      this.deps.runs.save({
        runId: empty.runId,
        discoveredAt: empty.discoveredAt,
        scope,
        warnings,
        stats: empty.stats,
        nicheIds: [],
      });
      return empty;
    }

    const listingById = new Map(listings.map((listing) => [listing.id, listing]));
    let listingsWithEvidence = 0;
    const discoveryListings = listings.map((listing) => {
      const latest = this.deps.observations.latestForListing(listing.id);
      const evidenceId = latest?.evidenceId?.trim();
      if (evidenceId !== undefined && evidenceId.length > 0) listingsWithEvidence += 1;
      return {
        id: listing.id,
        title: listing.title,
        ...(input.query === undefined ? {} : { keyword: input.query }),
        ...(latest?.reviewCount === undefined ? {} : { reviewCount: latest.reviewCount }),
        ...(evidenceId === undefined || evidenceId.length === 0 ? {} : { evidenceId }),
      };
    });
    scope.evidenceCoverage = listingsWithEvidence / listings.length;

    const reviews = this.deps.reviews
      .listAll(REVIEW_LIMIT)
      .filter((review) => listingById.has(review.listingId))
      .map((review) => ({
        id: review.id,
        listingId: review.listingId,
        rating: review.rating,
        content: review.content,
        ...(review.evidenceId === undefined ? {} : { evidenceId: review.evidenceId }),
      }));

    if (reviews.length === 0) warnings.push(WARNING.reviewsUnavailable);
    if (listingsWithEvidence < listings.length) warnings.push(WARNING.listingsWithoutEvidence);

    const marketId =
      input.marketId === undefined ? undefined : resolveCanonicalMarket(input.marketId)?.id;
    let keywordObservations: Array<{
      keyword: string;
      observedAt: string;
      value: number;
      evidenceId?: string;
    }> = [];
    let trendObservations: Array<{
      keyword: string;
      observedAt: string;
      value: number;
      evidenceId?: string;
    }> = [];
    if (input.marketId !== undefined && marketId === undefined) {
      warnings.push(WARNING.marketScopeUnresolved);
    } else if (marketId === undefined) {
      warnings.push(WARNING.marketScopeRequiredForTrends);
    } else if (this.deps.trends === undefined) {
      warnings.push(WARNING.missingTrend);
    } else {
      const discoveryInput = this.deps.trends.getDiscoveryInput({ marketId });
      keywordObservations = discoveryInput.keywordObservations;
      trendObservations = discoveryInput.trendObservations;
      warnings.push(...discoveryInput.warnings);
      if (keywordObservations.length === 0 && trendObservations.length === 0) {
        warnings.push(WARNING.missingTrend);
      }
    }

    const results = discoverProductOpportunities({
      listings: discoveryListings,
      reviews,
      keywordObservations,
      trendObservations,
      options: {
        ...(input.minClusterSize === undefined ? {} : { minClusterSize: input.minClusterSize }),
        ...(input.similarityThreshold === undefined
          ? {}
          : { similarityThreshold: input.similarityThreshold }),
      },
    });
    if (results.length === 0) warnings.push(WARNING.noClusters);

    // Entity identity only depends on the platforms of the cluster listings plus
    // the normalized niche name; query/market/filters stay run scope metadata so
    // rerunning with different filters updates the same niche and opportunity.
    // Explicit market attribution comes only from canonical definitions; an
    // unknown input id stays visible in raw scope for audit but is never turned
    // into a fabricated target market. Unknown listing ids are ignored too.
    const explicitMarket = resolveCanonicalMarket(input.marketId);
    const markets = explicitMarket === undefined ? [] : [explicitMarket.id];
    const platforms = uniqueStrings(listings.map((listing) => listing.platformId));

    const prepared = results.map((result) => {
      const normalizedName = result.nicheName.trim().toLowerCase();
      const nichePlatforms = uniqueStrings(
        result.listingIds
          .map((listingId) => listingById.get(listingId)?.platformId)
          .filter((value): value is string => value !== undefined),
      ).sort();
      const identityKey =
        nichePlatforms.length > 0 ? nichePlatforms.join('+') : (platformFilter ?? '*');
      const id = deterministicId('niche', identityKey, normalizedName);
      const opportunityId = deterministicId('opportunity', identityKey, normalizedName);
      const keywords = cleanKeywords(result.keywords);
      const demandEvidence = uniqueStrings(result.demandSignals.map((signal) => signal.evidenceId));
      // confidence is not a dimension score: scoring is recomputed from real
      // evidence by the scoring service, so only evidence links are recorded.
      const scored = buildOpportunityScoreDraft({
        opportunityId,
        confidence: result.confidence,
        dimensions: {},
      });
      const listingIds = uniqueStrings(result.listingIds);
      const resolvedMarkets: ResolvedMarket[] = [];
      if (explicitMarket !== undefined) {
        addResolvedMarket(resolvedMarkets, explicitMarket);
      }
      for (const listingId of listingIds) {
        const definition = resolveCanonicalMarket(listingById.get(listingId)?.marketId);
        if (definition !== undefined) {
          addResolvedMarket(resolvedMarkets, definition);
        }
      }
      const resultMarkets = resolvedMarkets.map((definition) => definition.id);
      const productIds = uniqueStrings(
        listingIds
          .map((listingId) => listingById.get(listingId)?.productId)
          .filter((productId): productId is string => productId !== undefined),
      );
      return {
        result,
        id,
        opportunityId,
        keywords,
        demandEvidence,
        scored,
        listingIds,
        productIds,
        resultMarkets,
      };
    });

    if (prepared.length > 0) {
      persistOpportunityDrafts(
        {
          opportunities: this.deps.opportunities,
          niches: this.deps.niches,
          keywords: this.deps.keywords,
        },
        {
          markets,
          platforms,
          evidenceIds: uniqueStrings(prepared.flatMap((entry) => entry.demandEvidence)),
          opportunities: prepared.map((entry) => ({
            id: entry.opportunityId,
            nicheId: entry.id,
            name: entry.result.nicheName,
            description: entry.result.opportunityHypothesis,
            status: 'candidate',
            confidence: entry.result.confidence,
            targetMarkets: entry.resultMarkets,
            platforms,
            ...(entry.scored.score === undefined ? {} : { score: entry.scored.score }),
            scores: entry.scored.scoreDrafts,
            evidence: entry.demandEvidence.map((evidenceId) => ({
              evidenceId,
              dimension: 'demand' as const,
            })),
          })),
          niches: prepared.map((entry) => ({
            id: entry.id,
            name: entry.result.nicheName,
            description: entry.result.opportunityHypothesis,
            marketIds: entry.resultMarkets,
            keywords: entry.keywords,
            listingIds: entry.listingIds,
          })),
        },
      );
    }

    const ungrouped = listings.filter((listing) => listing.productId === undefined).length;
    if (ungrouped > 0) warnings.push(WARNING.listingsWithoutProduct);

    let productLinksAdded = 0;
    for (const entry of prepared) {
      for (const productId of entry.productIds) {
        if (this.deps.products.linkDerivedOpportunity(productId, entry.opportunityId)) {
          productLinksAdded += 1;
        }
      }
    }

    const niches: DiscoveryNiche[] = prepared.map((entry) => ({
      id: entry.id,
      name: entry.result.nicheName,
      ...(entry.result.opportunityHypothesis === ''
        ? {}
        : { description: entry.result.opportunityHypothesis }),
      keywords: entry.keywords,
      listingIds: entry.listingIds,
      productIds: entry.productIds,
      trendDirection: entry.result.trendDirection,
      opportunityHypothesis: entry.result.opportunityHypothesis,
      confidence: entry.result.confidence,
      evidenceIds: entry.demandEvidence,
      opportunityId: entry.opportunityId,
      ...(entry.scored.score === undefined ? {} : { opportunityScore: entry.scored.score }),
      scoreStatus: entry.scored.breakdown.status,
      missingData: entry.scored.breakdown.missingData,
    }));

    const result: DiscoveryRunResult = {
      runId: this.createId(),
      discoveredAt: this.now(),
      scope,
      niches,
      warnings,
      stats: {
        listingsScanned: listings.length,
        listingsWithEvidence,
        clusters: prepared.length,
        productLinksAdded,
      },
    };
    this.deps.runs.save({
      runId: result.runId,
      discoveredAt: result.discoveredAt,
      scope: result.scope,
      stats: result.stats,
      warnings: result.warnings,
      nicheIds: result.niches.map((niche) => niche.id),
    });
    return result;
  }

  getLastRun(): DiscoveryRunSummary | null {
    return this.deps.runs.findLatest() ?? null;
  }

  listNiches(): NicheSummary[] {
    return this.deps.niches.list().map((niche) => {
      const keywords = niche.keywordIds
        .map((keywordId) => this.deps.keywords.findById(keywordId)?.term)
        .filter((term): term is string => term !== undefined && term.length > 0);
      const listingIds = this.deps.niches.listListings(niche.id);
      const productIds = uniqueStrings(
        listingIds
          .map((listingId) => this.deps.listings.findById(listingId)?.productId)
          .filter((productId): productId is string => productId !== undefined),
      );
      const linked = this.deps.opportunities.listByNiche(niche.id);
      const confidences = linked
        .map((opportunity) => opportunity.confidence)
        .filter((value): value is number => value !== undefined);
      return {
        id: niche.id,
        name: niche.name,
        ...(niche.description === undefined ? {} : { description: niche.description }),
        ...(niche.marketId === undefined ? {} : { marketId: niche.marketId }),
        keywords,
        productCount: productIds.length,
        keywordCount: niche.keywordIds.length,
        listingCount: listingIds.length,
        opportunityCount: linked.length,
        ...(confidences.length === 0 ? {} : { confidence: Math.max(...confidences) }),
        createdAt: niche.createdAt,
      };
    });
  }
}
