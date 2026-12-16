import { and, asc, desc, eq, sql } from 'drizzle-orm';

import type {
  JsonObject,
  ResearchArtifact,
  ResearchArtifactKind,
  ResearchArtifactStatus,
  ResearchNoteKind,
  ResearchReport,
  ResearchRun,
  ResearchRunNote,
  ResearchRunStatus,
} from '@product-scout/contracts';
import { newId } from '@product-scout/shared';

import type { DatabaseClient } from '../client.ts';
import {
  researchArtifacts,
  researchEvents,
  researchReports,
  researchRunNotes,
  researchRuns,
  taskJobs,
} from '../schema/index.ts';
import { RESEARCH_COLLECTION_KIND } from './research-report-repository.ts';
import { nowIso, parseJson, stringifyJson } from './json.ts';

export interface CreateResearchRunInput {
  sessionId?: string | undefined;
  objective: string;
  markets?: string[] | undefined;
  platforms?: string[] | undefined;
  constraints?: JsonObject | undefined;
  createdAt?: string | undefined;
}

export interface AppendResearchRunNoteInput {
  researchId: string;
  kind: ResearchNoteKind;
  content: string;
  evidenceIds?: string[] | undefined;
  createdAt?: string | undefined;
}

export interface SaveResearchArtifactInput {
  researchId: string;
  kind: ResearchArtifactKind;
  scope: JsonObject;
  output: unknown;
  evidenceIds?: readonly string[] | undefined;
  unknowns?: readonly string[] | undefined;
  inputHash: string;
  computedAt: string;
}

export type ResearchEventOutcome = 'ok' | 'refused' | 'error';

export interface RecordResearchEventInput {
  researchId: string;
  tool: string;
  inputHash: string;
  outcome: ResearchEventOutcome;
  durationMs?: number | undefined;
  evidenceIds?: readonly string[] | undefined;
  createdAt?: string | undefined;
}

export interface ResearchEvent {
  id: string;
  researchId: string;
  tool: string;
  inputHash: string;
  outcome: ResearchEventOutcome;
  durationMs: number;
  evidenceIds: string[];
  createdAt: string;
}

export interface SaveRunReportInput {
  id: string;
  researchId: string;
  format: 'markdown';
  filePath: string;
  generatedAt: string;
  evidenceIds: string[];
  opportunityIds?: string[] | undefined;
  productIds?: string[] | undefined;
  document?: unknown | undefined;
}

type ResearchRunRow = typeof researchRuns.$inferSelect;
type ResearchRunNoteRow = typeof researchRunNotes.$inferSelect;
type ResearchArtifactRow = typeof researchArtifacts.$inferSelect;
type ResearchEventRow = typeof researchEvents.$inferSelect;
type ResearchReportRow = typeof researchReports.$inferSelect;

/**
 * Persistence for the research run blackboard: the run itself, its append-only
 * notes, derived artifacts, tool events, linked collection tasks and generated
 * reports. Artifacts are immutable rows keyed by research id, kind and input
 * hash; a new hash is a new row and stale rows stay queryable.
 */
export class ResearchRunRepository {
  constructor(private readonly db: DatabaseClient) {}

  /** Inserts a run; a duplicate session id surfaces the unique-index error. */
  create(input: CreateResearchRunInput): ResearchRun {
    const row = this.db
      .insert(researchRuns)
      .values({
        id: newId(),
        sessionId: input.sessionId ?? null,
        objective: input.objective,
        marketsJson: JSON.stringify(input.markets ?? []),
        platformsJson: JSON.stringify(input.platforms ?? []),
        constraintsJson: stringifyJson(input.constraints ?? {}),
        status: 'open',
        createdAt: input.createdAt ?? nowIso(),
        updatedAt: null,
      })
      .returning()
      .get();

    return toRun(row);
  }

  findById(id: string): ResearchRun | undefined {
    const row = this.db.select().from(researchRuns).where(eq(researchRuns.id, id)).get();
    return row ? toRun(row) : undefined;
  }

  findBySessionId(sessionId: string): ResearchRun | undefined {
    const row = this.db
      .select()
      .from(researchRuns)
      .where(eq(researchRuns.sessionId, sessionId))
      .get();
    return row ? toRun(row) : undefined;
  }

