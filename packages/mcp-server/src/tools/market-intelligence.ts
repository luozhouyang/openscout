import {
  computeObservationTrend,
  marketMatchesListing,
  resolveMarketDefinition,
  type ListingRecord,
  type PersistOpportunityDraft,
} from '@product-scout/core';
import { newId } from '@product-scout/shared';
import { z } from 'zod';

import type { McpServices } from '../services.ts';
import { defineTool, type McpToolDefinition } from '../tool-registry.ts';
import {
  clampLimit,
  collectEvidenceIds,
  listingEvidenceIds,
  recordArtifact,
  resultSchema,
  uniqueStrings,
} from './helpers.ts';

const analysisSchema = z.record(z.string(), z.unknown());

const sellerConcentrationSchema = z.object({
  sellers: z.array(
    z.object({
      sellerId: z.string().min(1),
      sellerName: z.string().optional(),
      listingCount: z.number(),
      observedReviewCount: z.number(),
      share: z.number(),
      evidenceIds: z.array(z.string().min(1)),
    }),
  ),
  sellerCount: z.number(),
  observedSellerCount: z.number(),
  totalReviewCount: z.number(),
  hhi: z.number(),
  topShare: z.number(),
});

const REVIEW_ROWS_UNAVAILABLE_WARNING =
  'review rows are not available; review volume uses declared observation counts when present';
const GAP_REVIEW_ROWS_UNAVAILABLE_WARNING =
  'review rows are not available; review-based gap signals are omitted';

function collectListingReviews(
  services: McpServices,
  listings: readonly ListingRecord[],
): {
  reviews: Array<{ id: string; listingId: string; content: string }>;
  evidenceIds: string[];
} {
  const rows = listings.flatMap((listing) =>
    (services.reviews?.listByListing(listing.id) ?? []).map((review) => ({
      id: review.id,
      listingId: listing.id,
      content: review.content,
      ...(review.evidenceId === undefined ? {} : { evidenceId: review.evidenceId }),
    })),
  );
  return {
    reviews: rows.map((row) => ({ id: row.id, listingId: row.listingId, content: row.content })),
    evidenceIds: uniqueStrings(rows.map((row) => row.evidenceId)),
  };
}

interface SellerBucket {
  sellerId: string;
  listingCount: number;
  observedReviewCount: number;
  evidenceIds: string[];
}

function defaultPeriod(services: McpServices): { start: string; end: string } {
  const end = (services.now ?? (() => new Date()))();
  const start = new Date(end.getTime() - 90 * 24 * 60 * 60 * 1000);
  return { start: start.toISOString(), end: end.toISOString() };
}

function latestReviewCount(services: McpServices, listing: ListingRecord): number | undefined {
  return services.observations.latestForListing(listing.id)?.reviewCount;
}

function toCompetitionListing(services: McpServices, listing: ListingRecord) {
  const latest = services.observations.latestForListing(listing.id);
  const price = latest?.price ?? listing.price;
  const currency = latest?.currency ?? listing.currency;
  const sellerName =
    listing.sellerId === undefined ? undefined : services.sellers?.findById(listing.sellerId)?.name;
  return {
    id: listing.id,
    platform: listing.platformId,
    externalId: listing.externalId,
    title: listing.title,
    ...(price === undefined
      ? {}
      : { price: { amount: price, ...(currency === undefined ? {} : { currency }) } }),
    ...(latest?.reviewCount === undefined ? {} : { reviewCount: latest.reviewCount }),
    ...(listing.sellerId === undefined
      ? {}
      : {
          seller: {
            externalId: listing.sellerId,
            ...(sellerName === undefined ? {} : { name: sellerName }),
          },
        }),
    ...(Object.keys(listing.attributes).length === 0 ? {} : { attributes: listing.attributes }),
  };
}

interface SearchCorpusResult {
  listings: ListingRecord[];
  legacyFallbackCount: number;
  warnings: string[];
}

