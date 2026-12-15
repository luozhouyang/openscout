import { z } from 'zod';

import { ConfidenceSchema, IdSchema, IsoDateSchema, ScoreSchema } from '../schemas/primitives.ts';

export const OpportunitySchema = z.object({
  id: IdSchema,
  nicheId: IdSchema.optional(),
  name: z.string().min(1),
  description: z.string().optional(),
  targetMarkets: z.array(z.string().min(1)),
  platforms: z.array(z.string().min(1)),
  status: z.string().min(1),
  score: ScoreSchema.optional(),
  confidence: ConfidenceSchema.optional(),
  createdAt: IsoDateSchema,
});

export type Opportunity = z.infer<typeof OpportunitySchema>;

export const OpportunityDimensionsSchema = z.object({
  demand: ScoreSchema,
  growth: ScoreSchema,
  competition: ScoreSchema,
  profitability: ScoreSchema,
  entryFeasibility: ScoreSchema,
});

export type OpportunityDimensions = z.infer<typeof OpportunityDimensionsSchema>;

export const OpportunityScoreStatusSchema = z.enum([
  'scored',
  'low_confidence',
  'insufficient_data',
]);

export type OpportunityScoreStatus = z.infer<typeof OpportunityScoreStatusSchema>;

export const OpportunityDimensionSchema = z.enum([
  'demand',
  'growth',
  'competition',
  'profitability',
  'entryFeasibility',
]);

export type OpportunityDimension = z.infer<typeof OpportunityDimensionSchema>;

/** Per-dimension persisted score explanation (method + coverage/status). */
export const OpportunityScoreExplanationsSchema = z.object({
  demand: z.string().optional(),
  growth: z.string().optional(),
  competition: z.string().optional(),
  profitability: z.string().optional(),
  entryFeasibility: z.string().optional(),
});

export type OpportunityScoreExplanations = z.infer<typeof OpportunityScoreExplanationsSchema>;

export const OpportunityScoreSchema = z.object({
  opportunityId: IdSchema,
  /** Absent when no dimension could be scored; never imputed as 0. */
  totalScore: ScoreSchema.optional(),
  /** Partial by design: only measured, evidence-backed dimensions are present. */
  dimensions: OpportunityDimensionsSchema.partial(),
  /** Optional transparent explanation per measured dimension. */
  explanations: OpportunityScoreExplanationsSchema.optional(),
  evidenceConfidence: ConfidenceSchema,
  missingData: z.array(z.string()),
  scoreVersion: z.string().min(1),
  /** Share of scoring inputs that were actually available, 0–1. */
  coverage: ConfidenceSchema,
  status: OpportunityScoreStatusSchema,
});

export type OpportunityScore = z.infer<typeof OpportunityScoreSchema>;

/** Evidence-backed assessment of one dimension for one product on an opportunity. */
export const OpportunityDimensionAssessmentSchema = z.object({
  opportunityId: IdSchema,
  productId: IdSchema,
  dimension: OpportunityDimensionSchema,
  score: ScoreSchema,
  confidence: ConfidenceSchema.optional(),
  evidenceIds: z.array(IdSchema),
  method: z.string().min(1),
  assessedAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
});

export type OpportunityDimensionAssessment = z.infer<typeof OpportunityDimensionAssessmentSchema>;

export const OpportunityEvidenceSchema = z.object({
  opportunityId: IdSchema,
  evidenceId: IdSchema,
  dimension: OpportunityDimensionSchema,
  weight: ConfidenceSchema,
});

export type OpportunityEvidence = z.infer<typeof OpportunityEvidenceSchema>;
