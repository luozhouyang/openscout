import { z } from 'zod';

import {
  ConfidenceSchema,
  IdSchema,
  IsoDateSchema,
  NonNegativeIntSchema,
  ScoreSchema,
} from '../schemas/primitives.ts';
import { KeywordSourceKindSchema } from './keyword.ts';
import {
  ListingSellerSummarySchema,
  ProductListingSchema,
  ProductMatchSchema,
  ProductSchema,
  RatingDistributionBucketSchema,
} from './product.ts';
import { AnalysisScopeSchema, MetricDefinitionsSchema } from './analysis.ts';
import { CountryDistributionEntrySchema, SocialThemeEntrySchema } from './customer.ts';
import { MarketEntryStrategySchema } from './supplier.ts';

export const ProductStatusSchema = z.enum(['provisional', 'confirmed', 'archived']);
export type ProductStatus = z.infer<typeof ProductStatusSchema>;

export const ProductDecisionSchema = z.enum(['undecided', 'watch', 'pursue', 'reject']);
export type ProductDecision = z.infer<typeof ProductDecisionSchema>;

export const ProductLinkOriginSchema = z.enum(['inherited', 'derived', 'manual', 'promoted']);
export type ProductLinkOrigin = z.infer<typeof ProductLinkOriginSchema>;

export const ProductLinkStatusSchema = z.enum(['proposed', 'confirmed', 'ignored']);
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

/** Keyword attached to a product, projected for list rows and filters. */
export const ProductKeywordRefSchema = z.object({
  keywordId: IdSchema,
  term: z.string().min(1),
  status: ProductLinkStatusSchema,
});
export type ProductKeywordRef = z.infer<typeof ProductKeywordRefSchema>;

/** Keyword facet for the product-list filter menu. */
export const ProductKeywordFacetSchema = z.object({
  keywordId: IdSchema,
  term: z.string().min(1),
  productCount: NonNegativeIntSchema,
});
export type ProductKeywordFacet = z.infer<typeof ProductKeywordFacetSchema>;

/** List-row projection; optional metrics stay absent rather than defaulting to zero. */
export const ProductSummarySchema = z.object({
  id: IdSchema,
  canonicalName: z.string().min(1),
  status: ProductStatusSchema,
  decision: ProductDecisionSchema,
  platforms: z.array(z.string().min(1)),
  listingCount: NonNegativeIntSchema,
  priceRanges: z.array(ProductPriceRangeSchema),
  /** First image of the most recently seen listing; absent when none carries one. */
  thumbnailUrl: z.string().min(1).optional(),
  reviewCount: NonNegativeIntSchema.optional(),
  reviewCoverage: ConfidenceSchema,
  /** Declared platform rating, weighted by review count; never derived from samples. */
  averageRating: z.number().min(0).max(5).optional(),
  /** Share of listings that carry a declared rating. */
  ratingCoverage: ConfidenceSchema.optional(),
  /** Linked keywords; absent when the caller did not request list rows. */
  keywords: z.array(ProductKeywordRefSchema).optional(),
  opportunityScore: ScoreSchema.optional(),
  profitMargin: z.number().optional(),
  firstSeenAt: IsoDateSchema.optional(),
  lastSeenAt: IsoDateSchema.optional(),
  /** Absent means not loaded; an empty array means loaded with no sellers. */
  sellers: z.array(ListingSellerSummarySchema).optional(),
});
export type ProductSummary = z.infer<typeof ProductSummarySchema>;

export const ProductKeywordLinkSchema = z.object({
  productId: IdSchema,
  keywordId: IdSchema,
  term: z.string().min(1),
  origin: ProductLinkOriginSchema,
  status: ProductLinkStatusSchema,
  /** Where the keyword text was derived from; absent on legacy links. */
  sourceKind: KeywordSourceKindSchema.optional(),
  confidence: ConfidenceSchema.optional(),
});
export type ProductKeywordLink = z.infer<typeof ProductKeywordLinkSchema>;