  list(limit = 50): ResearchRun[] {
    return this.db
      .select()
      .from(researchRuns)
      .orderBy(desc(researchRuns.createdAt), desc(researchRuns.id))
      .limit(limit)
      .all()
      .map(toRun);
  }

  updateStatus(id: string, status: ResearchRunStatus): ResearchRun | undefined {
    const updated = this.db
      .update(researchRuns)
      .set({ status, updatedAt: nowIso() })
      .where(eq(researchRuns.id, id))
      .run();

    return updated.changes > 0 ? this.findById(id) : undefined;
  }

  updateObjective(id: string, objective: string): ResearchRun | undefined {
    const updated = this.db
      .update(researchRuns)
      .set({ objective, updatedAt: nowIso() })
      .where(eq(researchRuns.id, id))
      .run();

    return updated.changes > 0 ? this.findById(id) : undefined;
  }

  appendNote(input: AppendResearchRunNoteInput): ResearchRunNote {
    const row = this.db
      .insert(researchRunNotes)
      .values({
        id: newId(),
        researchId: input.researchId,
        kind: input.kind,
        content: input.content,
        evidenceIdsJson: JSON.stringify(input.evidenceIds ?? []),
        createdAt: input.createdAt ?? nowIso(),
      })
      .returning()
      .get();

    return toNote(row);
  }

  /** Notes come back in insertion order; they are never updated or deleted. */
  listNotes(researchId: string): ResearchRunNote[] {
    return this.db
      .select()
      .from(researchRunNotes)
      .where(eq(researchRunNotes.researchId, researchId))
      .orderBy(asc(researchRunNotes.createdAt), sql`rowid asc`)
      .all()
      .map(toNote);
  }

  /**
   * Inserts a fresh artifact row. The unique index on research id, kind and
   * input hash rejects a duplicate hash; callers that replay the same
   * computation catch that error and reuse the stored row.
   */
  saveArtifact(input: SaveResearchArtifactInput): ResearchArtifact {
    const row = this.db
      .insert(researchArtifacts)
      .values({
        id: newId(),
        researchId: input.researchId,
        kind: input.kind,
        scopeJson: stringifyJson(input.scope),
        outputJson: JSON.stringify(input.output ?? {}),
        evidenceIdsJson: JSON.stringify(input.evidenceIds ?? []),
        unknownsJson: JSON.stringify(input.unknowns ?? []),
        inputHash: input.inputHash,
        status: 'fresh',
        computedAt: input.computedAt,
      })
      .returning()
      .get();

    return toArtifact(row);
  }

  listArtifacts(researchId: string): ResearchArtifact[] {
    return this.db
      .select()
      .from(researchArtifacts)
      .where(eq(researchArtifacts.researchId, researchId))
      .orderBy(desc(researchArtifacts.computedAt), desc(researchArtifacts.id))
      .all()
      .map(toArtifact);
  }

  findArtifact(id: string): ResearchArtifact | undefined {
    const row = this.db.select().from(researchArtifacts).where(eq(researchArtifacts.id, id)).get();
    return row ? toArtifact(row) : undefined;
  }

  setArtifactStatus(id: string, status: ResearchArtifactStatus): ResearchArtifact | undefined {
    const updated = this.db
      .update(researchArtifacts)
      .set({ status })
      .where(eq(researchArtifacts.id, id))
      .run();

    return updated.changes > 0 ? this.findArtifact(id) : undefined;
  }

  appendEvent(input: RecordResearchEventInput): ResearchEvent {
    const row = this.db
      .insert(researchEvents)
      .values({
        id: newId(),
        researchId: input.researchId,
        tool: input.tool,
        inputHash: input.inputHash,
        outcome: input.outcome,
        durationMs: input.durationMs ?? 0,
        evidenceIdsJson: JSON.stringify(input.evidenceIds ?? []),
        createdAt: input.createdAt ?? nowIso(),
      })
      .returning()
      .get();

    return toEvent(row);
  }

  listEvents(researchId: string): ResearchEvent[] {
    return this.db
      .select()
      .from(researchEvents)
      .where(eq(researchEvents.researchId, researchId))
      .orderBy(asc(researchEvents.createdAt), sql`rowid asc`)
      .all()
      .map(toEvent);
  }

