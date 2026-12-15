import { z } from 'zod';

import {
  ConfidenceSchema,
  IdSchema,
  IsoDateSchema,
  NonNegativeIntSchema,
  ScoreSchema,
} from '../schemas/primitives.ts';
import { OpportunityScoreStatusSchema } from './opportunity.ts';

export const TrendDirectionSchema = z.enum(['rising', 'stable', 'declining', 'unknown']);
export type TrendDirection = z.infer<typeof TrendDirectionSchema>;

export const DiscoveryRunInputSchema = z.object({
  platformId: z.string().trim().min(1).max(64).optional(),
  query: z.string().trim().min(1).max(200).optional(),
  marketId: z.string().trim().min(1).max(16).optional(),
  minClusterSize: z.number().int().min(2).max(50).optional(),
  similarityThreshold: z.number().min(0.05).max(0.95).optional(),
  maxListings: z.number().int().min(2).max(2000).optional(),
});
export type DiscoveryRunInput = z.infer<typeof DiscoveryRunInputSchema>;

export const NicheSummarySchema = z.object({
  id: IdSchema,
  name: z.string().min(1),
  description: z.string().optional(),
  marketId: z.string().min(1).optional(),
  keywords: z.array(z.string().min(1)),
  productCount: NonNegativeIntSchema,
  keywordCount: NonNegativeIntSchema,
  listingCount: NonNegativeIntSchema,
  opportunityCount: NonNegativeIntSchema,
  confidence: ConfidenceSchema.optional(),
  createdAt: IsoDateSchema,
});
export type NicheSummary = z.infer<typeof NicheSummarySchema>;

export const DiscoveryNicheSchema = z.object({
  id: IdSchema,
  name: z.string().min(1),
  description: z.string().optional(),
  keywords: z.array(z.string().min(1)),
  listingIds: z.array(IdSchema),
  productIds: z.array(IdSchema),
  trendDirection: TrendDirectionSchema,
  opportunityHypothesis: z.string(),
  confidence: ConfidenceSchema,
  evidenceIds: z.array(IdSchema),
  opportunityId: IdSchema,
  opportunityScore: ScoreSchema.optional(),
  scoreStatus: OpportunityScoreStatusSchema.optional(),
  missingData: z.array(z.string()),
});
export type DiscoveryNiche = z.infer<typeof DiscoveryNicheSchema>;

export const DiscoveryRunScopeSchema = z.object({
  platformId: z.string().optional(),
  query: z.string().optional(),
  marketId: z.string().optional(),
  listingCount: NonNegativeIntSchema,
  evidenceCoverage: ConfidenceSchema,
  localCorpusOnly: z.literal(true),
});
export type DiscoveryRunScope = z.infer<typeof DiscoveryRunScopeSchema>;

export const DiscoveryRunStatsSchema = z.object({
  listingsScanned: NonNegativeIntSchema,
  listingsWithEvidence: NonNegativeIntSchema,
  clusters: NonNegativeIntSchema,
  productLinksAdded: NonNegativeIntSchema,
});
export type DiscoveryRunStats = z.infer<typeof DiscoveryRunStatsSchema>;

export const DiscoveryRunResultSchema = z.object({
  runId: IdSchema,
  discoveredAt: IsoDateSchema,
  scope: DiscoveryRunScopeSchema,
  niches: z.array(DiscoveryNicheSchema),
  warnings: z.array(z.string()),
  stats: DiscoveryRunStatsSchema,
});
export type DiscoveryRunResult = z.infer<typeof DiscoveryRunResultSchema>;

export const DiscoveryRunSummarySchema = z.object({
  runId: IdSchema,
  discoveredAt: IsoDateSchema,
  scope: DiscoveryRunScopeSchema,
  warnings: z.array(z.string()),
  stats: DiscoveryRunStatsSchema,
  nicheIds: z.array(IdSchema),
});
export type DiscoveryRunSummary = z.infer<typeof DiscoveryRunSummarySchema>;
