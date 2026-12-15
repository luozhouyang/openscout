import type { ListingObservation, SellerObservation } from '@product-scout/contracts';
import { z } from 'zod';

import type { McpServices } from '../services.ts';
import { defineTool, type McpToolDefinition } from '../tool-registry.ts';
import {
  clampLimit,
  listingEvidenceIds,
  notFound,
  recordArtifact,
  resultSchema,
  toListingSummary,
  unsupported,
  uniqueStrings,
} from './helpers.ts';

const listingSummarySchema = z.object({
  id: z.string().min(1),
  platformId: z.string().min(1),
  externalId: z.string().min(1),
  title: z.string(),
  url: z.string(),
  lastSeenAt: z.string(),
  price: z.number().optional(),
  currency: z.string().optional(),
  sellerId: z.string().optional(),
  category: z.string().optional(),
});

const observationSchema = z.object({
  id: z.string().min(1),
  listingId: z.string().min(1),
  observedAt: z.string(),
  price: z.number().optional(),
  currency: z.string().optional(),
  reviewCount: z.number().optional(),
  rating: z.number().optional(),
  salesEstimate: z.number().optional(),
  revenueEstimate: z.number().optional(),
  rank: z.number().optional(),
  stockStatus: z.string().optional(),
  sourceId: z.string().min(1),
  evidenceId: z.string().optional(),
});

const sellerObservationSchema = z.object({
  id: z.string().min(1),
  sellerId: z.string().min(1),
  observedAt: z.string(),
  listingCount: z.number(),
  totalReviewCount: z.number(),
  averageRating: z.number(),
  sourceId: z.string().min(1),
  evidenceId: z.string().optional(),
});

function toObservation(observation: ListingObservation) {
  return {
    id: observation.id,
    listingId: observation.listingId,
    observedAt: observation.observedAt,
    sourceId: observation.sourceId,
    ...(observation.price === undefined ? {} : { price: observation.price }),
    ...(observation.currency === undefined ? {} : { currency: observation.currency }),
    ...(observation.reviewCount === undefined ? {} : { reviewCount: observation.reviewCount }),
    ...(observation.rating === undefined ? {} : { rating: observation.rating }),
    ...(observation.salesEstimate === undefined
      ? {}
      : { salesEstimate: observation.salesEstimate }),
    ...(observation.revenueEstimate === undefined
      ? {}
      : { revenueEstimate: observation.revenueEstimate }),
    ...(observation.rank === undefined ? {} : { rank: observation.rank }),
    ...(observation.stockStatus === undefined ? {} : { stockStatus: observation.stockStatus }),
    ...(observation.evidenceId === undefined ? {} : { evidenceId: observation.evidenceId }),
  };
}

function toSellerObservation(observation: SellerObservation) {
  return {
    id: observation.id,
    sellerId: observation.sellerId,
    observedAt: observation.observedAt,
    listingCount: observation.listingCount,
    totalReviewCount: observation.totalReviewCount,
    averageRating: observation.averageRating,
    sourceId: observation.sourceId,
    ...(observation.evidenceId === undefined ? {} : { evidenceId: observation.evidenceId }),
  };
}

