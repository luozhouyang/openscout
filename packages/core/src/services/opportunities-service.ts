import { IdSchema } from '@openscout/contracts';
import type {
  Opportunity,
  OpportunityDetail,
  OpportunityDimension,
  OpportunityDimensionAssessment,
  OpportunityEvidence,
  OpportunityScore,
  OpportunityScoreExplanations,
  OpportunityScoreStatus,
} from '@openscout/contracts';
import { AppError } from '@openscout/shared';

export const OPPORTUNITY_IPC_CHANNELS = [
  'opportunities.list',
  'opportunities.get',
  'opportunities.recomputeScore',
] as const;

export type OpportunityIpcChannel = (typeof OPPORTUNITY_IPC_CHANNELS)[number];

export interface OpportunitiesServiceHandlers {
  list: (input: OpportunityListQuery) => Promise<Opportunity[]>;
  get: (input: { id: string }) => Promise<OpportunityDetail>;
  recomputeScore: (input: { id: string }) => Promise<OpportunityDetail>;
}

export interface OpportunityListQuery {
  nicheId?: string | undefined;
  status?: string | undefined;
  minScore?: number | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

/** One persisted score snapshot; the repository returns the newest per dimension. */
export interface OpportunityScoreRecordSource {
  dimension: OpportunityDimension;
  score: number;
  confidence?: number | undefined;
  explanation?: string | undefined;
  createdAt: string;
}

/** The narrow repository surface these handlers need. */
export interface OpportunityRecordSource {
  findById: (id: string) => Opportunity | undefined;
  list: (query: OpportunityListQuery) => Opportunity[];
  getLatestScores: (opportunityId: string) => OpportunityScoreRecordSource[];
  listEvidence: (opportunityId: string) => OpportunityEvidence[];
}

/** Optional reverse link lookup; wired once the container exposes product links. */
export interface OpportunityLinkSource {
  listProductIdsByOpportunity: (opportunityId: string) => string[];
}

export interface OpportunityScoringSource {
  recompute: (opportunityId: string) => OpportunityScore | unknown;
}

export interface OpportunityAssessmentSource {
  list: (opportunityId: string) => OpportunityDimensionAssessment[];
}

export interface OpportunitiesDependencies {
  opportunities: OpportunityRecordSource;
  links?: OpportunityLinkSource | undefined;
  scoring?: OpportunityScoringSource | undefined;
  assessments?: OpportunityAssessmentSource | undefined;
}

const DIMENSIONS: readonly OpportunityDimension[] = [
  'demand',
  'growth',
  'competition',
  'profitability',
  'entryFeasibility',
] as const;

/** Schema version stored alongside a derived snapshot; not a persisted column. */
const SCORE_VERSION = 'latest-per-dimension';

const MIN_SCORABLE_COVERAGE = 0.6;
const MIN_CONFIDENT_EVIDENCE = 0.5;

function clampConfidence(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
}

function newestPerDimension(records: OpportunityScoreRecordSource[]) {
  const byDimension = new Map<OpportunityDimension, OpportunityScoreRecordSource>();
  for (const record of records) {
    const current = byDimension.get(record.dimension);
    if (current === undefined || record.createdAt >= current.createdAt) {
      byDimension.set(record.dimension, record);
    }
  }
  return byDimension;
}

/**
 * Maps persisted per-dimension score rows to the contract `OpportunityScore`.
 *
 * Only measured dimensions are present. `missingData` lists the rest. Coverage
 * below 0.6 is `insufficient_data`; otherwise low average evidence confidence
 * is `low_confidence`, else `scored`.
 */
export function toOpportunityScore(
  opportunity: Pick<Opportunity, 'id' | 'score'>,
  records: OpportunityScoreRecordSource[],
): OpportunityScore | undefined {
  if (records.length === 0) {
    return undefined;
  }

  const latest = newestPerDimension(records);
  const dimensions: Partial<Record<OpportunityDimension, number>> = {};
  const explanations: OpportunityScoreExplanations = {};
  const confidences: number[] = [];
  for (const dimension of DIMENSIONS) {
    const record = latest.get(dimension);
    if (record === undefined) {
      continue;
    }
    dimensions[dimension] = record.score;
    if (record.explanation !== undefined && record.explanation.length > 0) {
      explanations[dimension] = record.explanation;
    }
    if (record.confidence !== undefined) {
      confidences.push(clampConfidence(record.confidence));
    }
  }
  const hasExplanations = Object.keys(explanations).length > 0;

  const missingData = DIMENSIONS.filter((dimension) => latest.get(dimension) === undefined);
  const coverage = (DIMENSIONS.length - missingData.length) / DIMENSIONS.length;
  const evidenceConfidence =
    confidences.length === 0
      ? 0
      : confidences.reduce((sum, value) => sum + value, 0) / confidences.length;
  const status: OpportunityScoreStatus =
    coverage < MIN_SCORABLE_COVERAGE
      ? 'insufficient_data'
      : evidenceConfidence < MIN_CONFIDENT_EVIDENCE
        ? 'low_confidence'
        : 'scored';

  return {
    opportunityId: opportunity.id,
    ...(opportunity.score === undefined ? {} : { totalScore: opportunity.score }),
    dimensions,
    ...(hasExplanations ? { explanations } : {}),
    evidenceConfidence,
    missingData,
    scoreVersion: SCORE_VERSION,
    coverage,
    status,
  };
}

function toOpportunityEvidence(link: OpportunityEvidence): OpportunityEvidence {
  return {
    opportunityId: link.opportunityId,
    evidenceId: link.evidenceId,
    dimension: link.dimension,
    weight: clampConfidence(link.weight),
  };
}

/** Stable evidence order so repeated reads serialize identically. */
function sortEvidence(links: OpportunityEvidence[]): OpportunityEvidence[] {
  return [...links]
    .map(toOpportunityEvidence)
    .sort(
      (left, right) =>
        left.dimension.localeCompare(right.dimension) ||
        left.evidenceId.localeCompare(right.evidenceId),
    );
}

function requireOpportunity(
  dependencies: OpportunitiesDependencies,
  opportunityId: string,
): Opportunity {
  const opportunity = dependencies.opportunities.findById(opportunityId);
  if (opportunity === undefined) {
    throw new AppError('INVALID_INPUT', `opportunity not found: ${opportunityId}`, {
      context: { reason: 'not_found', opportunityId },
    });
  }
  return opportunity;
}

function buildOpportunityDetail(
  dependencies: OpportunitiesDependencies,
  opportunityId: string,
): OpportunityDetail {
  const opportunity = requireOpportunity(dependencies, opportunityId);
  const score = toOpportunityScore(
    opportunity,
    dependencies.opportunities.getLatestScores(opportunity.id),
  );
  const evidence = sortEvidence(dependencies.opportunities.listEvidence(opportunity.id));
  const dimensionAssessments = dependencies.assessments?.list(opportunity.id);

  return {
    opportunity,
    ...(score === undefined ? {} : { score }),
    evidence,
    linkedProductIds: dependencies.links?.listProductIdsByOpportunity(opportunity.id) ?? [],
    ...(dimensionAssessments === undefined ? {} : { dimensionAssessments }),
  };
}

function buildOpportunitiesService(
  dependencies: OpportunitiesDependencies,
): OpportunitiesServiceHandlers {
  return {
    list: async (input) => {
      const query: OpportunityListQuery = {
        limit: input.limit ?? 50,
        offset: input.offset ?? 0,
        ...(input.nicheId === undefined ? {} : { nicheId: input.nicheId }),
        ...(input.status === undefined ? {} : { status: input.status }),
        ...(input.minScore === undefined ? {} : { minScore: input.minScore }),
      };
      return dependencies.opportunities.list(query);
    },
    get: async (input) => buildOpportunityDetail(dependencies, input.id),
    recomputeScore: async (input) => {
      requireOpportunity(dependencies, input.id);
      if (dependencies.scoring === undefined) {
        throw new AppError('NOT_IMPLEMENTED', 'opportunities.recomputeScore is not configured');
      }
      dependencies.scoring.recompute(input.id);
      return buildOpportunityDetail(dependencies, input.id);
    },
  };
}

export class OpportunitiesService {
  readonly list: OpportunitiesServiceHandlers['list'];
  readonly get: OpportunitiesServiceHandlers['get'];
  readonly recomputeScore: OpportunitiesServiceHandlers['recomputeScore'];
  constructor(dependencies: OpportunitiesDependencies) {
    const impl = buildOpportunitiesService(dependencies);
    this.list = impl.list;
    this.get = impl.get;
    this.recomputeScore = impl.recomputeScore;
  }
}
