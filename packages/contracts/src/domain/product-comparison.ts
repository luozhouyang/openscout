import { z } from 'zod';

import {
  ConfidenceSchema,
  CurrencySchema,
  IdSchema,
  IsoDateSchema,
  NonNegativeIntSchema,
  PositiveIntSchema,
  ScoreSchema,
} from '../schemas/primitives.ts';
import { OpportunityDimensionSchema, OpportunityScoreStatusSchema } from './opportunity.ts';
import {
  ProductDecisionSchema,
  ProductPriceRangeSchema,
  ProductRecordSchema,
  ProductStatusSchema,
} from './product-workspace.ts';
import { ProfitCalculationResultSchema } from './profit.ts';

/** Product comparison accepts a bounded, unique candidate set. */
export const COMPARISON_MIN_PRODUCTS = 3;
export const COMPARISON_MAX_PRODUCTS = 5;

export const ComparisonInputSchema = z.object({
  productIds: z
    .array(IdSchema)
    .min(COMPARISON_MIN_PRODUCTS)
    .max(COMPARISON_MAX_PRODUCTS)
    .superRefine((ids, ctx) => {
      const seen = new Set<string>();
      for (const [index, id] of ids.entries()) {
        if (seen.has(id)) {
          ctx.addIssue({
            code: 'custom',
            path: [index],
            message: 'productIds must be unique',
          });
        }
        seen.add(id);
      }
    }),
});
export type ComparisonInput = z.infer<typeof ComparisonInputSchema>;

/** Why a compared product has a gap in its persisted data. */
export const ComparisonWarningCodeSchema = z.enum([
  'no_listings',
  'no_price_data',
  'no_review_data',
  'no_opportunity',
  'opportunity_missing_dimensions',
  'opportunity_score_unavailable',
  'no_profit_scenario',
  'profit_scenario_unavailable',
  'no_evidence',
  'archived_product',
]);
export type ComparisonWarningCode = z.infer<typeof ComparisonWarningCodeSchema>;

export const ComparisonWarningSchema = z.object({
  code: ComparisonWarningCodeSchema,
  productId: IdSchema.optional(),
  message: z.string().min(1),
});
export type ComparisonWarning = z.infer<typeof ComparisonWarningSchema>;

/** Latest persisted profit scenario result, kept as the real calculator output. */
export const ProductComparisonProfitSchema = ProfitCalculationResultSchema.extend({
  scenarioId: IdSchema,
  scenarioName: z.string().min(1),
  currency: CurrencySchema,
  createdAt: IsoDateSchema,
});
export type ProductComparisonProfit = z.infer<typeof ProductComparisonProfitSchema>;

/**
 * One product's side of the comparison. Optional metrics stay absent when no
 * persisted source exists; they are never imputed as zero.
 */
export const ProductComparisonItemSchema = z.object({
  product: ProductRecordSchema,
  status: ProductStatusSchema,
  decision: ProductDecisionSchema,
  listingCount: NonNegativeIntSchema,
  platforms: z.array(z.string().min(1)),
  priceRanges: z.array(ProductPriceRangeSchema),
  reviewCount: NonNegativeIntSchema.optional(),
  reviewCoverage: ConfidenceSchema,
  opportunityId: IdSchema.optional(),
  opportunityName: z.string().min(1).optional(),
  opportunityScore: ScoreSchema.optional(),
  /** Opportunity score coverage across the five weighted dimensions. */
  coverage: ConfidenceSchema.optional(),
  /** Evidence confidence backing the measured opportunity dimensions. */
  confidence: ConfidenceSchema.optional(),
  missingDimensions: z.array(OpportunityDimensionSchema).default([]),
  opportunityStatus: OpportunityScoreStatusSchema.optional(),
  profit: ProductComparisonProfitSchema.optional(),
  evidenceCount: NonNegativeIntSchema,
  warnings: z.array(ComparisonWarningSchema).default([]),
});
export type ProductComparisonItem = z.infer<typeof ProductComparisonItemSchema>;

export const ComparisonDimensionSchema = z.enum([
  'product',
  'listings',
  'pricing',
  'opportunity',
  'profit',
  'evidence',
  'decision',
]);
export type ComparisonDimension = z.infer<typeof ComparisonDimensionSchema>;

export const ComparisonInsightKindSchema = z.enum([
  'highest_opportunity_score',
  'highest_opportunity_coverage',
  'most_evidence',
  'lowest_price',
  'highest_net_margin',
]);
export type ComparisonInsightKind = z.infer<typeof ComparisonInsightKindSchema>;

/** Deterministic, evidence-backed highlight computed from compared fields. */
export const ComparisonInsightSchema = z.object({
  kind: ComparisonInsightKindSchema,
  productId: IdSchema,
  productName: z.string().min(1),
  value: z.number(),
  currency: CurrencySchema.optional(),
});
export type ComparisonInsight = z.infer<typeof ComparisonInsightSchema>;

export const ComparisonMissingDataSchema = z.object({
  productId: IdSchema,
  productName: z.string().min(1),
  fields: z.array(ComparisonWarningCodeSchema),
  missingDimensions: z.array(OpportunityDimensionSchema),
});
export type ComparisonMissingData = z.infer<typeof ComparisonMissingDataSchema>;

/** Explicit sample range for this comparison run. */
export const ComparisonScopeSchema = z.object({
  productCount: PositiveIntSchema,
  listingCount: NonNegativeIntSchema,
  evidenceCount: NonNegativeIntSchema,
  platforms: z.array(z.string().min(1)),
});
export type ComparisonScope = z.infer<typeof ComparisonScopeSchema>;

/** Deterministic Phase 1 summary; no AI narrative is generated here. */
export const ComparisonSummarySchema = z.object({
  productCount: PositiveIntSchema,
  comparedDimensions: z.array(ComparisonDimensionSchema),
  insights: z.array(ComparisonInsightSchema),
  missingData: z.array(ComparisonMissingDataSchema),
  scope: ComparisonScopeSchema,
});
export type ComparisonSummary = z.infer<typeof ComparisonSummarySchema>;

export const ComparisonResultSchema = z.object({
  items: z.array(ProductComparisonItemSchema),
  summary: ComparisonSummarySchema,
  warnings: z.array(ComparisonWarningSchema).default([]),
});
export type ComparisonResult = z.infer<typeof ComparisonResultSchema>;
