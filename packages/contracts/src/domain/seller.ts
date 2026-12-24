import { z } from 'zod';

import {
  CurrencySchema,
  IdSchema,
  IsoDateSchema,
  JsonObjectSchema,
  NonNegativeIntSchema,
  UrlSchema,
} from '../schemas/primitives.ts';

/**
 * A seller/shop entity as stored locally.
 *
 * The base identity is platform + externalId; every profile field is optional
 * because listing cards, shop pages and seller storefronts expose different
 * subsets. Counters are snapshots: the append-only observation table keeps
 * their history.
 */
export const SellerSchema = z.object({
  id: IdSchema,
  platformId: z.string().min(1),
  externalId: z.string().min(1),
  name: z.string().max(500).optional(),
  country: z.string().max(200).optional(),
  shopUrl: UrlSchema.optional(),
  logoUrl: UrlSchema.optional(),
  bannerUrl: UrlSchema.optional(),
  description: z.string().max(20_000).optional(),
  announcement: z.string().max(20_000).optional(),
  location: z.string().max(300).optional(),
  currency: CurrencySchema.optional(),
  salesCount: NonNegativeIntSchema.optional(),
  reviewCount: NonNegativeIntSchema.optional(),
  rating: z.number().min(0).max(5).optional(),
  followerCount: NonNegativeIntSchema.optional(),
  listingCount: NonNegativeIntSchema.optional(),
  joinedYear: z.number().int().min(1990).max(2100).optional(),
  /** When the profile fields above were last refreshed from the platform. */
  profileUpdatedAt: IsoDateSchema.optional(),
  metadata: JsonObjectSchema,
});

export type Seller = z.infer<typeof SellerSchema>;

export const SellerStatsSchema = z.object({
  listingCount: NonNegativeIntSchema,
  totalReviewCount: NonNegativeIntSchema,
  averageRating: z.number().min(0).max(5).optional(),
});
export type SellerStats = z.infer<typeof SellerStatsSchema>;

/** Seller detail plus local, derived counts; never persisted as seller fields. */
export const SellerDetailSchema = SellerSchema.extend({
  stats: SellerStatsSchema.optional(),
});

export type SellerDetail = z.infer<typeof SellerDetailSchema>;
