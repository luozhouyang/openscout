import { createHash } from 'node:crypto';

import type {
  JsonObject,
  ResearchArtifact,
  ResearchArtifactKind,
  ResearchBudget,
  ResearchContext,
  ResearchCoverage,
  ResearchCriticFinding,
  ResearchCriticReport,
  ResearchNoteKind,
  ResearchPublishResult,
  ResearchRun,
  ResearchRunNote,
} from '@product-scout/contracts';
import type {
  ResearchEvent,
  ResearchRunRepository,
  SaveRunReportInput,
} from '@product-scout/database';
import type { ReportDocument } from '@product-scout/report-engine';
import { AppError, newId } from '@product-scout/shared';

import {
  computeCoverage,
  deriveGaps,
  deriveUnknowns,
  type CoverageListing,
} from './research-run-coverage.ts';
import { checkPublishable, reviewRun } from './research-run-review.ts';

export interface CreateResearchRunInput {
  sessionId?: string | undefined;
  objective: string;
  markets?: readonly string[] | undefined;
  platforms?: readonly string[] | undefined;
  constraints?: Record<string, unknown> | undefined;
}

export interface RecordArtifactInput {
  researchId: string;
  kind: ResearchArtifactKind;
  scope: Record<string, unknown>;
  output: unknown;
  evidenceIds?: readonly string[] | undefined;
  unknowns?: readonly string[] | undefined;
}

export interface RecordResearchEventInput {
  researchId: string;
  tool: string;
  inputHash: string;
  outcome: 'ok' | 'refused' | 'error';
  durationMs?: number | undefined;
  evidenceIds?: readonly string[] | undefined;
}

export interface ResearchRunServicePort {
  create(input: CreateResearchRunInput): ResearchRun;
  getBySession(sessionId: string): ResearchRun | undefined;
  getContext(researchId: string): ResearchContext;
  /** Records the new objective as a note and overwrites the run's objective. */
  updateObjective(researchId: string, objective: string): ResearchRun | undefined;
  note(
    researchId: string,
    kind: ResearchNoteKind,
    content: string,
    evidenceIds?: string[],
  ): ResearchRunNote;
  recordArtifact(input: RecordArtifactInput): ResearchArtifact;
  review(researchId: string): ResearchCriticReport;
  finalize(
    researchId: string,
    options?: { allowInconclusive?: boolean | undefined },
  ): Promise<ResearchPublishResult>;
  persistOpportunities(
    researchId: string,
    opportunities: readonly unknown[],
    evidenceIds: readonly string[],
    niches?: readonly unknown[],
  ): void;
  /** Returns whether the run exists and the task was linked. */
  linkTask(researchId: string, taskId: string): boolean;
  listTaskIds(researchId: string): string[];
  saveReport(input: SaveRunReportInput): void;
  recordEvent(input: RecordResearchEventInput): void;
}

export interface ReportWriterPort {
  write(input: {
    researchId: string;
    document: ReportDocument;
    evidenceIds: string[];
  }): Promise<{ reportId: string; filePath: string }>;
}

export interface OpportunityWriterPort {
  persistOpportunities(input: {
    researchId: string;
    markets: readonly string[];
    platforms: readonly string[];
    opportunities: readonly unknown[];
    evidenceIds: readonly string[];
    niches?: readonly unknown[] | undefined;
  }): void;
}

/** Read-only listing corpus consumed when computing run coverage. */
export interface ResearchRunListingsPort {
  list(): readonly CoverageListing[];
}

export interface ResearchRunObservationsPort {
  listByListing(listingId: string): readonly { observedAt: string }[];
}

export interface ResearchRunReviewsPort {
  listByListing(listingId: string): readonly unknown[];
}

export interface ResearchRunServiceOptions {
  runs: ResearchRunRepository;
  listings: ResearchRunListingsPort;
  observations: ResearchRunObservationsPort;
  reviews: ResearchRunReviewsPort;
  writer: ReportWriterPort;
  opportunities?: OpportunityWriterPort | undefined;
  now?: (() => Date) | undefined;
  createId?: (() => string) | undefined;
}

/**
 * Application facade over the research run blackboard.
 *
 * The service owns the judgment-free mechanics: reading the current state,
 * hashing derived artifacts so a changed dataset invalidates them, enforcing
 * the publish contract and handing the final document to a report writer. It
 * never invents observations or evidence.
 */
