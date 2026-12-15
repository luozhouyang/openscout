import type {
  ResearchArtifact,
  ResearchBudget,
  ResearchCoverage,
  ResearchCriticFinding,
  ResearchCriticReport,
  ResearchRunNote,
} from '@product-scout/contracts';

import { deriveUnknowns } from './research-run-coverage.ts';
import { validateSixQuestionArtifacts } from './six-question-artifacts.ts';

export type { ResearchBudget };

export interface ReviewInput {
  coverage: ResearchCoverage;
  artifacts: readonly ResearchArtifact[];
  notes: readonly ResearchRunNote[];
  budget: ResearchBudget;
  objective: string;
  /** Injectable clock so `checkedAt` is deterministic in tests. */
  now?: (() => string) | undefined;
}
export type PublishCheckInput = ReviewInput & { allowInconclusive: boolean };
export type PublishCheck =
  | {
      ok: true;
      unknowns: string[];
      nextDataToCollect: string[];
      confidence: number;
      findings: ResearchCriticFinding[];
    }
  | { ok: false; findings: ResearchCriticFinding[] };

const GROWTH_WORDS = /增长|上升|rising|growing|growth/i;

/** Findings that block a conclusive publish. */
const PUBLISH_BLOCKING_CODES = new Set([
  'stale_artifact',
  'unsupported_claim',
  'contradiction',
  'no_coverage',
  'empty_artifact',
]);

const NO_COVERAGE_MESSAGE = 'No listings were collected, so no conclusion can be published.';

export function reviewRun(input: ReviewInput): ResearchCriticReport {
  const findings: ResearchCriticFinding[] = [];
  if (input.coverage.listings === 0) {
    findings.push({
      code: 'no_coverage',
      severity: 'error',
      message: NO_COVERAGE_MESSAGE,
    });
  }
  for (const artifact of input.artifacts) {
    if (artifact.status === 'stale') {
      findings.push({
        code: 'stale_artifact',
        severity: 'warning',
        message: `${artifact.kind} is stale; the dataset changed after it was computed.`,
        artifactId: artifact.id,
      });
    }
    if (artifact.evidenceIds.length === 0) {
      findings.push({
        code: 'unsupported_claim',
        severity: 'error',
        message: `${artifact.kind} has no evidence ids.`,
        artifactId: artifact.id,
      });
    }
  }
  findings.push(...validateSixQuestionArtifacts(input.artifacts, input.coverage));
  if (input.coverage.listings > 0 && input.coverage.listings < 10) {
    findings.push({
      code: 'small_sample',
      severity: 'warning',
      message: 'Fewer than 10 listings; conclusions are directional only.',
    });
  }
  if (input.coverage.observationPoints < 2) {
    findings.push({
      code: 'no_trend_points',
      severity: 'warning',
      message: 'Fewer than two observation points; growth and seasonality must stay unknown.',
    });
  }
  for (const note of input.notes) {
    // Only a conclusion (`finding`) can contradict the data; an observation or
    // objective note merely records what was seen or asked for.
    if (
      note.kind === 'finding' &&
      input.coverage.observationPoints < 2 &&
      GROWTH_WORDS.test(note.content)
    ) {
      findings.push({
        code: 'contradiction',
        severity: 'error',
        message: `Note claims growth with only ${input.coverage.observationPoints} observation point(s).`,
      });
    }
  }
  if (input.budget.toolCalls >= 55) {
    findings.push({
      code: 'budget_warning',
      severity: 'info',
      message: 'Tool-call budget is nearly exhausted.',
    });
  }
  const wantsProfit = /利润|profit|margin/i.test(input.objective);
  if (wantsProfit && !input.artifacts.some((artifact) => artifact.kind === 'profit')) {
    findings.push({
      code: 'missing_dimension',
      severity: 'warning',
      message: 'Objective mentions profit but no profit artifact exists.',
    });
  }
  const now = input.now ?? (() => new Date().toISOString());
  return { findings, checkedAt: now() };
}

/**
 * The review findings that decide whether a report may be published: stale
 * artifacts, unsupported claims, contradictions and missing coverage. Anything
 * else stays a note on the report. Built from `reviewRun` so the gate and the
 * report agree.
 */
export function buildPublishFindings(input: ReviewInput): ResearchCriticFinding[] {
  return reviewRun(input).findings.filter((finding) => PUBLISH_BLOCKING_CODES.has(finding.code));
}

export function checkPublishable(input: PublishCheckInput): PublishCheck {
  // `reviewRun` owns `no_coverage`; the gate only reads its findings so the
  // critic report and the publish gate cannot diverge. An inconclusive publish
  // is allowed to proceed, so that finding is downgraded to a warning.
  const publishFindings = buildPublishFindings(input).map((finding) =>
    input.allowInconclusive && finding.code === 'no_coverage'
      ? { ...finding, severity: 'warning' as const }
      : finding,
  );
  const blocking = input.allowInconclusive ? [] : publishFindings;
  if (blocking.length > 0) return { ok: false, findings: publishFindings };

  const unknowns = [
    ...new Set([
      ...deriveUnknowns(input.coverage),
      ...input.artifacts.flatMap((artifact) => artifact.unknowns),
      ...(input.allowInconclusive &&
      publishFindings.some((finding) => finding.code === 'stale_artifact')
        ? ['stale_artifacts']
        : []),
    ]),
  ];
  const confidence = input.allowInconclusive ? 0.3 : input.coverage.priced >= 0.9 ? 0.75 : 0.5;
  return {
    ok: true,
    unknowns,
    nextDataToCollect: unknowns.includes('growth')
      ? ['second observation after 14 days']
      : unknowns.includes('price')
        ? ['backfill listing prices']
        : [],
    confidence,
    findings: publishFindings,
  };
}
