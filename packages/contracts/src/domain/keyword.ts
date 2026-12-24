import { z } from 'zod';

import {
  ConfidenceSchema,
  CurrencySchema,
  IdSchema,
  IsoDateSchema,
  NonNegativeIntSchema,
  NonNegativeNumberSchema,
  PositiveIntSchema,
  UrlSchema,
} from '../schemas/primitives.ts';
import { KeywordObservationSchema, KeywordSchema, TrendObservationSchema } from './market.ts';

/** Where a keyword or product-keyword link came from. */
export const KeywordSourceKindSchema = z.enum([
  'search_query',
  'title_extract',
  'description_extract',
  'category_extract',
  'attribute_extract',
  'manual',
  'serp_observed',
  'external_import',
]);
export type KeywordSourceKind = z.infer<typeof KeywordSourceKindSchema>;

/** Review state of a product-to-keyword link. */
export const KeywordLinkStatusSchema = z.enum(['proposed', 'confirmed', 'ignored']);
export type KeywordLinkStatus = z.infer<typeof KeywordLinkStatusSchema>;

/** Metric names that may be attached to a keyword. */
export const KeywordMetricNameSchema = z.enum([
  'search_volume',
  'competition',
  'difficulty',
  'trend_index',
]);
export type KeywordMetricName = z.infer<typeof KeywordMetricNameSchema>;

/** Origin values a product-keyword insight can carry. */
export const KeywordProductLinkOriginSchema = z.enum([
  'inherited',
  'derived',
  'manual',
  'promoted',
]);
export type KeywordProductLinkOrigin = z.infer<typeof KeywordProductLinkOriginSchema>;

/**
 * One sourced keyword metric estimate.
 *
 * Estimates are always attributed to a source and a method; a missing
 * confidence, period or evidence id stays absent instead of being defaulted.
 */
export const KeywordMetricEstimateSchema = z.object({
  id: IdSchema,
  keywordId: IdSchema,
  platformId: z.string().min(1).optional(),
  marketId: IdSchema.optional(),
  metric: KeywordMetricNameSchema,
  value: NonNegativeNumberSchema,
  unit: z.string().min(1).optional(),
  periodStart: IsoDateSchema.optional(),
  periodEnd: IsoDateSchema.optional(),
  observedAt: IsoDateSchema.optional(),
  sourceId: IdSchema,
  method: z.string().trim().min(1).max(200),
  confidence: ConfidenceSchema.optional(),
  evidenceId: IdSchema.optional(),
  createdAt: IsoDateSchema,
});
export type KeywordMetricEstimate = z.infer<typeof KeywordMetricEstimateSchema>;

export const KeywordMetricImportSourceSchema = z.object({
  id: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/),
  method: z.string().trim().min(1).max(200),
  url: UrlSchema.optional(),
});
export type KeywordMetricImportSource = z.infer<typeof KeywordMetricImportSourceSchema>;

export const KeywordMetricImportRequestSchema = z.object({
  format: z.enum(['json', 'csv']),
  content: z
    .string()
    .min(1)
    .max(5 * 1024 * 1024),
  source: KeywordMetricImportSourceSchema,
});
export type KeywordMetricImportRequest = z.infer<typeof KeywordMetricImportRequestSchema>;

export const KeywordMetricImportResultSchema = z.object({
  inserted: NonNegativeIntSchema,
  updated: NonNegativeIntSchema,
  unchanged: NonNegativeIntSchema,
  skipped: NonNegativeIntSchema,
  warnings: z.array(z.string()),
});
export type KeywordMetricImportResult = z.infer<typeof KeywordMetricImportResultSchema>;

export const KeywordSerpResultTypeSchema = z.enum(['organic', 'sponsored', 'unknown']);
export type KeywordSerpResultType = z.infer<typeof KeywordSerpResultTypeSchema>;