export class ResearchRunService implements ResearchRunServicePort {
  private readonly runs: ResearchRunRepository;
  private readonly listings: ResearchRunListingsPort;
  private readonly observations: ResearchRunObservationsPort;
  private readonly reviews: ResearchRunReviewsPort;
  private readonly writer: ReportWriterPort;
  private readonly opportunities: OpportunityWriterPort | undefined;
  private readonly now: () => Date;
  private readonly createId: () => string;

  constructor(options: ResearchRunServiceOptions) {
    this.runs = options.runs;
    this.listings = options.listings;
    this.observations = options.observations;
    this.reviews = options.reviews;
    this.writer = options.writer;
    this.opportunities = options.opportunities;
    this.now = options.now ?? (() => new Date());
    this.createId = options.createId ?? newId;
  }

  create(input: CreateResearchRunInput): ResearchRun {
    if (input.sessionId !== undefined) {
      const existing = this.runs.findBySessionId(input.sessionId);
      if (existing !== undefined) {
        throw new AppError(
          'INVALID_INPUT',
          `a research run already exists for session ${input.sessionId}`,
          { context: { researchId: existing.id, sessionId: input.sessionId } },
        );
      }
    }

    return this.runs.create({
      ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
      objective: input.objective,
      markets: input.markets === undefined ? [] : [...input.markets],
      platforms: input.platforms === undefined ? [] : [...input.platforms],
      constraints: (input.constraints ?? {}) as JsonObject,
      createdAt: this.nowIso(),
    });
  }

  getBySession(sessionId: string): ResearchRun | undefined {
    return this.runs.findBySessionId(sessionId);
  }

  getContext(researchId: string): ResearchContext {
    const research = this.requireRun(researchId);
    const artifacts = this.runs.listArtifacts(researchId);
    const notes = this.runs.listNotes(researchId);
    const coverage = this.coverageFor(research);
    const unknowns = uniqueStrings([
      ...deriveUnknowns(coverage),
      ...artifacts.flatMap((artifact) => artifact.unknowns),
    ]);

    return {
      research,
      coverage,
      unknowns,
      gaps: deriveGaps(coverage, artifacts),
      artifacts,
      notes,
      budget: budgetFor(this.runs.listEvents(researchId)),
    };
  }

  updateObjective(researchId: string, objective: string): ResearchRun | undefined {
    if (this.runs.findById(researchId) === undefined) {
      return undefined;
    }
    this.note(researchId, 'objective', objective);
    return this.runs.updateObjective(researchId, objective);
  }

  note(
    researchId: string,
    kind: ResearchNoteKind,
    content: string,
    evidenceIds: string[] = [],
  ): ResearchRunNote {
    this.requireRun(researchId);
    return this.runs.appendNote({
      researchId,
      kind,
      content,
      evidenceIds: [...evidenceIds],
      createdAt: this.nowIso(),
    });
  }

  recordArtifact(input: RecordArtifactInput): ResearchArtifact {
    const run = this.requireRun(input.researchId);
    const existing = this.runs.listArtifacts(input.researchId);
    const coverage = this.coverageFor(run);
    const inputHash = createHash('sha256')
      .update(
        JSON.stringify({
          scope: input.scope,
          output: input.output,
          // Evidence and unknowns are inputs too: improved evidence or a
          // narrower unknown set must produce a new artifact, not replay a
          // stale conclusion.
          evidenceIds: input.evidenceIds ?? [],
          unknowns: input.unknowns ?? [],
          dataset: coverage,
        }),
      )
      .digest('hex');

    // A replay of the same computation reuses its row instead of tripping the
    // unique (research, kind, hash) index; only genuinely different inputs
    // invalidate the previous fresh artifact.
    const duplicate = existing.find(
      (artifact) => artifact.kind === input.kind && artifact.inputHash === inputHash,
    );
    const incomingTool = scopeTool(input.scope);
    const incomingScope = stableSerialize(input.scope);
    for (const artifact of existing) {
      // Only the same read tool over the same scope supersedes an artifact.
      // Another listing, market or query is a sibling, not a replacement.
      if (
        artifact.kind === input.kind &&
        artifact.status === 'fresh' &&
        artifact.inputHash !== inputHash &&
        sameScopeTool(scopeTool(artifact.scope), incomingTool) &&
        stableSerialize(artifact.scope) === incomingScope
      ) {
        this.runs.setArtifactStatus(artifact.id, 'stale');
      }
    }

    const artifact =
      duplicate === undefined
        ? this.runs.saveArtifact({
            researchId: input.researchId,
            kind: input.kind,
            scope: input.scope as JsonObject,
            output: input.output,
            evidenceIds: input.evidenceIds ?? [],
            unknowns: input.unknowns ?? [],
            inputHash,
            computedAt: this.nowIso(),
          })
        : (this.runs.setArtifactStatus(duplicate.id, 'fresh') ?? duplicate);

    // The tool-call recorder already logs the call that produced this
    // artifact; appending an event here would double count the budget.
    return artifact;
  }

