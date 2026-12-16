import type {
  OpportunityDimension,
  OpportunityScore as ContractOpportunityScore,
  OpportunityScoreStatus,
} from '@openscout/contracts';

export type { OpportunityDimension, OpportunityScoreStatus };

/**
 * Opportunity scoring model (architecture §12).
 *
 * A score is a weighted average of five normalized dimensions. The weights are
 * versioned with the score so a later weight configuration can be compared
 * against earlier results. Credibility is deliberately *not* part of the score:
 * `evidenceConfidence` travels beside `totalScore` so a high score backed by
 * weak evidence is never presented as a certainty.
 *
 * Missing data is represented as an absent property, never as `0` (pessimistic)
 * or `100` (optimistic). A dimension also counts as missing when no evidence
 * supports it. See `missing-data.ts` for the renormalization rule.
 */

/** Dimension order is also the order used in `missingData` and coverage math. */
export const OPPORTUNITY_DIMENSIONS = [
  'demand',
  'growth',
  'competition',
  'profitability',
  'entryFeasibility',
] as const satisfies readonly OpportunityDimension[];

/** §12.1 weights: 25 / 15 / 20 / 25 / 15 (sum 1). */
export const OPPORTUNITY_WEIGHTS = {
  demand: 0.25,
  growth: 0.15,
  competition: 0.2,
  profitability: 0.25,
  entryFeasibility: 0.15,
} as const satisfies Record<OpportunityDimension, number>;

export const OPPORTUNITY_SCORE_VERSION = 'opportunity-v1';

/** Below this share of available weight the score is not usable. */
export const MIN_SCORABLE_COVERAGE = 0.6;

/** Below this evidence confidence the score is only indicative. */
export const MIN_CONFIDENT_EVIDENCE = 0.5;

/** Decimal places used when values leave the engine (floating-point noise only). */
export const OUTPUT_PRECISION = 10;

/** Dimension values accepted by the engine, partial by design. */
export type OpportunityDimensionScores = ContractOpportunityScore['dimensions'];

/**
 * The shared contract type. The engine never redeclares the domain shape, so
 * its partial output can validate directly against `OpportunityScoreSchema`.
 */
export type OpportunityScore = ContractOpportunityScore;

export interface OpportunityScoreInput {
  /** Trimmed before use; an empty identifier is rejected. */
  opportunityId: string;
  /** Dimensions in the 0–100 range. Omit a dimension when it is unknown. */
  dimensions: OpportunityDimensionScores;
  /** Evidence credibility in the 0–1 range; separated from the score itself. */
  evidenceConfidence: number;
  /**
   * Score-level evidence shared by every supplied dimension. A dimension is
   * only measured when this list or `dimensionEvidence[dimension]` is non-empty.
   */
  evidenceIds?: readonly string[] | undefined;
  /**
   * Per-dimension evidence. Takes precedence over `evidenceIds`; an explicit
   * empty list marks that dimension as unsupported even if score-level evidence
   * exists.
   */
  dimensionEvidence?: Partial<Record<OpportunityDimension, readonly string[]>> | undefined;
}

/**
 * Accepts a dimension value only when it is a finite number inside 0–100.
 * Out-of-range and non-finite values are treated as missing, not clamped:
 * clamping a sentinel such as `-1` into a measured `0` would recreate the
 * "missing as zero" hazard. Collectors must normalize values before scoring.
 */
export function normalizeScore(value: number): number | undefined {
  if (!Number.isFinite(value) || value < 0 || value > 100) {
    return undefined;
  }
  return value;
}

/** Clamps a credibility value to 0–1; non-finite input falls back to 0. */
export function clampConfidence(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
}

/** Rounds to a fixed number of decimal places without locale-sensitive formatting. */
export function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}
