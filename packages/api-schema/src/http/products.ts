import { z } from 'zod';
import {
  IdSchema,
  IsoDateSchema,
  ProductDecisionSchema,
  ProductMergeInputSchema,
  ProductSplitInputSchema,
  ProductStatusSchema,
  ProductUpdateCompetitorsInputSchema,
  ProductUpdateInputSchema,
  ProductUpdateKeywordsInputSchema,
  ProductUpdateOpportunitiesInputSchema,
} from '@openscout/contracts';

export const IdParamsSchema = z.object({ id: IdSchema });
export const ProductIdParamsSchema = z.object({ productId: IdSchema });

export const ProductListQuerySchema = z.object({
  query: z.string().trim().min(1).max(200).optional(),
  platformId: z.string().min(1).optional(),
  keywordId: IdSchema.optional(),
  status: ProductStatusSchema.optional(),
  decision: ProductDecisionSchema.optional(),
  includeArchived: z.stringbool().optional(),
  sort: z.enum(['lastSeen', 'opportunityScore', 'profitMargin', 'reviewCount', 'name']).optional(),
  limit: z.coerce.number().int().positive().max(100).optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
});

export const ListMatchesQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(100).optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
});

export const EvidenceQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(200).optional(),
});

export const DemandQuerySchema = z.object({
  marketId: IdSchema,
  periodStart: IsoDateSchema,
  periodEnd: IsoDateSchema,
});

export const MarketQuerySchema = z.object({ marketId: IdSchema });
export const ListingQuerySchema = z.object({ listingId: IdSchema.optional() });
export const ReviewQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(100).optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
});

export const ResolveMatchParamsSchema = z.object({ matchId: IdSchema });
export const ResolveMatchBodySchema = z.object({
  action: z.enum(['merge', 'reject']),
  targetProductId: IdSchema.optional(),
});
export const BackfillBodySchema = z.object({ dryRun: z.boolean().optional() });
export const UpdateKeywordsBodySchema = ProductUpdateKeywordsInputSchema.omit({ productId: true });
export const UpdateCompetitorsBodySchema = ProductUpdateCompetitorsInputSchema.omit({
  productId: true,
});
export const UpdateOpportunitiesBodySchema = ProductUpdateOpportunitiesInputSchema.omit({
  productId: true,
});
export const UpdateBodySchema = ProductUpdateInputSchema.omit({ id: true });
export const MergeParamsSchema = z.object({ targetId: IdSchema });
export const MergeBodySchema = ProductMergeInputSchema.omit({ targetId: true });
export const SplitParamsSchema = ProductIdParamsSchema;
export const SplitBodySchema = ProductSplitInputSchema.omit({ productId: true });

export const OpportunityPromoteParamsSchema = z.object({ opportunityId: IdSchema });