  review(researchId: string): ResearchCriticReport {
    const context = this.getContext(researchId);
    return reviewRun({
      coverage: context.coverage,
      artifacts: context.artifacts,
      notes: context.notes,
      budget: context.budget,
      objective: context.research.objective,
      now: () => this.nowIso(),
    });
  }

  async finalize(
    researchId: string,
    options: { allowInconclusive?: boolean | undefined } = {},
  ): Promise<ResearchPublishResult> {
    const run = this.requireRun(researchId);
    if (run.status === 'finalized') {
      throw new AppError('INVALID_INPUT', 'research run is already finalized', {
        context: { researchId },
      });
    }

    const context = this.getContext(researchId);
    const allowInconclusive = options.allowInconclusive ?? false;
    const check = checkPublishable({
      coverage: context.coverage,
      artifacts: context.artifacts,
      notes: context.notes,
      budget: context.budget,
      objective: context.research.objective,
      allowInconclusive,
      now: () => this.nowIso(),
    });

    if (!check.ok) {
      throw new AppError(
        'CONTRACT_REFUSED',
        'research cannot be published until the blocking findings are resolved',
        { context: { researchId, findings: check.findings } },
      );
    }

    const generatedAt = this.nowIso();
    const evidenceIds = uniqueStrings([
      ...context.artifacts.flatMap((artifact) => artifact.evidenceIds),
      ...context.notes.flatMap((note) => note.evidenceIds),
    ]);
    const status: ResearchPublishResult['status'] = allowInconclusive
      ? 'inconclusive'
      : 'published';
    const written = await this.writer.write({
      researchId,
      document: buildReportDocument(
        context,
        {
          status,
          confidence: check.confidence,
          findings: check.findings,
          unknowns: check.unknowns,
          nextDataToCollect: check.nextDataToCollect,
        },
        evidenceIds,
        generatedAt,
      ),
      evidenceIds,
    });
    const reportId = written.reportId.length > 0 ? written.reportId : this.createId();

    this.runs.saveReport({
      id: reportId,
      researchId,
      format: 'markdown',
      filePath: written.filePath,
      generatedAt,
      evidenceIds,
      opportunityIds: [],
    });
    this.runs.updateStatus(researchId, 'finalized');

    return {
      status,
      reportId,
      filePath: written.filePath,
      confidence: check.confidence,
      unknowns: check.unknowns,
      nextDataToCollect: check.nextDataToCollect,
      findings: check.findings,
    };
  }

  persistOpportunities(
    researchId: string,
    opportunities: readonly unknown[],
    evidenceIds: readonly string[],
    niches?: readonly unknown[],
  ): void {
    const run = this.requireRun(researchId);
    if (this.opportunities === undefined) {
      throw new AppError(
        'NOT_IMPLEMENTED',
        'Opportunity persistence is not configured for this research run service',
        { context: { researchId } },
      );
    }

    this.opportunities.persistOpportunities({
      researchId,
      markets: run.markets,
      platforms: run.platforms,
      opportunities,
      evidenceIds,
      ...(niches === undefined ? {} : { niches }),
    });
  }

  linkTask(researchId: string, taskId: string): boolean {
    return this.runs.linkTask(researchId, taskId);
  }

  listTaskIds(researchId: string): string[] {
    return this.runs.listTaskIds(researchId);
  }

  saveReport(input: SaveRunReportInput): void {
    this.runs.saveReport(input);
  }

  recordEvent(input: RecordResearchEventInput): void {
    this.runs.appendEvent({
      researchId: input.researchId,
      tool: input.tool,
      inputHash: input.inputHash,
      outcome: input.outcome,
      durationMs: input.durationMs ?? 0,
      ...(input.evidenceIds === undefined ? {} : { evidenceIds: input.evidenceIds }),
      createdAt: this.nowIso(),
    });
  }