/** One result row captured from a keyword search-results page. */
export const KeywordSerpResultSchema = z.object({
  id: IdSchema,
  snapshotId: IdSchema,
  position: PositiveIntSchema,
  page: PositiveIntSchema.optional(),
  resultType: KeywordSerpResultTypeSchema,
  listingId: IdSchema.optional(),
  platform: z.string().min(1),
  listingExternalId: z.string().min(1),
  title: z.string().min(1).optional(),
  url: UrlSchema.optional(),
  price: NonNegativeNumberSchema.optional(),
  currency: CurrencySchema.optional(),
  rating: z.number().min(0).max(5).optional(),
  reviewCount: NonNegativeIntSchema.optional(),
  evidenceId: IdSchema.optional(),
});
export type KeywordSerpResult = z.infer<typeof KeywordSerpResultSchema>;

/** One observed search-results page for a keyword. */
export const KeywordSerpSnapshotSchema = z.object({
  id: IdSchema,
  keywordId: IdSchema,
  platformId: z.string().min(1),
  marketId: IdSchema.optional(),
  queryText: z.string().min(1),
  observedAt: IsoDateSchema,
  sourceTaskId: IdSchema.optional(),
  pageIndex: NonNegativeIntSchema.optional(),
  evidenceId: IdSchema.optional(),
  createdAt: IsoDateSchema,
  results: z.array(KeywordSerpResultSchema),
});
export type KeywordSerpSnapshot = z.infer<typeof KeywordSerpSnapshotSchema>;

/** Keyword library row with observed counts and latest metric values. */
export const KeywordSummarySchema = z.object({
  id: IdSchema,
  term: z.string().min(1),
  normalizedTerm: z.string().min(1),
  marketId: IdSchema.optional(),
  snapshotCount: NonNegativeIntSchema,
  resultCount: NonNegativeIntSchema,
  productCount: NonNegativeIntSchema,
  latestObservedAt: IsoDateSchema.optional(),
  platforms: z.array(z.string().min(1)),
  bestRank: PositiveIntSchema.optional(),
  latestSearchVolume: NonNegativeIntSchema.optional(),
  latestTrendIndex: NonNegativeNumberSchema.optional(),
  latestMetricAt: IsoDateSchema.optional(),
});
export type KeywordSummary = z.infer<typeof KeywordSummarySchema>;

export const KeywordListInputSchema = z.object({
  query: z.string().trim().min(1).max(200).optional(),
  marketId: IdSchema.optional(),
  platformId: z.string().min(1).optional(),
  limit: z.number().int().positive().max(100).optional(),
  offset: NonNegativeIntSchema.optional(),
});
export type KeywordListInput = z.infer<typeof KeywordListInputSchema>;

export const KeywordListResultSchema = z.object({
  items: z.array(KeywordSummarySchema),
  total: NonNegativeIntSchema,
});
export type KeywordListResult = z.infer<typeof KeywordListResultSchema>;

/** One product that appeared under a keyword, with its best/latest rank. */
export const KeywordProductRankSchema = z.object({
  productId: IdSchema,
  productName: z.string().min(1),
  bestRank: PositiveIntSchema,
  latestRank: PositiveIntSchema,
  appearances: NonNegativeIntSchema,
  sponsoredAppearances: NonNegativeIntSchema,
  lastSeenAt: IsoDateSchema,
  platforms: z.array(z.string().min(1)),
});
export type KeywordProductRank = z.infer<typeof KeywordProductRankSchema>;

/** A keyword that frequently co-occurs with the selected term. */
export const KeywordRelatedTermSchema = z.object({
  keywordId: IdSchema,
  term: z.string().min(1),
  marketId: IdSchema.optional(),
  sharedProducts: NonNegativeIntSchema,
  sharedListings: NonNegativeIntSchema,
});
export type KeywordRelatedTerm = z.infer<typeof KeywordRelatedTermSchema>;

export const KeywordClusterSchema = z.object({
  label: z.string().min(1),
  terms: z.array(z.string().min(1)).min(2),
  method: z.literal('token_overlap_v1'),
});
export type KeywordCluster = z.infer<typeof KeywordClusterSchema>;

