import type {
  OpportunityDimension,
  OpportunityScore,
  ProfitScenario,
} from '@product-scout/contracts';
import type {
  OpportunityDimensionAssessmentRecord,
  OpportunityRepository,
  OpportunityScoringRepository,
  ProductLinkRepository,
} from '@product-scout/database';

import {
  buildOpportunityScoreDraft,
  DIMENSION_SCORING_METHODS,
  scoreCompetitionHhi,
  scoreGrowthRate,
  scoreProfitabilityMargin,
} from './opportunity-scoring.ts';

export interface ProductDimensionAssessmentInput {
  score: number;
  confidence?: number | undefined;
  evidenceIds: readonly string[];
  method: string;
  assessedAt: string;
}

export interface OpportunityScoringServiceDeps {
  assessments: Pick<OpportunityScoringRepository, 'list' | 'upsert' | 'delete'>;
  opportunities: Pick<OpportunityRepository, 'replaceScoreSnapshot'>;
  links: Pick<ProductLinkRepository, 'listOpportunities'>;
  now?: (() => string) | undefined;
  /** Reserved deterministic id source, matching the shared service conventions. */
  createId?: (() => string) | undefined;
}

interface SanitizedAssessment {
  score: number;
  confidence?: number | undefined;
  evidenceIds: string[];
  method: string;
  assessedAt: string;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function uniqueStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

function sanitizeAssessment(
  input: ProductDimensionAssessmentInput,
): SanitizedAssessment | undefined {
  if (!Number.isFinite(input.score) || input.score < 0 || input.score > 100) {
    return undefined;
  }
  const evidenceIds = uniqueStrings(input.evidenceIds);
  if (evidenceIds.length === 0) {
    return undefined;
  }
  const method = input.method.trim();
  if (method.length === 0) {
    return undefined;
  }
  const confidence =
    input.confidence === undefined || !Number.isFinite(input.confidence)
      ? undefined
      : clamp01(input.confidence);
  return {
    score: input.score,
    ...(confidence === undefined ? {} : { confidence }),
    evidenceIds,
    method,
    assessedAt: input.assessedAt,
  };
}

/**
 * Evidence-backed opportunity scoring closure.
 *
 * Each linked product writes one assessment per measured dimension; the
 * opportunity-level snapshot is recomputed by averaging same-dimension
 * assessments across products. Dimensions without evidence are never scored,
 * and the total score still obeys the shared coverage >= 0.6 rule.
 */
export class OpportunityScoringService {
  private readonly now: () => string;

  constructor(private readonly deps: OpportunityScoringServiceDeps) {
    this.now = deps.now ?? (() => new Date().toISOString());
  }

  replaceProductDimension(
    productId: string,
    dimension: OpportunityDimension,
    assessment: ProductDimensionAssessmentInput | undefined,
  ): void {
    const linked = this.deps.links.listOpportunities(productId);
    const clean = assessment === undefined ? undefined : sanitizeAssessment(assessment);
    for (const link of linked) {
      if (clean === undefined) {
        this.deps.assessments.delete(link.opportunityId, productId, dimension);
      } else {
        this.deps.assessments.upsert({
          opportunityId: link.opportunityId,
          productId,
          dimension,
          score: clean.score,
          ...(clean.confidence === undefined ? {} : { confidence: clean.confidence }),
          evidenceIds: clean.evidenceIds,
          method: clean.method,
          assessedAt: clean.assessedAt,
          updatedAt: this.now(),
        });
      }
      this.recompute(link.opportunityId);
    }
  }

  recordProfitability(productId: string, scenario: ProfitScenario): void {
    if (scenario.productId !== productId) {
      return;
    }
    const evidenceId = scenario.input.quoteEvidenceId?.trim();
    const netMargin = scenario.result.netMargin;
    if (evidenceId === undefined || evidenceId.length === 0 || !Number.isFinite(netMargin)) {
      // Recording a product scenario without valid quote evidence must clear
      // any previous evidence-backed assessment rather than leave it stale.
      this.replaceProductDimension(productId, 'profitability', undefined);
      return;
    }
    this.replaceProductDimension(productId, 'profitability', {
      score: scoreProfitabilityMargin(netMargin),
      evidenceIds: [evidenceId],
      method: DIMENSION_SCORING_METHODS.profitability,
      assessedAt: this.now(),
    });
  }

  recompute(opportunityId: string): OpportunityScore {
    const rows = this.deps.assessments.list(opportunityId);
    const grouped = new Map<OpportunityDimension, OpportunityDimensionAssessmentRecord[]>();
    for (const row of rows) {
      const list = grouped.get(row.dimension);
      if (list === undefined) {
        grouped.set(row.dimension, [row]);
      } else {
        list.push(row);
      }
    }

    const dimensions: Partial<
      Record<OpportunityDimension, { score: number; evidenceIds: string[]; method?: string }>
    > = {};
    const dimensionConfidences: number[] = [];
    for (const [dimension, entries] of grouped) {
      const validEntries = entries.filter(
        (entry) =>
          Number.isFinite(entry.score) &&
          entry.score >= 0 &&
          entry.score <= 100 &&
          uniqueStrings(entry.evidenceIds).length > 0,
      );
      if (validEntries.length === 0) continue;
      const score = round(
        validEntries.reduce((sum, entry) => sum + entry.score, 0) / validEntries.length,
        1,
      );
      const evidenceIds = uniqueStrings(validEntries.flatMap((entry) => entry.evidenceIds));
      if (evidenceIds.length === 0) continue;
      const confidence =
        validEntries.reduce(
          (sum, entry) => sum + (entry.confidence === undefined ? 0.5 : clamp01(entry.confidence)),
          0,
        ) / validEntries.length;
      dimensionConfidences.push(confidence);
      const methods = uniqueStrings(validEntries.map((entry) => entry.method));
      dimensions[dimension] = {
        score,
        evidenceIds,
        ...(methods.length === 0 ? {} : { method: methods.join('+') }),
      };
    }

    const averageConfidence =
      dimensionConfidences.length === 0
        ? 0
        : round(
            dimensionConfidences.reduce((sum, value) => sum + value, 0) /
              dimensionConfidences.length,
            4,
          );
    const draft = buildOpportunityScoreDraft({
      opportunityId,
      confidence: averageConfidence,
      dimensions,
    });
    this.deps.opportunities.replaceScoreSnapshot(
      opportunityId,
      {
        ...(draft.score === undefined ? {} : { score: draft.score }),
        drafts: draft.scoreDrafts,
      },
      this.now(),
    );
    return draft.breakdown;
  }

  recomputeForProduct(productId: string): OpportunityScore[] {
    return this.deps.links
      .listOpportunities(productId)
      .map((link) => this.recompute(link.opportunityId));
  }
}

export { scoreCompetitionHhi, scoreGrowthRate, scoreProfitabilityMargin };
