import { z } from 'zod';

import {
  ConfidenceSchema,
  CurrencySchema,
  IdSchema,
  IsoDateSchema,
  JsonObjectSchema,
  NonNegativeIntSchema,
  NonNegativeNumberSchema,
  UrlSchema,
} from '../schemas/primitives.ts';
import { AuthStateSchema } from './auth.ts';
import { KeywordSerpResultTypeSchema } from './keyword.ts';

export const ProductTypeSchema = z.enum(['physical', 'digital', 'handmade', 'pod', 'unknown']);

export type ProductType = z.infer<typeof ProductTypeSchema>;

export const ProductSchema = z.object({
  id: IdSchema,
  canonicalName: z.string().min(1),
  description: z.string().optional(),
  categoryId: IdSchema.optional(),
  attributes: JsonObjectSchema,
  productType: ProductTypeSchema,
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
});

export type Product = z.infer<typeof ProductSchema>;

/** Seller summary joined into a persisted listing for display. */
export const ListingSellerSummarySchema = z.object({
  id: IdSchema,
  platform: z.string().min(1).optional(),
  name: z.string().max(500).optional(),
  shopUrl: UrlSchema.optional(),
  logoUrl: UrlSchema.optional(),
});

export type ListingSellerSummary = z.infer<typeof ListingSellerSummarySchema>;

export const PlatformListingSchema = z.object({
  id: IdSchema,
  productId: IdSchema.optional(),
  platform: z.string().min(1),
  marketId: z.string().min(1).max(16).optional(),
  externalId: z.string().min(1),
  url: UrlSchema,
  title: z.string().min(1),
  description: z.string().optional(),
  price: NonNegativeNumberSchema.optional(),
  currency: CurrencySchema.optional(),
  sellerId: IdSchema.optional(),
  /** Joined from the local seller row; absent when the listing has no seller id. */
  seller: ListingSellerSummarySchema.optional(),
  category: z.string().optional(),
  imageUrls: z.array(UrlSchema),
  attributes: JsonObjectSchema,
  firstSeenAt: IsoDateSchema,
  lastSeenAt: IsoDateSchema,
});

export type PlatformListing = z.infer<typeof PlatformListingSchema>;

/**
 * One 1–5 star bucket. Platforms sometimes expose only percentages and
 * sometimes exact counts, so each bucket records whichever fields exist.
 */
export const RatingDistributionBucketSchema = z.object({
  rating: z.number().int().min(1).max(5),
  /** Normalized share of ratings in this bucket, 0–1. */
  ratio: z.number().min(0).max(1).optional(),
  /** Exact count when the platform declares one; absent otherwise. */
  count: NonNegativeIntSchema.optional(),
});

export type RatingDistributionBucket = z.infer<typeof RatingDistributionBucketSchema>;

export const ListingSellerRefSchema = z.object({
  externalId: z.string().min(1),
  name: z.string().optional(),
});

export type ListingSellerRef = z.infer<typeof ListingSellerRefSchema>;

/** Full listing payload returned by a platform adapter's detail extraction. */
export const ListingDetailSchema = PlatformListingSchema.extend({
  images: z.array(UrlSchema),
  seller: ListingSellerRefSchema.optional(),
  rating: z.number().min(0).max(5).optional(),
  reviewCount: z.number().int().nonnegative().optional(),
  /** Product-scoped rating histogram declared on the listing page when present. */
  ratingDistribution: z.array(RatingDistributionBucketSchema).optional(),
});

export type ListingDetail = z.infer<typeof ListingDetailSchema>;

export const ProductMatchTypeSchema = z.enum([
  'same_product',
  'similar_product',
  'same_product_concept',
]);

export const ProductMatchingMethodSchema = z.enum([
  'manual',
  'attribute',
  'text_similarity',
  'image_similarity',
  'ai',
]);

export const ProductMatchSchema = z.object({
  id: IdSchema,
  sourceListingId: IdSchema,
  targetListingId: IdSchema,
  matchType: ProductMatchTypeSchema,
  confidence: ConfidenceSchema,
  matchingMethod: ProductMatchingMethodSchema,
  reviewedAt: IsoDateSchema.optional(),
});

export type ProductMatch = z.infer<typeof ProductMatchSchema>;

export const ProductCategorySchema = z.object({
  id: IdSchema,
  name: z.string().min(1),
  parentId: IdSchema.optional(),
});

export type ProductCategory = z.infer<typeof ProductCategorySchema>;

/** Normalized listing shape produced by the data engine. */
export const NormalizedListingSchema = z.object({
  platform: z.string().min(1),
  externalId: z.string().min(1),
  title: z.string().min(1),
  description: z.string().optional(),
  url: UrlSchema,
  price: z
    .object({
      amount: NonNegativeNumberSchema,
      currency: CurrencySchema,
    })
    .optional(),
  rating: z.number().min(0).max(5).optional(),
  reviewCount: z.number().int().nonnegative().optional(),
  seller: z
    .object({
      externalId: z.string().min(1),
      name: z.string().optional(),
    })
    .optional(),
  images: z.array(UrlSchema),
  category: z.string().optional(),
  /** Position on the search-results page when captured from search. */
  searchPosition: z.number().int().positive().optional(),
  /** Slot type the position refers to (organic or sponsored). */
  searchResultType: KeywordSerpResultTypeSchema.optional(),
  /** Semantics of the rank when captured (search position, BSR, category). */
  rankKind: z.string().min(1).optional(),
  attributes: JsonObjectSchema,
  source: z.object({
    sourceUrl: UrlSchema,
    collectedAt: IsoDateSchema,
    extractionMethod: z.string().min(1),
    /** Page-level login state when the record was collected. Not a credential. */
    authState: AuthStateSchema.optional(),
  }),
});

export type NormalizedListing = z.infer<typeof NormalizedListingSchema>;

/** Per-record data quality signals. */
export const DataQualitySchema = z.object({
  completeness: ConfidenceSchema,
  freshness: ConfidenceSchema,
  sourceReliability: ConfidenceSchema,
  confidence: ConfidenceSchema,
  warnings: z.array(z.string()),
});

export type DataQuality = z.infer<typeof DataQualitySchema>;