export const ProductCompetitorLinkSchema = z.object({
  productId: IdSchema,
  listingId: IdSchema,
  title: z.string().min(1),
  platformId: z.string().min(1),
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
  listings: z.array(ProductListingSchema),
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
  keywordId: IdSchema.optional(),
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

/** Outcome of backfilling keyword links from historical search collections. */
export const ProductBackfillKeywordsResultSchema = z.object({
  tasksScanned: NonNegativeIntSchema,
  tasksWithChunks: NonNegativeIntSchema,
  listingsScanned: NonNegativeIntSchema,
  keywordsCreated: NonNegativeIntSchema,
  linksCreated: NonNegativeIntSchema,
  linksConfirmed: NonNegativeIntSchema,
  linksProposed: NonNegativeIntSchema,
  warnings: z.array(z.string()).default([]),
});
export type ProductBackfillKeywordsResult = z.infer<typeof ProductBackfillKeywordsResultSchema>;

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
  /** Links to hide without deleting the underlying keyword or observation rows. */
  ignore: z.array(IdSchema).optional(),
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

/** Dashboard share summary; distinct from the §11.2 `CustomerSegment`. */
export const CustomerAnalysisSegmentSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  share: ConfidenceSchema.optional(),
});
export type CustomerAnalysisSegment = z.infer<typeof CustomerAnalysisSegmentSchema>;

/** A single sourced metric; optional fields stay absent instead of defaulting. */
export const ProductMetricSchema = z.object({
  value: z.number(),
  unit: z.string().optional(),
  confidence: ConfidenceSchema,
  evidenceIds: z.array(IdSchema),
  method: z.string().optional(),
});
export type ProductMetric = z.infer<typeof ProductMetricSchema>;

export const ProductSeasonalitySchema = z.object({
  monthlyIndex: z.array(
    z.object({
      month: z.number().int().min(1).max(12),
      average: z.number(),
      index: z.number(),
      sampleCount: NonNegativeIntSchema,
    }),
  ),
  peakMonth: z.number().int().min(1).max(12),
  troughMonth: z.number().int().min(1).max(12),
  amplitude: z.number().optional(),
  sampleSize: NonNegativeIntSchema,
  monthsObserved: NonNegativeIntSchema,
  methodology: z.string(),
  confidence: ConfidenceSchema,
  evidenceIds: z.array(IdSchema),
});
export type ProductSeasonality = z.infer<typeof ProductSeasonalitySchema>;

export const ProductPriceDistributionSchema = z.object({
  currency: z.string(),
  sampleSize: NonNegativeIntSchema,
  min: z.number(),
  max: z.number(),
  median: z.number(),
  p25: z.number(),
  p75: z.number(),
  confidence: ConfidenceSchema,
  evidenceIds: z.array(IdSchema),
});
export type ProductPriceDistribution = z.infer<typeof ProductPriceDistributionSchema>;

export const ObservationTrendSchema = z.object({
  status: z.enum(['ok', 'partial', 'insufficient_data']),
  observationPoints: NonNegativeIntSchema,
  reviewVelocity: ProductMetricSchema.optional(),
  reviewGrowthRate: ProductMetricSchema.optional(),
  warnings: z.array(z.string()),
  evidenceIds: z.array(IdSchema),
});
export type ObservationTrend = z.infer<typeof ObservationTrendSchema>;

export const ProductDemandAnalysisSchema = z.object({
  status: z.enum(['ok', 'partial', 'insufficient_data']),
  marketId: IdSchema,
  period: z.object({ start: IsoDateSchema, end: IsoDateSchema }),
  searchDemand: ProductMetricSchema.optional(),
  listingCount: ProductMetricSchema.optional(),
  reviewCount: ProductMetricSchema.optional(),
  growthRate: ProductMetricSchema.optional(),
  medianPrice: ProductMetricSchema.optional(),
  priceDistribution: ProductPriceDistributionSchema.optional(),
  seasonality: ProductSeasonalitySchema.optional(),
  observedTrend: ObservationTrendSchema.optional(),
  trendPoints: z.array(
    z.object({
      keywordId: IdSchema,
      periodStart: IsoDateSchema,
      periodEnd: IsoDateSchema,
      value: z.number(),
      evidenceId: IdSchema.optional(),
    }),
  ),
  warnings: z.array(z.string()),
  evidenceIds: z.array(IdSchema),
  scope: AnalysisScopeSchema.optional(),
  metricDefinitions: MetricDefinitionsSchema.optional(),
});
export type ProductDemandAnalysis = z.infer<typeof ProductDemandAnalysisSchema>;