  /**
   * Links an existing collection task to its run through the research tasks run
   * id column. Returns `true` when the task row was updated and `false` when no
   * such task exists; it never creates task rows.
   */
  linkTask(runId: string, taskId: string): boolean {
    const linked = this.db
      .update(taskJobs)
      .set({
        payloadJson: sql`json_set(${taskJobs.payloadJson}, '$.runId', ${runId})`,
      })
      .where(and(eq(taskJobs.id, taskId), eq(taskJobs.kind, RESEARCH_COLLECTION_KIND)))
      .run();

    return linked.changes > 0;
  }

  listTaskIds(runId: string): string[] {
    return this.db
      .select({ id: taskJobs.id })
      .from(taskJobs)
      .where(
        and(
          eq(taskJobs.kind, RESEARCH_COLLECTION_KIND),
          sql`json_extract(${taskJobs.payloadJson}, '$.runId') = ${runId}`,
        ),
      )
      .orderBy(asc(taskJobs.createdAt), asc(taskJobs.id))
      .all()
      .map((row) => row.id);
  }

  /**
   * Stores a generated report. The legacy task id column receives the research
   * id because it stays NOT NULL; run reads filter on the new run id column.
   */
  saveReport(input: SaveRunReportInput): ResearchReport {
    const row = this.db
      .insert(researchReports)
      .values({
        id: input.id,
        runId: input.researchId,
        taskId: input.researchId,
        opportunityIdsJson: JSON.stringify(input.opportunityIds ?? []),
        productIdsJson: JSON.stringify(input.productIds ?? []),
        format: input.format,
        filePath: input.filePath,
        generatedAt: input.generatedAt,
        evidenceIdsJson: JSON.stringify(input.evidenceIds),
        documentJson: input.document === undefined ? null : JSON.stringify(input.document),
        createdAt: nowIso(),
      })
      .returning()
      .get();

    return toReport(row);
  }

  listReports(runId: string): ResearchReport[] {
    return this.db
      .select()
      .from(researchReports)
      .where(eq(researchReports.runId, runId))
      .orderBy(desc(researchReports.generatedAt), desc(researchReports.id))
      .all()
      .map(toReport);
  }
}

function toRun(row: ResearchRunRow): ResearchRun {
  return {
    id: row.id,
    sessionId: row.sessionId ?? undefined,
    objective: row.objective,
    markets: parseJson<string[]>(row.marketsJson, []),
    platforms: parseJson<string[]>(row.platformsJson, []),
    constraints: parseJson<JsonObject>(row.constraintsJson, {}),
    status: row.status as ResearchRunStatus,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt ?? undefined,
  };
}

function toNote(row: ResearchRunNoteRow): ResearchRunNote {
  return {
    id: row.id,
    researchId: row.researchId,
    kind: row.kind as ResearchNoteKind,
    content: row.content,
    evidenceIds: parseJson<string[]>(row.evidenceIdsJson, []),
    createdAt: row.createdAt,
  };
}

function toArtifact(row: ResearchArtifactRow): ResearchArtifact {
  return {
    id: row.id,
    researchId: row.researchId,
    kind: row.kind as ResearchArtifactKind,
    scope: parseJson<JsonObject>(row.scopeJson, {}),
    output: parseJson<unknown>(row.outputJson, {}),
    evidenceIds: parseJson<string[]>(row.evidenceIdsJson, []),
    unknowns: parseJson<string[]>(row.unknownsJson, []),
    inputHash: row.inputHash,
    status: row.status as ResearchArtifactStatus,
    computedAt: row.computedAt,
  };
}

function toEvent(row: ResearchEventRow): ResearchEvent {
  return {
    id: row.id,
    researchId: row.researchId,
    tool: row.tool,
    inputHash: row.inputHash,
    outcome: row.outcome as ResearchEventOutcome,
    durationMs: row.durationMs,
    evidenceIds: parseJson<string[]>(row.evidenceIdsJson, []),
    createdAt: row.createdAt,
  };
}

function toReport(row: ResearchReportRow): ResearchReport {
  return {
    id: row.id,
    taskId: row.taskId,
    opportunityIds: parseJson<string[]>(row.opportunityIdsJson, []),
    productIds: parseJson<string[]>(row.productIdsJson, []),
    format: row.format as ResearchReport['format'],
    filePath: row.filePath,
    generatedAt: row.generatedAt,
    evidenceIds: parseJson<string[]>(row.evidenceIdsJson, []),
  };
}
