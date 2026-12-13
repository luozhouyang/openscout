import { z } from 'zod';

import {
  ConfidenceSchema,
  IdSchema,
  IsoDateSchema,
  NonNegativeIntSchema,
  ScoreSchema,
} from '../schemas/primitives.ts';
import { PlatformListingSchema, ProductMatchSchema, ProductSchema } from './product.ts';

export const ProductStatusSchema = z.enum(['provisional', 'confirmed', 'archived']);
export type ProductStatus = z.infer<typeof ProductStatusSchema>;

export const ProductDecisionSchema = z.enum(['undecided', 'watch', 'pursue', 'reject']);
export type ProductDecision = z.infer<typeof ProductDecisionSchema>;

export const ProductLinkOriginSchema = z.enum(['inherited', 'derived', 'manual', 'promoted']);
export type ProductLinkOrigin = z.infer<typeof ProductLinkOriginSchema>;

export const ProductLinkStatusSchema = z.enum(['proposed', 'confirmed']);
export type ProductLinkStatus = z.infer<typeof ProductLinkStatusSchema>;

/** Persisted product row with review workflow fields layered over `Product`. */
export const ProductRecordSchema = ProductSchema.extend({
  status: ProductStatusSchema,
  decision: ProductDecisionSchema,
  mergedIntoId: IdSchema.optional(),
  notes: z.string().optional(),
});
export type ProductRecord = z.infer<typeof ProductRecordSchema>;

export const ProductPriceRangeSchema = z.object({
  currency: z.string().min(1),
  min: z.number().nonnegative(),
  max: z.number().nonnegative(),
  count: NonNegativeIntSchema,
});
export type ProductPriceRange = z.infer<typeof ProductPriceRangeSchema>;

/** List-row projection; optional metrics stay absent rather than defaulting to zero. */
export const ProductSummarySchema = z.object({
  id: IdSchema,
  canonicalName: z.string().min(1),
  status: ProductStatusSchema,
  decision: ProductDecisionSchema,
  platforms: z.array(z.string().min(1)),
  listingCount: NonNegativeIntSchema,
  priceRanges: z.array(ProductPriceRangeSchema),
  reviewCount: NonNegativeIntSchema.optional(),
  reviewCoverage: ConfidenceSchema,
  opportunityScore: ScoreSchema.optional(),
  profitMargin: z.number().optional(),
  firstSeenAt: IsoDateSchema.optional(),
  lastSeenAt: IsoDateSchema.optional(),
});
export type ProductSummary = z.infer<typeof ProductSummarySchema>;

export const ProductKeywordLinkSchema = z.object({
  productId: IdSchema,
  keywordId: IdSchema,
  term: z.string().min(1),
  origin: ProductLinkOriginSchema,
  status: ProductLinkStatusSchema,
  confidence: ConfidenceSchema.optional(),
});
export type ProductKeywordLink = z.infer<typeof ProductKeywordLinkSchema>;

export const ProductCompetitorLinkSchema = z.object({
  productId: IdSchema,
  listingId: IdSchema,
  title: z.string().min(1),
  platform: z.string().min(1),
  url: z.string().min(1),
  origin: ProductLinkOriginSchema,
  status: ProductLinkStatusSchema,
  confidence: ConfidenceSchema.optional(),
});
export type ProductCompetitorLink = z.infer<typeof ProductCompetitorLinkSchema>;

export const ProductOpportunityLinkSchema = z.object({
  productId: IdSchema,
  opportunityId: IdSchema,
  name: z.string().min(1),
  score: ScoreSchema.optional(),
  status: z.string().min(1),
  origin: ProductLinkOriginSchema,
});
export type ProductOpportunityLink = z.infer<typeof ProductOpportunityLinkSchema>;

export const ProductDetailSchema = z.object({
  product: ProductRecordSchema,
  listings: z.array(PlatformListingSchema),
  keywords: z.array(ProductKeywordLinkSchema),
  competitors: z.array(ProductCompetitorLinkSchema),
  opportunities: z.array(ProductOpportunityLinkSchema),
  pendingMatches: z.array(ProductMatchSchema),
  summary: ProductSummarySchema,
  evidenceIds: z.array(IdSchema),
  warnings: z.array(z.string()).default([]),
});
export type ProductDetail = z.infer<typeof ProductDetailSchema>;