export const ProductCompetitionAnalysisSchema = z.object({
  status: z.enum(['ok', 'partial', 'insufficient_data']),
  marketId: IdSchema,
  competitorSource: z.enum(['inherited', 'derived', 'manual', 'none']),
  competitorCount: NonNegativeIntSchema,
  sellerCount: NonNegativeIntSchema.optional(),
  priceDistribution: ProductPriceDistributionSchema.optional(),
  topProducts: z.array(z.string()),
  topSellers: z.array(z.string()),
  concentrationBasis: z.literal('review_concentration').optional(),
  concentrationHhi: z.number().optional(),
  topShare: z.number().optional(),
  reviewVolumeBasis: z.enum(['declared_review_count', 'supplied_review_rows']).optional(),
  productSimilarity: z.number().optional(),
  differentiationOpportunities: z.array(z.string()),
  confidence: ConfidenceSchema,
  warnings: z.array(z.string()),
  evidenceIds: z.array(IdSchema),
  scope: AnalysisScopeSchema.optional(),
  metricDefinitions: MetricDefinitionsSchema.optional(),
});
export type ProductCompetitionAnalysis = z.infer<typeof ProductCompetitionAnalysisSchema>;

export const ProductCustomerAnalysisSchema = z.object({
  status: z.enum(['ok', 'partial', 'insufficient_data']),
  marketId: IdSchema,
  segments: z.array(CustomerAnalysisSegmentSchema),
  painPoints: z.array(z.string()),
  motivations: z.array(z.string()),
  countryDistribution: z.array(CountryDistributionEntrySchema).default([]),
  socialThemes: z.array(SocialThemeEntrySchema).default([]),
  evidenceSource: z.enum(['own_reviews', 'competitor_reviews']).optional(),
  confidence: ConfidenceSchema,
  warnings: z.array(z.string()),
  evidenceIds: z.array(IdSchema),
  scope: AnalysisScopeSchema.optional(),
  metricDefinitions: MetricDefinitionsSchema.optional(),
});
export type ProductCustomerAnalysis = z.infer<typeof ProductCustomerAnalysisSchema>;

export const ReviewAspectSummarySchema = z.object({
  aspectId: z.string().min(1),
  label: z.string().min(1),
  mentionCount: NonNegativeIntSchema,
  reviewCount: NonNegativeIntSchema,
  positiveCount: NonNegativeIntSchema,
  negativeCount: NonNegativeIntSchema,
  neutralCount: NonNegativeIntSchema,
  mixedCount: NonNegativeIntSchema,
  positiveScore: z.number().min(0).max(100),
  negativeScore: z.number().min(0).max(100),
  netScore: z.number().min(-100).max(100),
  confidence: ConfidenceSchema,
  quotes: z.array(
    z.object({
      reviewId: IdSchema,
      text: z.string().min(1),
      sentiment: z.enum(['positive', 'negative', 'neutral', 'mixed']),
    }),
  ),
});
export type ReviewAspectSummary = z.infer<typeof ReviewAspectSummarySchema>;

export const ReviewAnalysisStatusSchema = z.enum([
  'idle',
  'queued',
  'running',
  'done',
  'partial',
  'failed',
]);
export type ReviewAnalysisStatus = z.infer<typeof ReviewAnalysisStatusSchema>;

export const ReviewAnalysisLlmStatusSchema = z.enum([
  'not_needed',
  'pending',
  'done',
  'unavailable',
  'failed',
]);
export type ReviewAnalysisLlmStatus = z.infer<typeof ReviewAnalysisLlmStatusSchema>;

export const ReviewAnalysisStateSchema = z.object({
  status: ReviewAnalysisStatusSchema,
  analyzedReviews: NonNegativeIntSchema,
  totalReviews: NonNegativeIntSchema,
  pendingLlmReviews: NonNegativeIntSchema,
  method: z.enum(['rule', 'rule+llm']),
  llmStatus: ReviewAnalysisLlmStatusSchema,
  updatedAt: IsoDateSchema.optional(),
  warnings: z.array(z.string()),
});
export type ReviewAnalysisState = z.infer<typeof ReviewAnalysisStateSchema>;