export function marketplaceTools(services: McpServices): McpToolDefinition[] {
  return [
    defineTool({
      name: 'search_marketplace_products',
      description:
        'Search persisted marketplace listings by keyword. Returns listing summaries and the evidence ids attached to their observations.',
      mutates: false,
      input: z.object({
        query: z.string().min(1),
        platform: z.string().min(1).optional(),
        limit: z.number().int().positive().max(100).optional(),
        researchId: z.string().min(1).optional(),
      }),
      output: resultSchema({
        items: z.array(listingSummarySchema.extend({ evidenceIds: z.array(z.string().min(1)) })),
        total: z.number(),
      }),
      handler: async (input) => {
        const limit = clampLimit(input.limit, 20, 100);
        const platform = input.platform?.trim().toLowerCase();
        const warnings: string[] = [];
        const matches = services.listings.search(input.query, 100);
        const filtered =
          platform === undefined
            ? matches
            : matches.filter((listing) => listing.platformId.toLowerCase() === platform);
        if (platform !== undefined && filtered.length === 0 && matches.length > 0) {
          warnings.push(`no persisted listings matched platform "${platform}"`);
        }
        const items = filtered.slice(0, limit).map((listing) => {
          const evidenceIds = listingEvidenceIds(services, listing.id);
          if (evidenceIds.length === 0) {
            warnings.push(`listing ${listing.id} has no observation evidence`);
          }
          return { ...toListingSummary(listing), evidenceIds };
        });
        const output = {
          status: items.length > 0 ? ('ok' as const) : ('not_found' as const),
          warnings,
          evidenceIds: uniqueStrings(items.flatMap((item) => item.evidenceIds)),
          items,
          total: filtered.length,
        };
        await recordArtifact(
          services,
          input.researchId,
          'search_marketplace_products',
          'market',
          {
            query: input.query,
            ...(input.platform === undefined ? {} : { platform: input.platform }),
          },
          output,
        );
        return output;
      },
    }),

    defineTool({
      name: 'get_listing_detail',
      description:
        'Load one persisted listing, its latest observation snapshot, and the observation evidence ids behind it.',
      mutates: false,
      input: z.object({ listingId: z.string().min(1), researchId: z.string().min(1).optional() }),
      output: resultSchema({
        listing: listingSummarySchema,
        latestObservation: observationSchema.optional(),
        observationCount: z.number(),
      }),
      handler: async (input) => {
        const listing = services.listings.findById(input.listingId);
        if (listing === undefined) {
          return notFound(`listing not found: ${input.listingId}`);
        }
        const observations = services.observations.listByListing(listing.id);
        const latest = services.observations.latestForListing(listing.id);
        const evidenceIds = uniqueStrings(observations.map((entry) => entry.evidenceId));
        const output = {
          status: 'ok' as const,
          warnings:
            evidenceIds.length === 0 ? [`listing ${listing.id} has no observation evidence`] : [],
          evidenceIds,
          listing: toListingSummary(listing),
          ...(latest === undefined ? {} : { latestObservation: toObservation(latest) }),
          observationCount: observations.length,
        };
        await recordArtifact(
          services,
          input.researchId,
          'get_listing_detail',
          'market',
          { listingId: input.listingId },
          output,
        );
        return output;
      },
    }),

    defineTool({
      name: 'get_seller_detail',
      description:
        'Load one persisted seller by id or (platform, externalId), including repository aggregates and seller observations.',
      mutates: false,
      input: z
        .object({
          sellerId: z.string().min(1).optional(),
          platform: z.string().min(1).optional(),
          externalId: z.string().min(1).optional(),
          researchId: z.string().min(1).optional(),
        })
        .refine(
          (input) =>
            input.sellerId !== undefined ||
            (input.platform !== undefined && input.externalId !== undefined),
          { message: 'provide sellerId or both platform and externalId' },
        ),
      output: resultSchema({
        seller: z.object({
          id: z.string().min(1),
          platform: z.string().min(1),
          externalId: z.string().min(1),
          name: z.string().optional(),
          country: z.string().optional(),
          shopUrl: z.string().optional(),
          createdAt: z.string(),
          updatedAt: z.string(),
        }),
        stats: z.object({
          listingCount: z.number(),
          totalReviewCount: z.number(),
          averageRating: z.number().optional(),
        }),
        observations: z.array(sellerObservationSchema),
      }),
      handler: async (input) => {
        if (services.sellers === undefined) {
          const output = unsupported(['seller repository is not available in this deployment']);
          await recordArtifact(
            services,
            input.researchId,
            'get_seller_detail',
            'market',
            {
              ...(input.sellerId === undefined ? {} : { sellerId: input.sellerId }),
              ...(input.platform === undefined ? {} : { platform: input.platform }),
              ...(input.externalId === undefined ? {} : { externalId: input.externalId }),
            },
            output,
          );
          return output;
        }
        const seller =
          input.sellerId !== undefined
            ? services.sellers.findById(input.sellerId)
            : services.sellers.findByPlatformExternalId(
                input.platform as string,
                input.externalId as string,
              );
        if (seller === undefined) {
          return notFound(
            `seller not found: ${input.sellerId ?? `${input.platform}/${input.externalId}`}`,
          );
        }
        const stats = services.sellers.statsForSeller(seller.id);
        const observations = services.sellers.listObservations(seller.id);
        const evidenceIds = uniqueStrings(observations.map((entry) => entry.evidenceId));
        const output = {
          status: 'ok' as const,
          warnings:
            evidenceIds.length === 0 ? [`seller ${seller.id} has no observation evidence`] : [],
          evidenceIds,
          seller: {
            id: seller.id,
            platform: seller.platform,
            externalId: seller.externalId,
            createdAt: seller.createdAt,
            updatedAt: seller.updatedAt,
            ...(seller.name === undefined ? {} : { name: seller.name }),
            ...(seller.country === undefined ? {} : { country: seller.country }),
            ...(seller.shopUrl === undefined ? {} : { shopUrl: seller.shopUrl }),
          },
          stats: {
            listingCount: stats.listingCount,
            totalReviewCount: stats.totalReviewCount,
            ...(stats.averageRating === undefined ? {} : { averageRating: stats.averageRating }),
          },
          observations: observations.map(toSellerObservation),
        };
        await recordArtifact(
          services,
          input.researchId,
          'get_seller_detail',
          'market',
          { sellerId: seller.id },
          output,
        );
        return output;
      },
    }),

    defineTool({
      name: 'get_listing_reviews',
      description:
        'Return persisted reviews for one listing. Persisted review rows are used by competition analysis, but raw review listing is not exposed through this MCP tool yet.',
      mutates: false,
      input: z.object({ listingId: z.string().min(1), researchId: z.string().min(1).optional() }),
      output: resultSchema({}),
      handler: async (input) => {
        const output = unsupported([
          'raw review rows are consumed by analysis tools but are not listed by this tool yet',
          'no review rows were read or synthesized',
        ]);
        await recordArtifact(
          services,
          input.researchId,
          'get_listing_reviews',
          'market',
          { listingId: input.listingId },
          output,
        );
        return output;
      },
    }),

    defineTool({
      name: 'get_listing_observations',
      description:
        'List the append-only observation history for one listing, optionally restricted to a time range.',
      mutates: false,
      input: z.object({
        listingId: z.string().min(1),
        from: z.string().optional(),
        to: z.string().optional(),
        researchId: z.string().min(1).optional(),
      }),
      output: resultSchema({
        observations: z.array(observationSchema),
        count: z.number(),
      }),
      handler: async (input) => {
        const listing = services.listings.findById(input.listingId);
        if (listing === undefined) {
          return notFound(`listing not found: ${input.listingId}`);
        }
        const observations = services.observations.listByListing(listing.id, {
          ...(input.from === undefined ? {} : { from: input.from }),
          ...(input.to === undefined ? {} : { to: input.to }),
        });
        const output = {
          status: 'ok' as const,
          warnings: observations.length === 0 ? [`listing ${listing.id} has no observations`] : [],
          evidenceIds: uniqueStrings(observations.map((entry) => entry.evidenceId)),
          observations: observations.map(toObservation),
          count: observations.length,
        };
        await recordArtifact(
          services,
          input.researchId,
          'get_listing_observations',
          'market',
          {
            listingId: input.listingId,
            ...(input.from === undefined ? {} : { from: input.from }),
            ...(input.to === undefined ? {} : { to: input.to }),
          },
          output,
        );
        return output;
      },
    }),
  ];
}
