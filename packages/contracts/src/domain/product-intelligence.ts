import { z } from 'zod';

import { IdSchema, NonNegativeIntSchema, NonNegativeNumberSchema } from '../schemas/primitives.ts';

export const ListingOptimizationInputSchema = z.object({
  productId: IdSchema,
  listingId: IdSchema.optional(),
});
export type ListingOptimizationInput = z.infer<typeof ListingOptimizationInputSchema>;

export const ListingOptimizationIssueSchema = z.object({
  code: z.string().min(1),
  severity: z.enum(['info', 'warning', 'critical']),
  field: z.string().min(1),
  message: z.string().min(1),
  recommendation: z.string().min(1),
});
export type ListingOptimizationIssue = z.infer<typeof ListingOptimizationIssueSchema>;

export const ListingOptimizationResultSchema = z.object({
  status: z.enum(['ok', 'insufficient_data']),
  productId: IdSchema,
  listingId: IdSchema.optional(),
  method: z.literal('deterministic_listing_audit_v1'),
  metrics: z.object({
    titleLength: NonNegativeIntSchema,
    descriptionLength: NonNegativeIntSchema,
    imageCount: NonNegativeIntSchema,
    attributeCount: NonNegativeIntSchema,
    linkedKeywordCount: NonNegativeIntSchema,
    coveredKeywordCount: NonNegativeIntSchema,
    missingKeywords: z.array(z.string().min(1)),
  }),
  issues: z.array(ListingOptimizationIssueSchema),
  warnings: z.array(z.string().min(1)),
});
export type ListingOptimizationResult = z.infer<typeof ListingOptimizationResultSchema>;

export const PricingIntelligenceInputSchema = z.object({
  productId: IdSchema,
  marketId: z.string().trim().min(1).max(16).optional(),
});
export type PricingIntelligenceInput = z.infer<typeof PricingIntelligenceInputSchema>;

export const PricingCompetitorSchema = z.object({
  listingId: IdSchema,
  title: z.string().min(1),
  price: NonNegativeNumberSchema,
  currency: z.string().min(1).max(8),
  platformId: z.string().min(1),
  sellerId: z.string().min(1).optional(),
  sellerName: z.string().min(1).optional(),
});
export type PricingCompetitor = z.infer<typeof PricingCompetitorSchema>;

export const PricingIntelligenceResultSchema = z.object({
  status: z.enum(['ok', 'insufficient_data']),
  productId: IdSchema,
  marketId: z.string().min(1).optional(),
  currency: z.string().min(1).max(8).optional(),
  method: z.literal('local_market_price_comparison_v1'),
  ownPrices: z.array(
    z.object({
      listingId: IdSchema,
      title: z.string().min(1),
      price: NonNegativeNumberSchema,
      currency: z.string().min(1).max(8),
    }),
  ),
  marketAveragePrice: NonNegativeNumberSchema.optional(),
  marketPriceMin: NonNegativeNumberSchema.optional(),
  marketPriceMax: NonNegativeNumberSchema.optional(),
  position: z.enum(['below_market', 'within_market', 'above_market', 'unknown']),
  competitors: z.array(PricingCompetitorSchema),
  warnings: z.array(z.string().min(1)),
});
export type PricingIntelligenceResult = z.infer<typeof PricingIntelligenceResultSchema>;