export const ProductReviewAnalysisUpdatedEventSchema = z.object({
  listingIds: z.array(IdSchema).min(1),
  status: ReviewAnalysisStatusSchema,
  updatedAt: IsoDateSchema,
});
export type ProductReviewAnalysisUpdatedEvent = z.infer<
  typeof ProductReviewAnalysisUpdatedEventSchema
>;

export const ProductReviewSummarySchema = z.object({
  status: z.enum(['ok', 'partial', 'insufficient_data']),
  collectedReviewCount: NonNegativeIntSchema,
  declaredReviewCount: NonNegativeIntSchema.optional(),
  reviewCoverage: ConfidenceSchema.optional(),
  /** Platform-declared rating, shown even before any review row is collected. */
  declaredAverageRating: z.number().min(0).max(5).optional(),
  /** Sample average over collected review rows. */
  averageRating: z.number().min(0).max(5).optional(),
  ratingDistribution: z.array(
    z.object({
      rating: z.number().int().min(1).max(5),
      count: NonNegativeIntSchema,
      /** Share of rated reviews in this bucket, 0–1. */
      ratio: z.number().min(0).max(1).optional(),
    }),
  ),
  /** Histogram declared by the platform page; absent when unavailable. */
  declaredRatingDistribution: z.array(RatingDistributionBucketSchema).optional(),
  /** Deterministic and LLM-enriched aspect mentions, most mentioned first. */
  aspects: z.array(ReviewAspectSummarySchema).optional(),
  /** Background analysis progress; absent only for legacy callers. */
  analysis: ReviewAnalysisStateSchema.optional(),
  themes: z.array(
    z.object({
      name: z.string().min(1),
      sentiment: z.enum(['positive', 'negative', 'neutral', 'mixed']),
      count: NonNegativeIntSchema,
      evidenceIds: z.array(IdSchema),
    }),
  ),
  warnings: z.array(z.string()),
  evidenceIds: z.array(IdSchema),
});
export type ProductReviewSummary = z.infer<typeof ProductReviewSummarySchema>;

/** One persisted review row joined to its listing, for the review tab. */
export const ProductReviewItemSchema = z.object({
  id: IdSchema,
  listingId: IdSchema,
  platformId: z.string().min(1),
  listingTitle: z.string().min(1),
  listingUrl: z.string().min(1),
  rating: z.number().min(0).max(5),
  content: z.string(),
  language: z.string().optional(),
  country: z.string().optional(),
  createdAt: IsoDateSchema,
  collectedAt: IsoDateSchema.optional(),
});
export type ProductReviewItem = z.infer<typeof ProductReviewItemSchema>;

export const ProductReviewListInputSchema = z.object({
  productId: IdSchema,
  limit: z.number().int().positive().max(100).optional(),
  offset: z.number().int().nonnegative().optional(),
});
export type ProductReviewListInput = z.infer<typeof ProductReviewListInputSchema>;

export const ProductReviewListResultSchema = z.object({
  items: z.array(ProductReviewItemSchema),
  total: NonNegativeIntSchema,
});
export type ProductReviewListResult = z.infer<typeof ProductReviewListResultSchema>;

/** Manual trigger for product-scoped review aspect analysis. */
export const ProductReviewAnalysisInputSchema = z.object({
  productId: IdSchema,
  listingId: IdSchema.optional(),
  retryFailed: z.boolean().optional(),
});
export type ProductReviewAnalysisInput = z.infer<typeof ProductReviewAnalysisInputSchema>;

/** Manual trigger for listing-scoped review aspect analysis. */
export const ListingReviewAnalysisInputSchema = z.object({
  listingId: IdSchema,
  retryFailed: z.boolean().optional(),
});
export type ListingReviewAnalysisInput = z.infer<typeof ListingReviewAnalysisInputSchema>;

export const ProductEntryStrategySchema = z.object({
  productId: IdSchema,
  marketId: IdSchema,
  status: z.enum(['available', 'conditional']),
  strategy: MarketEntryStrategySchema.optional(),
  missing: z.array(z.string().min(1)),
  warnings: z.array(z.string()),
  evidenceIds: z.array(IdSchema),
});
export type ProductEntryStrategy = z.infer<typeof ProductEntryStrategySchema>;

export const ProductEntryStrategyInputSchema = z.object({
  productId: IdSchema,
  marketId: IdSchema,
});