export const ProductListInputSchema = z.object({
  query: z.string().trim().min(1).max(200).optional(),
  platformId: z.string().min(1).optional(),
  status: ProductStatusSchema.optional(),
  decision: ProductDecisionSchema.optional(),
  includeArchived: z.boolean().optional(),
  sort: z.enum(['lastSeen', 'opportunityScore', 'profitMargin', 'reviewCount', 'name']).optional(),
  limit: z.number().int().positive().max(100).optional(),
  offset: z.number().int().nonnegative().optional(),
});
export type ProductListInput = z.infer<typeof ProductListInputSchema>;

export const ProductListResultSchema = z.object({
  items: z.array(ProductSummarySchema),
  total: NonNegativeIntSchema,
});
export type ProductListResult = z.infer<typeof ProductListResultSchema>;

export const ProductUpdateInputSchema = z.object({
  id: IdSchema,
  canonicalName: z.string().trim().min(1).max(300).optional(),
  description: z.string().max(5000).nullable().optional(),
  notes: z.string().max(20000).nullable().optional(),
  status: ProductStatusSchema.optional(),
  decision: ProductDecisionSchema.optional(),
});
export type ProductUpdateInput = z.infer<typeof ProductUpdateInputSchema>;

export const ProductMergeInputSchema = z.object({
  targetId: IdSchema,
  sourceIds: z.array(IdSchema).min(1),
});
export type ProductMergeInput = z.infer<typeof ProductMergeInputSchema>;

export const ProductSplitInputSchema = z.object({
  productId: IdSchema,
  listingId: IdSchema,
});
export type ProductSplitInput = z.infer<typeof ProductSplitInputSchema>;

export const ProductResolveMatchInputSchema = z
  .object({
    matchId: IdSchema,
    action: z.enum(['merge', 'reject']),
    targetProductId: IdSchema.optional(),
  })
  .superRefine((value, ctx) => {
    // A merge has to name the product the match is folded into; rejecting a
    // match needs no target, and a stray target is ignored.
    if (value.action === 'merge' && value.targetProductId === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['targetProductId'],
        message: 'targetProductId is required when action is "merge"',
      });
    }
  });
export type ProductResolveMatchInput = z.infer<typeof ProductResolveMatchInputSchema>;

export const ProductUpdateKeywordsInputSchema = z.object({
  productId: IdSchema,
  add: z
    .array(
      z.union([
        z.object({ keywordId: IdSchema }),
        z.object({ term: z.string().trim().min(1).max(200), marketId: IdSchema.optional() }),
      ]),
    )
    .optional(),
  confirm: z.array(IdSchema).optional(),
  remove: z.array(IdSchema).optional(),
});
export type ProductUpdateKeywordsInput = z.infer<typeof ProductUpdateKeywordsInputSchema>;

export const ProductUpdateCompetitorsInputSchema = z.object({
  productId: IdSchema,
  add: z.array(IdSchema).optional(),
  confirm: z.array(IdSchema).optional(),
  remove: z.array(IdSchema).optional(),
});
export type ProductUpdateCompetitorsInput = z.infer<typeof ProductUpdateCompetitorsInputSchema>;

export const ProductUpdateOpportunitiesInputSchema = z.object({
  productId: IdSchema,
  add: z.array(IdSchema).optional(),
  remove: z.array(IdSchema).optional(),
});
export type ProductUpdateOpportunitiesInput = z.infer<typeof ProductUpdateOpportunitiesInputSchema>;

export const ProductSuggestionSchema = z.object({
  id: IdSchema,
  label: z.string().min(1),
  confidence: ConfidenceSchema.optional(),
});
export type ProductSuggestion = z.infer<typeof ProductSuggestionSchema>;

export const ProductSuggestionsSchema = z.array(ProductSuggestionSchema);
export type ProductSuggestions = z.infer<typeof ProductSuggestionsSchema>;

/** One unresolved product-match pair as shown in the merge review queue. */
export const ProductMatchGroupSchema = z.object({
  left: ProductSummarySchema,
  right: ProductSummarySchema,
  matches: z.array(ProductMatchSchema),
  highestConfidence: ConfidenceSchema,
});
export type ProductMatchGroup = z.infer<typeof ProductMatchGroupSchema>;

export const ProductMatchListResultSchema = z.object({
  groups: z.array(ProductMatchGroupSchema),
  total: NonNegativeIntSchema,
});
export type ProductMatchListResult = z.infer<typeof ProductMatchListResultSchema>;
