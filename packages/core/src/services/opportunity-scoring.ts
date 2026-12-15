import type { OpportunityDimension, OpportunityScore } from '@product-scout/contracts';
import {
  OPPORTUNITY_WEIGHTS,
  scoreOpportunity,
  type OpportunityDimensionScores,
} from '@product-scout/intelligence';

import type { PersistOpportunityScoreDraft } from './opportunity-writer.ts';

export interface OpportunityDimensionScoreInput {
  score: number;
  evidenceIds: readonly string[];
  /** Optional transparent methodology label aggregated from assessments. */
  method?: string | undefined;
}

/** Methodology identifiers written into dimension assessments and explanations. */
export const DIMENSION_SCORING_METHODS = {
  growth: 'growth_rate_centered_50',
  competition: 'competition_hhi_inverse',
  profitability: 'net_margin_percent',
} as const;

/** Maps a growth ratio to a 0–100 score centered at 50; ±50% saturates. */
export function scoreGrowthRate(value: number): number {
  const clamped = Math.min(0.5, Math.max(-0.5, value));
  return Math.round((50 + clamped * 100) * 10) / 10;
}

/** Maps a normalized 0–1 HHI to an inverse competition score. */
export function scoreCompetitionHhi(hhi: number): number {
  return Math.round((1 - Math.min(1, Math.max(0, hhi))) * 100);
}

/** Maps a saved scenario net margin ratio to a 0–100 profitability score. */
export function scoreProfitabilityMargin(netMargin: number): number {
  return Math.round(Math.min(1, Math.max(0, netMargin)) * 100);
}

export interface OpportunityScoreDraftInput {
  opportunityId: string;
  confidence: number;
  dimensions: Partial<Record<OpportunityDimension, OpportunityDimensionScoreInput>>;
}

export interface OpportunityScoreDraft {
  score?: number;
  scoreDrafts: PersistOpportunityScoreDraft[];
  evidence: Array<{ evidenceId: string; dimension: OpportunityDimension }>;
  breakdown: OpportunityScore;
}

const DIMENSIONS: readonly OpportunityDimension[] = [
  'demand',
  'growth',
  'competition',
  'profitability',
  'entryFeasibility',
];

function uniqueIds(ids: readonly string[]): string[] {
  return [...new Set(ids.map((id) => id.trim()).filter((id) => id.length > 0))];
}

export function buildOpportunityScoreDraft(
  input: OpportunityScoreDraftInput,
): OpportunityScoreDraft {
  const scores: OpportunityDimensionScores = {};
  const dimensionEvidence: Partial<Record<OpportunityDimension, string[]>> = {};
  const dimensionMethods: Partial<Record<OpportunityDimension, string>> = {};

  for (const dimension of DIMENSIONS) {
    const entry = input.dimensions[dimension];
    if (entry === undefined) continue;
    const evidenceIds = uniqueIds(entry.evidenceIds);
    if (evidenceIds.length === 0) continue;
    if (!Number.isFinite(entry.score) || entry.score < 0 || entry.score > 100) continue;
    scores[dimension] = entry.score;
    dimensionEvidence[dimension] = evidenceIds;
    const method = entry.method?.trim();
    if (method !== undefined && method.length > 0) {
      dimensionMethods[dimension] = method;
    }
  }

  const scored = scoreOpportunity({
    opportunityId: input.opportunityId,
    dimensions: scores,
    evidenceConfidence: input.confidence,
    dimensionEvidence,
  });
  // Below minimum coverage the opportunity stays unrated: no total score at all.
  const { totalScore: _partialTotal, ...unrated } = scored;
  const breakdown: OpportunityScore = scored.status === 'insufficient_data' ? unrated : scored;

  const scoreDrafts: PersistOpportunityScoreDraft[] = [];
  const evidence: OpportunityScoreDraft['evidence'] = [];
  for (const dimension of DIMENSIONS) {
    const score = breakdown.dimensions[dimension];
    if (score === undefined) continue;
    const evidenceIds = dimensionEvidence[dimension] ?? [];
    const method = dimensionMethods[dimension];
    scoreDrafts.push({
      dimension,
      score,
      confidence: input.confidence,
      weight: OPPORTUNITY_WEIGHTS[dimension],
      explanation: `${method === undefined ? '' : `method=${method}; `}coverage=${breakdown.coverage}; status=${breakdown.status}`,
      evidenceIds,
    });
    for (const evidenceId of evidenceIds) {
      evidence.push({ evidenceId, dimension });
    }
  }

  return {
    ...(breakdown.totalScore === undefined ? {} : { score: breakdown.totalScore }),
    scoreDrafts,
    evidence,
    breakdown,
  };
}