function searchCorpus(
  services: McpServices,
  input: {
    query: string;
    market?: string | undefined;
    platform?: string | undefined;
    limit?: number | undefined;
  },
): SearchCorpusResult {
  const limit = clampLimit(input.limit, 50, 200);
  const platform = input.platform?.trim().toLowerCase();
  const definition = resolveMarketDefinition(input.market);
  const warnings: string[] = [];
  if (input.market !== undefined && definition === undefined) {
    warnings.push(`unsupported market "${input.market}"; no listings were analyzed`);
  }
  let legacyFallbackCount = 0;
  const listings = services.listings
    .search(input.query, limit)
    .filter((listing) => platform === undefined || listing.platformId.toLowerCase() === platform)
    .filter((listing) => {
      if (input.market === undefined) return true;
      if (definition === undefined) return false;
      const match = marketMatchesListing(listing, definition);
      if (match === 'legacy') legacyFallbackCount += 1;
      return match !== 'other';
    });
  if (legacyFallbackCount > 0) {
    warnings.push(
      `${legacyFallbackCount} listing(s) have no market id and were matched by currency fallback`,
    );
  }
  return { listings, legacyFallbackCount, warnings };
}

function notFoundForQuery<T extends Record<string, unknown>>(
  query: string,
  market: string | undefined,
  search: SearchCorpusResult,
  extra: T,
) {
  const warnings = [
    `no persisted listings matched "${query}"`,
    ...search.warnings,
    ...(market === undefined
      ? []
      : [`no listings tagged with market ${market} (or legacy currency fallback)`]),
  ];
  return {
    status: 'not_found' as const,
    warnings: uniqueStrings(warnings),
    evidenceIds: [],
    ...extra,
  };
}

