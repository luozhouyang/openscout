import { z } from 'zod';

import {
  CurrencySchema,
  IdSchema,
  IsoDateSchema,
  NonNegativeNumberSchema,
} from '../schemas/primitives.ts';

export const ProductListingObservationSchema = z.object({
  id: IdSchema,
  listingId: IdSchema,
  observedAt: IsoDateSchema,
  price: NonNegativeNumberSchema.optional(),
  currency: CurrencySchema.optional(),
  reviewCount: z.number().int().nonnegative().optional(),
  rating: z.number().min(0).max(5).optional(),
  salesEstimate: NonNegativeNumberSchema.optional(),
  revenueEstimate: NonNegativeNumberSchema.optional(),
  rank: z.number().int().positive().optional(),
  stockStatus: z.string().optional(),
  sourceId: IdSchema,
  evidenceId: IdSchema.optional(),
});

export type ProductListingObservation = z.infer<typeof ProductListingObservationSchema>;

export const SellerObservationSchema = z.object({
  id: IdSchema,
  sellerId: IdSchema,
  observedAt: IsoDateSchema,
  listingCount: z.number().int().nonnegative(),
  totalReviewCount: z.number().int().nonnegative(),
  averageRating: z.number().min(0).max(5),
  sourceId: IdSchema,
  evidenceId: IdSchema.optional(),
});

export type SellerObservation = z.infer<typeof SellerObservationSchema>;