export const KeywordIntentSchema = z.object({
  value: z.enum(['transactional', 'commercial', 'informational', 'navigational', 'unknown']),
  method: z.literal('token_heuristic_v1'),
  matchedTerms: z.array(z.string().min(1)),
});
export type KeywordIntent = z.infer<typeof KeywordIntentSchema>;

export const KeywordTrendSummarySchema = z.object({
  direction: z.enum(['rising', 'stable', 'declining', 'unknown']),
  method: z.enum(['trend_observations', 'keyword_observations', 'insufficient_data']),
  pointCount: NonNegativeIntSchema,
  latestValue: NonNegativeNumberSchema.optional(),
  previousValue: NonNegativeNumberSchema.optional(),
  delta: z.number().optional(),
});
export type KeywordTrendSummary = z.infer<typeof KeywordTrendSummarySchema>;

export const KeywordDetailSchema = z.object({
  keyword: KeywordSchema,
  snapshots: z.array(KeywordSerpSnapshotSchema),
  products: z.array(KeywordProductRankSchema),
  observations: z.array(KeywordObservationSchema),
  trendPoints: z.array(TrendObservationSchema),
  estimates: z.array(KeywordMetricEstimateSchema),
  /** Persisted product/SERP co-occurrence; absent in legacy payloads. */
  relatedKeywords: z.array(KeywordRelatedTermSchema).optional(),
  clusters: z.array(KeywordClusterSchema).optional(),
  intent: KeywordIntentSchema.optional(),
  trendSummary: KeywordTrendSummarySchema.optional(),
});
export type KeywordDetail = z.infer<typeof KeywordDetailSchema>;

/** A linked keyword projected for the product detail keyword section. */
export const ProductKeywordInsightSchema = z.object({
  keywordId: IdSchema,
  term: z.string().min(1),
  marketId: IdSchema.optional(),
  origin: KeywordProductLinkOriginSchema.optional(),
  status: KeywordLinkStatusSchema.optional(),
  sourceKind: KeywordSourceKindSchema,
  confidence: ConfidenceSchema.optional(),
  latestSearchVolume: NonNegativeIntSchema.optional(),
  latestTrendIndex: NonNegativeNumberSchema.optional(),
  latestMetricAt: IsoDateSchema.optional(),
  latestEstimate: KeywordMetricEstimateSchema.optional(),
});
export type ProductKeywordInsight = z.infer<typeof ProductKeywordInsightSchema>;

/** A keyword the product was observed ranking under, whether linked or not. */
export const ProductObservedKeywordSchema = z.object({
  keywordId: IdSchema,
  term: z.string().min(1),
  marketId: IdSchema.optional(),
  bestRank: PositiveIntSchema,
  latestRank: PositiveIntSchema,
  appearances: NonNegativeIntSchema,
  sponsoredAppearances: NonNegativeIntSchema,
  lastSeenAt: IsoDateSchema,
  platforms: z.array(z.string().min(1)),
  latestEvidenceId: IdSchema.optional(),
});
export type ProductObservedKeyword = z.infer<typeof ProductObservedKeywordSchema>;

export const ProductKeywordsResultSchema = z.object({
  productId: IdSchema,
  keywords: z.array(ProductKeywordInsightSchema),
  observed: z.array(ProductObservedKeywordSchema),
});
export type ProductKeywordsResult = z.infer<typeof ProductKeywordsResultSchema>;

export const KeywordIdInputSchema = z.object({ id: IdSchema });
export type KeywordIdInput = z.infer<typeof KeywordIdInputSchema>;

export const ProductKeywordsInputSchema = z.object({ productId: IdSchema });
export type ProductKeywordsInput = z.infer<typeof ProductKeywordsInputSchema>;

export const KeywordExtractProductInputSchema = z.object({ productId: IdSchema });
export type KeywordExtractProductInput = z.infer<typeof KeywordExtractProductInputSchema>;