export function marketIntelligenceTools(services: McpServices): McpToolDefinition[] {
  return [
    defineTool({
      name: 'estimate_market_demand',
      description:
        'Estimate demand signals for persisted listings using the deterministic market-validation engine. Keyword search volume and sales estimates remain unavailable, so results are partial by design.',
      mutates: false,
      input: z.object({
        query: z.string().min(1),
        market: z.string().min(1),
        nicheId: z.string().min(1).optional(),
        platform: z.string().min(1).optional(),
        limit: z.number().int().positive().max(200).optional(),
        period: z.object({ start: z.string().min(1), end: z.string().min(1) }).optional(),
        currency: z.string().length(3).optional(),
        researchId: z.string().min(1).optional(),
      }),
      output: resultSchema({
        analysis: analysisSchema,
        listingCount: z.number(),
      }),
      handler: async (input) => {
        const search = searchCorpus(services, input);
        const listings = search.listings;
        if (listings.length === 0) {
          return notFoundForQuery(input.query, input.market, search, {
            analysis: {},
            listingCount: 0,
          });
        }
        const period = input.period ?? defaultPeriod(services);
        const listingObservations = listings.map((listing) => {
          const latest = services.observations.latestForListing(listing.id);
          const price = latest?.price ?? listing.price;
          const evidenceIds = listingEvidenceIds(services, listing.id);
          return {
            ...(latest?.reviewCount === undefined ? {} : { reviewCount: latest.reviewCount }),
            ...(price === undefined ? {} : { price }),
            ...(evidenceIds.length === 0 ? {} : { evidenceIds }),
          };
        });
        const metrics = services.intelligence.validateMarket({
          nicheId: input.nicheId ?? `query:${input.query}`,
          market: input.market,
          period,
          listings: listingObservations,
          keywordObservations: [],
          salesEstimates: [],
          evidenceIds: uniqueStrings(
            listings.flatMap((listing) => listingEvidenceIds(services, listing.id)),
          ),
          ...(input.currency === undefined ? {} : { currency: input.currency }),
        });
        const warnings = [...search.warnings, ...metrics.warnings];
        if (metrics.searchDemand === undefined) {
          warnings.push('keyword search-volume observations are not available');
        }
        if (metrics.estimatedSales === undefined) {
          warnings.push('sales estimates are not available');
        }
        const output = {
          status: 'ok' as const,
          warnings: uniqueStrings(warnings),
          evidenceIds: uniqueStrings([
            ...collectEvidenceIds(metrics),
            ...listings.flatMap((listing) => listingEvidenceIds(services, listing.id)),
          ]),
          analysis: metrics as unknown as Record<string, unknown>,
          listingCount: listings.length,
        };
        await recordArtifact(
          services,
          input.researchId,
          'estimate_market_demand',
          'market',
          {
            query: input.query,
            market: input.market,
            ...(input.nicheId === undefined ? {} : { nicheId: input.nicheId }),
            ...(input.platform === undefined ? {} : { platform: input.platform }),
          },
          output,
        );
        return output;
      },
    }),

    defineTool({
      name: 'analyze_market_growth',
      description:
        'Measure observed growth from persisted listing observations over the period. Uses a listing-observation proxy based on review counts, not platform sales.',
      mutates: false,
      input: z.object({
        query: z.string().min(1),
        market: z.string().min(1),
        period: z.object({ start: z.string().min(1), end: z.string().min(1) }).optional(),
        researchId: z.string().min(1).optional(),
      }),
      output: resultSchema({
        analysis: analysisSchema.optional(),
        method: z.literal('listing_observation_proxy').optional(),
      }),
      handler: async (input) => {
        const search = searchCorpus(services, input);
        const listings = search.listings;
        if (listings.length === 0) {
          return notFoundForQuery(input.query, input.market, search, {});
        }
        const period = input.period ?? defaultPeriod(services);
        const observations = listings.flatMap((listing) =>
          services.observations
            .listByListing(listing.id, { from: period.start, to: period.end })
            .map((observation) => ({
              listingId: listing.id,
              observedAt: observation.observedAt,
              ...(observation.reviewCount === undefined
                ? {}
                : { reviewCount: observation.reviewCount }),
              ...(observation.evidenceId === undefined
                ? {}
                : { evidenceId: observation.evidenceId }),
            })),
        );
        const observedTrend = computeObservationTrend({ period, observations });
        const warnings = uniqueStrings([
          ...search.warnings,
          'observed growth is a listing-observation proxy, not platform sales',
          ...observedTrend.warnings,
        ]);
        const output = {
          status:
            observedTrend.status === 'insufficient_data'
              ? ('insufficient_data' as const)
              : ('ok' as const),
          warnings,
          evidenceIds: observedTrend.evidenceIds,
          analysis: observedTrend as unknown as Record<string, unknown>,
          method: 'listing_observation_proxy' as const,
        };
        await recordArtifact(
          services,
          input.researchId,
          'analyze_market_growth',
          'market',
          {
            query: input.query,
            market: input.market,
            ...(input.period === undefined ? {} : { period: input.period }),
          },
          output,
        );
        return output;
      },
    }),

    defineTool({
      name: 'analyze_competition',
      description:
        'Analyze competition for persisted listings: price distribution, concentration, top products/sellers and differentiation gaps. Uses persisted review rows when available; otherwise declared observation review counts are used when present.',
      mutates: false,
      input: z.object({
        query: z.string().min(1),
        market: z.string().min(1).optional(),
        platform: z.string().min(1).optional(),
        nicheId: z.string().min(1).optional(),
        limit: z.number().int().positive().max(200).optional(),
        researchId: z.string().min(1).optional(),
      }),
      output: resultSchema({
        analysis: analysisSchema,
        listingCount: z.number(),
      }),
      handler: async (input) => {
        const search = searchCorpus(services, input);
        const listings = search.listings;
        if (listings.length === 0) {
          return notFoundForQuery(input.query, input.market, search, {
            analysis: {},
            listingCount: 0,
          });
        }
        const { reviews, evidenceIds: reviewEvidence } = collectListingReviews(services, listings);
        const result = services.intelligence.analyzeCompetition({
          nicheId: input.nicheId ?? `query:${input.query}`,
          listings: listings.map((listing) => toCompetitionListing(services, listing)),
          ...(reviews.length === 0 ? {} : { reviews }),
          evidenceIds: listings.flatMap((listing) => listingEvidenceIds(services, listing.id)),
        });
        const warnings = [
          ...search.warnings,
          ...(result.warnings ?? []).map((warning) => warning.message),
          ...(reviews.length === 0 ? [REVIEW_ROWS_UNAVAILABLE_WARNING] : []),
        ];
        const output = {
          status: 'ok' as const,
          warnings: uniqueStrings(warnings),
          evidenceIds: uniqueStrings([
            ...result.evidenceIds,
            ...collectEvidenceIds(result),
            ...reviewEvidence,
            ...listings.flatMap((listing) => listingEvidenceIds(services, listing.id)),
          ]),
          analysis: result as unknown as Record<string, unknown>,
          listingCount: listings.length,
        };
        await recordArtifact(
          services,
          input.researchId,
          'analyze_competition',
          'competition',
          {
            query: input.query,
            ...(input.market === undefined ? {} : { market: input.market }),
            ...(input.platform === undefined ? {} : { platform: input.platform }),
            ...(input.nicheId === undefined ? {} : { nicheId: input.nicheId }),
          },
          output,
        );
        return output;
      },
    }),

    defineTool({
      name: 'analyze_seller_concentration',
      description:
        'Compute seller concentration on the observable review volume across persisted listings. HHI uses the 0–10,000 scale and never implies sales share.',
      mutates: false,
      input: z.object({
        query: z.string().min(1),
        market: z.string().min(1).optional(),
        platform: z.string().min(1).optional(),
        limit: z.number().int().positive().max(200).optional(),
        researchId: z.string().min(1).optional(),
      }),
      output: resultSchema({
        concentration: sellerConcentrationSchema,
      }),
      handler: async (input) => {
        const search = searchCorpus(services, input);
        const listings = search.listings;
        if (listings.length === 0) {
          return notFoundForQuery(input.query, input.market, search, {
            concentration: {
              sellers: [],
              sellerCount: 0,
              observedSellerCount: 0,
              totalReviewCount: 0,
              hhi: 0,
              topShare: 0,
            },
          });
        }
        const buckets = new Map<string, SellerBucket>();
        const warnings: string[] = [...search.warnings];
        let listingsWithoutSeller = 0;
        for (const listing of listings) {
          if (listing.sellerId === undefined) {
            listingsWithoutSeller += 1;
            continue;
          }
          const bucket = buckets.get(listing.sellerId) ?? {
            sellerId: listing.sellerId,
            listingCount: 0,
            observedReviewCount: 0,
            evidenceIds: [],
          };
          bucket.listingCount += 1;
          bucket.observedReviewCount += latestReviewCount(services, listing) ?? 0;
          bucket.evidenceIds.push(...listingEvidenceIds(services, listing.id));
          buckets.set(listing.sellerId, bucket);
        }
        if (listingsWithoutSeller > 0) {
          warnings.push(`${listingsWithoutSeller} listing(s) have no seller id and are excluded`);
        }
        const sellers = [...buckets.values()].sort((left, right) =>
          left.sellerId.localeCompare(right.sellerId),
        );
        const totalReviewCount = sellers.reduce(
          (sum, seller) => sum + seller.observedReviewCount,
          0,
        );
        if (totalReviewCount === 0) {
          warnings.push('no observable review counts; concentration is reported as 0');
        }
        const shares = sellers.map((seller) =>
          totalReviewCount === 0 ? 0 : seller.observedReviewCount / totalReviewCount,
        );
        const hhi = shares.reduce((sum, share) => sum + share * share, 0) * 10_000;
        const topShare = [...shares]
          .sort((left, right) => right - left)
          .slice(0, 5)
          .reduce((sum, share) => sum + share, 0);
        const outputSellers = sellers.map((seller, index) => {
          const name = services.sellers?.findById(seller.sellerId)?.name;
          return {
            sellerId: seller.sellerId,
            ...(name === undefined ? {} : { sellerName: name }),
            listingCount: seller.listingCount,
            observedReviewCount: seller.observedReviewCount,
            share: shares[index] ?? 0,
            evidenceIds: uniqueStrings(seller.evidenceIds),
          };
        });
        const output = {
          status: 'ok' as const,
          warnings: uniqueStrings(warnings),
          evidenceIds: uniqueStrings(sellers.flatMap((seller) => seller.evidenceIds)),
          concentration: {
            sellers: outputSellers,
            sellerCount: sellers.length,
            observedSellerCount: sellers.filter((seller) => seller.observedReviewCount > 0).length,
            totalReviewCount,
            hhi,
            topShare,
          },
        };
        await recordArtifact(
          services,
          input.researchId,
          'analyze_seller_concentration',
          'competition',
          {
            query: input.query,
            ...(input.market === undefined ? {} : { market: input.market }),
            ...(input.platform === undefined ? {} : { platform: input.platform }),
          },
          output,
        );
        return output;
      },
    }),

    defineTool({
      name: 'discover_product_gaps',
      description:
        'Derive deterministic product-gap candidates (price bands, attribute gaps, review themes) from persisted listing competition analysis.',
      mutates: false,
      input: z.object({
        query: z.string().min(1),
        market: z.string().min(1).optional(),
        platform: z.string().min(1).optional(),
        nicheId: z.string().min(1).optional(),
        limit: z.number().int().positive().max(200).optional(),
        researchId: z.string().min(1).optional(),
      }),
      output: resultSchema({
        gaps: z.array(z.string()),
        priceDistribution: analysisSchema.optional(),
        opportunityIds: z.array(z.string().min(1)).optional(),
      }),
      handler: async (input) => {
        const search = searchCorpus(services, input);
        const listings = search.listings;
        if (listings.length === 0) {
          return notFoundForQuery(input.query, input.market, search, {
            gaps: [],
          });
        }
        const { reviews, evidenceIds: reviewEvidence } = collectListingReviews(services, listings);
        const result = services.intelligence.analyzeCompetition({
          nicheId: input.nicheId ?? `query:${input.query}`,
          listings: listings.map((listing) => toCompetitionListing(services, listing)),
          ...(reviews.length === 0 ? {} : { reviews }),
          evidenceIds: listings.flatMap((listing) => listingEvidenceIds(services, listing.id)),
        });
        const evidenceIds = uniqueStrings([
          ...result.evidenceIds,
          ...collectEvidenceIds(result),
          ...reviewEvidence,
          ...listings.flatMap((listing) => listingEvidenceIds(services, listing.id)),
        ]);
        const output = {
          status: 'ok' as const,
          warnings: uniqueStrings([
            ...search.warnings,
            ...(result.warnings ?? []).map((warning) => warning.message),
            ...(reviews.length === 0 ? [GAP_REVIEW_ROWS_UNAVAILABLE_WARNING] : []),
            'gaps are deterministic observations from current listing data, not generated recommendations',
          ]),
          evidenceIds,
          gaps: result.differentiationOpportunities,
          priceDistribution: result.priceDistribution as unknown as Record<string, unknown>,
        };
        await recordArtifact(
          services,
          input.researchId,
          'discover_product_gaps',
          'competition',
          {
            query: input.query,
            ...(input.market === undefined ? {} : { market: input.market }),
            ...(input.platform === undefined ? {} : { platform: input.platform }),
            ...(input.nicheId === undefined ? {} : { nicheId: input.nicheId }),
          },
          output,
        );
        if (input.researchId === undefined) {
          return output;
        }
        const drafts: PersistOpportunityDraft[] = output.gaps
          .filter((gap) => gap.trim().length > 0)
          .map((gap) => ({
            id: newId(),
            name: gap,
            description: `Product gap for "${input.query}": ${gap}`,
            status: 'candidate',
            scores: [],
            evidence: evidenceIds.map((evidenceId) => ({
              evidenceId,
              dimension: 'competition' as const,
            })),
          }));
        if (drafts.length > 0) {
          services.runs.persistOpportunities(input.researchId, drafts, evidenceIds);
        }
        return { ...output, opportunityIds: drafts.map((draft) => draft.id) };
      },
    }),
  ];
}