  private requireRun(researchId: string): ResearchRun {
    const run = this.runs.findById(researchId);
    if (run === undefined) {
      throw new AppError('INVALID_INPUT', `research run not found: ${researchId}`, {
        context: { researchId },
      });
    }
    return run;
  }

  private coverageFor(run: ResearchRun): ResearchCoverage {
    return computeCoverage({
      platforms: run.platforms,
      listings: this.listings.list(),
      observationsFor: (listingId) => this.observations.listByListing(listingId),
      reviewsFor: (listingId) => this.reviews.listByListing(listingId),
    });
  }

  private nowIso(): string {
    return this.now().toISOString();
  }
}

function budgetFor(events: readonly ResearchEvent[]): ResearchBudget {
  return {
    toolCalls: events.length,
    collections: events.filter(
      (event) =>
        event.tool === 'collect' ||
        event.tool.startsWith('collect_') ||
        event.tool === 'search_marketplace_products',
    ).length,
    elapsedMs: events.reduce((total, event) => total + event.durationMs, 0),
  };
}

interface ReportPublishOutcome {
  status: ResearchPublishResult['status'];
  confidence: number;
  findings: readonly ResearchCriticFinding[];
  unknowns: readonly string[];
  nextDataToCollect: readonly string[];
}

function artifactsOfKind(
  artifacts: readonly ResearchArtifact[],
  kind: ResearchArtifactKind,
): ResearchArtifact[] {
  return artifacts.filter((artifact) => artifact.kind === kind);
}

function formatArtifactLines(artifacts: readonly ResearchArtifact[]): string | undefined {
  if (artifacts.length === 0) return undefined;
  return artifacts
    .map(
      (artifact) =>
        `- ${artifact.kind}（${artifact.status}，${artifact.computedAt}）：${summarizeOutput(artifact.output)}`,
    )
    .join('\n');
}

function artifactSection(
  artifacts: readonly ResearchArtifact[],
  kind: ResearchArtifactKind,
): string | undefined {
  return formatArtifactLines(artifactsOfKind(artifacts, kind));
}

function sourcingSection(artifacts: readonly ResearchArtifact[]): string | undefined {
  const lines: string[] = [];
  for (const artifact of artifactsOfKind(artifacts, 'entry')) {
    const output = artifact.output;
    if (output === null || typeof output !== 'object' || Array.isArray(output)) continue;
    const recommendations = (output as Record<string, unknown>)['sourcingRecommendations'];
    if (!Array.isArray(recommendations) || recommendations.length === 0) continue;
    lines.push(`- ${artifact.kind} sourcingRecommendations：${summarizeOutput(recommendations)}`);
  }
  return lines.length === 0 ? undefined : lines.join('\n');
}

function evidenceForKinds(
  artifacts: readonly ResearchArtifact[],
  kinds: readonly ResearchArtifactKind[],
): string[] {
  return uniqueStrings(
    artifacts
      .filter((artifact) => kinds.includes(artifact.kind))
      .flatMap((artifact) => artifact.evidenceIds),
  );
}

export function buildReportDocument(
  context: ResearchContext,
  outcome: ReportPublishOutcome,
  evidenceIds: readonly string[],
  generatedAt: string,
): ReportDocument {
  const { research, coverage, artifacts, notes } = context;
  const publishStatusLine = `- 发布状态：${outcome.status === 'published' ? '已发布' : '不确定发布（inconclusive）'}`;
  const confidenceLine = `- 置信度：${outcome.confidence.toFixed(2)}`;
  const coverageLines = [
    `- 平台：${research.platforms.length === 0 ? '未指定' : research.platforms.join('、')}`,
    `- 市场：${research.markets.length === 0 ? '未指定' : research.markets.join('、')}`,
    `- Listings：${coverage.listings}`,
    `- 有价格：${Math.round(coverage.priced * 100)}%`,
    `- 卖家：${coverage.sellers}`,
    `- 观测点：${coverage.observationPoints}`,
    `- 评论：${coverage.reviews}`,
  ];
  const noteLines = notes.map((note) => `- [${note.kind}] ${note.content}`);
  const nextDataLines = outcome.nextDataToCollect.map((item) => `- 待补数据：${item}`);
  // The persisted report records how it was published and what the critic
  // objected to, so a reader never sees a conclusion without its caveats.
  const riskLines = [
    publishStatusLine,
    confidenceLine,
    ...outcome.unknowns.map((unknown) => `未知：${unknown}`),
    ...outcome.findings.map(
      (finding) => `[${finding.severity}] ${finding.code}: ${finding.message}`,
    ),
    ...nextDataLines,
  ];

  const discovery = artifactSection(artifacts, 'discovery');
  const customers = artifactSection(artifacts, 'customer');
  const marketArtifacts = artifactSection(artifacts, 'market');
  const competition = artifactSection(artifacts, 'competition');
  const profit = artifactSection(artifacts, 'profit');
  const entryPlan = artifactSection(artifacts, 'entry');
  const sourcing = sourcingSection(artifacts);

  const sectionEvidence: NonNullable<ReportDocument['sectionEvidence']> = {};
  const opportunityEvidence = evidenceForKinds(artifacts, ['discovery']);
  const customerEvidence = evidenceForKinds(artifacts, ['customer']);
  const marketEvidence = evidenceForKinds(artifacts, ['market']);
  const competitionEvidence = evidenceForKinds(artifacts, ['competition']);
  const profitEvidence = evidenceForKinds(artifacts, ['profit']);
  const entryEvidence = evidenceForKinds(artifacts, ['entry']);
  if (opportunityEvidence.length > 0) sectionEvidence.opportunity = opportunityEvidence;
  if (customerEvidence.length > 0) sectionEvidence.customers = customerEvidence;
  if (marketEvidence.length > 0) sectionEvidence.market = marketEvidence;
  if (competitionEvidence.length > 0) sectionEvidence.competition = competitionEvidence;
  if (profitEvidence.length > 0) sectionEvidence.profit = profitEvidence;
  if (entryEvidence.length > 0) {
    sectionEvidence.sourcing = entryEvidence;
    sectionEvidence.entryPlan = entryEvidence;
  }

  const opportunityParts = [discovery, noteLines.length > 0 ? noteLines.join('\n') : undefined].filter(
    (part): part is string => part !== undefined,
  );

  return {
    title: research.objective,
    generatedAt,
    executiveSummary: [
      `研究目标：${research.objective}`,
      ...coverageLines,
      publishStatusLine,
      confidenceLine,
    ].join('\n'),
    ...(opportunityParts.length === 0 ? {} : { opportunity: opportunityParts.join('\n') }),
    ...(customers === undefined ? {} : { customers }),
    market: marketArtifacts ?? coverageLines.join('\n'),
    ...(competition === undefined ? {} : { competition }),
    ...(profit === undefined ? {} : { profit }),
    ...(sourcing === undefined ? {} : { sourcing }),
    ...(entryPlan === undefined ? {} : { entryPlan }),
    risks: riskLines,
    sources: evidenceIds.map((id) => ({ title: id })),
    evidence: evidenceIds.map((id) => ({ id })),
    ...(Object.keys(sectionEvidence).length === 0 ? {} : { sectionEvidence }),
  };
}

function summarizeOutput(output: unknown): string {
  if (output === undefined || output === null) {
    return '（空）';
  }
  if (typeof output === 'string') {
    return output;
  }
  try {
    const text = JSON.stringify(output);
    return text.length > 2000 ? `${text.slice(0, 1997)}...` : text;
  } catch {
    return String(output);
  }
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values)];
}

/**
 * Read tool recorded in an artifact scope. Older artifacts predate tool
 * scoping, so an absent value must keep matching for back-compat.
 */
function scopeTool(scope: unknown): string | undefined {
  if (scope === null || typeof scope !== 'object' || Array.isArray(scope)) {
    return undefined;
  }
  const tool = (scope as Record<string, unknown>)['tool'];
  return typeof tool === 'string' && tool.length > 0 ? tool : undefined;
}

/**
 * Artifacts only stale each other when they come from the same read tool.
 * Different tools of one kind (e.g. two `market` reads) are independent.
 */
function sameScopeTool(left: string | undefined, right: string | undefined): boolean {
  return left === undefined || right === undefined || left === right;
}

/**
 * Key-order independent serialization used to compare artifact scopes.
 * Re-running one read over a different listing, market or query must not
 * invalidate its siblings, so scope equality is checked structurally.
 */
function stableSerialize(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableSerialize).join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const entries = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableSerialize(record[key])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'undefined';
}
