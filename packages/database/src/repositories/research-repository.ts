import { and, asc, desc, eq, sql } from 'drizzle-orm';

import type {
  CollectionFailure,
  ReportFormat,
  ResearchReport,
  ResearchTask,
  ResearchTaskInput,
  ResearchTaskStep,
  TaskStatus,
} from '@product-scout/contracts';

import type { DatabaseClient } from '../client.ts';
import {
  researchReports,
  taskJobEvents,
  taskJobSteps,
  taskJobs,
} from '../schema/index.ts';
import { nowIso, parseJson, stringifyJson } from './json.ts';

export const RESEARCH_COLLECTION_KIND = 'research.collection';

export interface CreateResearchTaskInput {
  id: string;
  name: string;
  status?: TaskStatus | undefined;
  input: ResearchTaskInput;
  platforms?: string[] | undefined;
  progress?: number | undefined;
  startedAt?: string | undefined;
  completedAt?: string | undefined;
  lastFailure?: CollectionFailure | null | undefined;
  lastStage?: string | null | undefined;
  lastProgressMessage?: string | null | undefined;
  lastActivityAt?: string | null | undefined;
  nextAttemptAt?: string | null | undefined;
  attemptCount?: number | undefined;
  leaseOwner?: string | null | undefined;
  leaseExpiresAt?: string | null | undefined;
  heartbeatAt?: string | null | undefined;
  createdAt?: string | undefined;
}

export interface UpdateResearchTaskInput {
  name?: string | undefined;
  status?: TaskStatus | undefined;
  input?: ResearchTaskInput | undefined;
  platforms?: string[] | undefined;
  progress?: number | undefined;
  startedAt?: string | undefined;
  completedAt?: string | undefined;
  lastFailure?: CollectionFailure | null | undefined;
  lastStage?: string | null | undefined;
  lastProgressMessage?: string | null | undefined;
  lastActivityAt?: string | null | undefined;
  nextAttemptAt?: string | null | undefined;
  attemptCount?: number | undefined;
  leaseOwner?: string | null | undefined;
  leaseExpiresAt?: string | null | undefined;
  heartbeatAt?: string | null | undefined;
}

export interface CreateResearchTaskStepInput {
  id: string;
  taskId: string;
  name: string;
  status?: TaskStatus | undefined;
  input?: unknown;
  output?: unknown;
  startedAt?: string | undefined;
  completedAt?: string | undefined;
  error?: string | undefined;
  errorCode?: string | null | undefined;
  failure?: CollectionFailure | null | undefined;
  retryCount?: number | undefined;
  createdAt?: string | undefined;
}

export interface UpdateResearchTaskStepInput {
  name?: string | undefined;
  status?: TaskStatus | undefined;
  input?: unknown;
  output?: unknown;
  startedAt?: string | undefined;
  completedAt?: string | undefined;
  error?: string | undefined;
  errorCode?: string | null | undefined;
  failure?: CollectionFailure | null | undefined;
  retryCount?: number | undefined;
}

export interface SaveResearchReportInput {
  id: string;
  taskId: string;
  opportunityIds: string[];
  /** Products covered by the report; defaults to none. */
  productIds?: string[] | undefined;
  format: ReportFormat;
  filePath: string;
  generatedAt: string;
  evidenceIds: string[];
  /** Raw report document snapshot, kept so re-exports stay lossless. */
  document?: unknown | undefined;
  createdAt?: string | undefined;
}

export interface ListReportRecordsOptions {
  taskId?: string | undefined;
  /** Only reports whose persisted product ids contain this product. */
  productId?: string | undefined;
  format?: ReportFormat | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

interface ResearchTaskPayload {
  input?: ResearchTaskInput | undefined;
  platforms?: string[] | undefined;
  runId?: string | null | undefined;
}

type TaskJobRow = typeof taskJobs.$inferSelect;
type TaskJobStepRow = typeof taskJobSteps.$inferSelect;
type ResearchReportRow = typeof researchReports.$inferSelect;

/**
 * Research-facing projection over the generic task job tables. Every task row
 * is a `task_jobs` row with kind `research.collection`; its domain-specific
 * input, platforms and optional run link live in `payload_json`.
 */
export class ResearchRepository {
  constructor(private readonly db: DatabaseClient) {}

  createTask(input: CreateResearchTaskInput): ResearchTask {
    const row = this.db.insert(taskJobs).values(taskValues(input)).returning().get();

    return toTask(row);
  }

  /**
   * Creates a task and all of its steps in one transaction. A failing step
   * insert (duplicate id, constraint violation) rolls the task back, so a task
   * never exists without its full step list.
   */
  createTaskWithSteps(
    input: CreateResearchTaskInput,
    steps: CreateResearchTaskStepInput[],
  ): ResearchTask {
    return this.db.transaction((tx) => {
      const taskRow = tx.insert(taskJobs).values(taskValues(input)).returning().get();

      for (const step of steps) {
        tx.insert(taskJobSteps).values(stepValues(step)).run();
      }

      return toTask(taskRow);
    });
  }

  updateTask(id: string, patch: UpdateResearchTaskInput): void {
    const set: Record<string, unknown> = {};
    if (patch.name !== undefined) set['name'] = patch.name;
    if (patch.status !== undefined) set['status'] = patch.status;
    if (patch.input !== undefined || patch.platforms !== undefined) {
      let payload = sql`${taskJobs.payloadJson}`;
      if (patch.input !== undefined) {
        payload = sql`json_set(${payload}, '$.input', json(${JSON.stringify(patch.input)}))`;
      }
      if (patch.platforms !== undefined) {
        payload = sql`json_set(${payload}, '$.platforms', json(${JSON.stringify(patch.platforms)}))`;
      }
      set['payloadJson'] = payload;
    }
    if (patch.progress !== undefined) set['progress'] = patch.progress;
    if (patch.startedAt !== undefined) set['startedAt'] = patch.startedAt;
    if (patch.completedAt !== undefined) set['completedAt'] = patch.completedAt;
    if (patch.lastFailure !== undefined) {
      set['lastFailureJson'] =
        patch.lastFailure === null ? null : JSON.stringify(patch.lastFailure);
    }
    if (patch.lastStage !== undefined) set['lastStage'] = patch.lastStage;
    if (patch.lastProgressMessage !== undefined)
      set['lastProgressMessage'] = patch.lastProgressMessage;
    if (patch.lastActivityAt !== undefined) set['lastActivityAt'] = patch.lastActivityAt;
    if (patch.nextAttemptAt !== undefined) set['nextAttemptAt'] = patch.nextAttemptAt;
    if (patch.attemptCount !== undefined) set['attemptCount'] = patch.attemptCount;
    if (patch.leaseOwner !== undefined) set['leaseOwner'] = patch.leaseOwner;
    if (patch.leaseExpiresAt !== undefined) set['leaseExpiresAt'] = patch.leaseExpiresAt;
    if (patch.heartbeatAt !== undefined) set['heartbeatAt'] = patch.heartbeatAt;

    if (Object.keys(set).length === 0) {
      return;
    }

    this.db
      .update(taskJobs)
      .set(set)
      .where(and(eq(taskJobs.id, id), eq(taskJobs.kind, RESEARCH_COLLECTION_KIND)))
      .run();
  }

  findTask(id: string): ResearchTask | undefined {
    const row = this.db
      .select()
      .from(taskJobs)
      .where(and(eq(taskJobs.id, id), eq(taskJobs.kind, RESEARCH_COLLECTION_KIND)))
      .get();
    return row ? toTask(row) : undefined;
  }

  /**
   * Deletes a task and cascades its steps, events and generated report records
   * in one transaction. Returns `false` (and writes nothing) when the task is
   * absent. Report files on disk are owned by the caller; only database rows go
   * here.
   */
  deleteTask(id: string): boolean {
    return this.db.transaction((tx) => {
      const existing = tx
        .select({ id: taskJobs.id })
        .from(taskJobs)
        .where(and(eq(taskJobs.id, id), eq(taskJobs.kind, RESEARCH_COLLECTION_KIND)))
        .get();
      if (existing === undefined) {
        return false;
      }

      tx.delete(researchReports).where(eq(researchReports.taskId, id)).run();
      tx.delete(taskJobEvents).where(eq(taskJobEvents.jobId, id)).run();
      tx.delete(taskJobSteps).where(eq(taskJobSteps.jobId, id)).run();
      return tx.delete(taskJobs).where(eq(taskJobs.id, id)).run().changes > 0;
    });
  }

  listTasks(limit = 50): ResearchTask[] {
    return this.db
      .select()
      .from(taskJobs)
      .where(eq(taskJobs.kind, RESEARCH_COLLECTION_KIND))
      .orderBy(desc(taskJobs.createdAt))
      .limit(limit)
      .all()
      .map(toTask);
  }

  /** Search-mode tasks only; quick/session/review tasks are not backfill sources. */
  listSearchTasks(): ResearchTask[] {
    return this.db
      .select()
      .from(taskJobs)
      .where(
        and(
          eq(taskJobs.kind, RESEARCH_COLLECTION_KIND),
          sql`json_extract(${taskJobs.payloadJson}, '$.input.mode') = 'search'`,
        ),
      )
      .orderBy(desc(taskJobs.createdAt), asc(taskJobs.id))
      .all()
      .map(toTask);
  }

  createStep(input: CreateResearchTaskStepInput): ResearchTaskStep {
    const row = this.db.insert(taskJobSteps).values(stepValues(input)).returning().get();

    return toStep(row);
  }

  updateStep(id: string, patch: UpdateResearchTaskStepInput): void {
    const set: Record<string, unknown> = {};
    if (patch.name !== undefined) set['name'] = patch.name;
    if (patch.status !== undefined) set['status'] = patch.status;
    if (patch.input !== undefined) set['inputJson'] = JSON.stringify(patch.input);
    if (patch.output !== undefined) set['outputJson'] = JSON.stringify(patch.output);
    if (patch.startedAt !== undefined) set['startedAt'] = patch.startedAt;
    if (patch.completedAt !== undefined) set['completedAt'] = patch.completedAt;
    if (patch.error !== undefined) set['error'] = patch.error;
    if (patch.errorCode !== undefined) set['errorCode'] = patch.errorCode;
    if (patch.failure !== undefined) {
      set['failureJson'] = patch.failure === null ? null : JSON.stringify(patch.failure);
    }
    if (patch.retryCount !== undefined) set['retryCount'] = patch.retryCount;

    if (Object.keys(set).length === 0) {
      return;
    }

    this.db.update(taskJobSteps).set(set).where(eq(taskJobSteps.id, id)).run();
  }

  findStep(id: string): ResearchTaskStep | undefined {
    const row = this.db.select().from(taskJobSteps).where(eq(taskJobSteps.id, id)).get();
    return row ? toStep(row) : undefined;
  }

  listSteps(taskId: string): ResearchTaskStep[] {
    return this.db
      .select()
      .from(taskJobSteps)
      .where(eq(taskJobSteps.jobId, taskId))
      .orderBy(asc(taskJobSteps.createdAt))
      .all()
      .map(toStep);
  }

  saveReport(input: SaveResearchReportInput): ResearchReport {
    const row = this.db
      .insert(researchReports)
      .values({
        id: input.id,
        taskId: input.taskId,
        opportunityIdsJson: JSON.stringify(input.opportunityIds),
        productIdsJson: JSON.stringify(input.productIds ?? []),
        format: input.format,
        filePath: input.filePath,
        generatedAt: input.generatedAt,
        evidenceIdsJson: JSON.stringify(input.evidenceIds),
        documentJson: input.document === undefined ? null : JSON.stringify(input.document),
        createdAt: input.createdAt ?? nowIso(),
      })
      .returning()
      .get();

    return toReport(row);
  }

  findReport(id: string): ResearchReport | undefined {
    const row = this.db.select().from(researchReports).where(eq(researchReports.id, id)).get();
    return row ? toReport(row) : undefined;
  }

  findReportDocument(id: string): Record<string, unknown> | undefined {
    const row = this.db.select().from(researchReports).where(eq(researchReports.id, id)).get();
    if (row === undefined || row.documentJson === null) return undefined;
    const parsed = parseJson<unknown>(row.documentJson, undefined);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  }

  /** Deletes one report record; returns `false` when it did not exist. */
  deleteReport(id: string): boolean {
    return this.db.delete(researchReports).where(eq(researchReports.id, id)).run().changes > 0;
  }

  listReports(taskId: string): ResearchReport[] {
    return this.db
      .select()
      .from(researchReports)
      .where(eq(researchReports.taskId, taskId))
      .orderBy(desc(researchReports.generatedAt))
      .all()
      .map(toReport);
  }

  /**
   * Lists report records across tasks, newest first.
   *
   * Ordering is `generatedAt DESC` with the id as a stable tie-breaker so
   * offset-based pagination cannot shuffle rows generated at the same instant.
   * All arguments are optional: omitting `limit` returns every matching row.
   */
  listReportRecords(options: ListReportRecordsOptions = {}): ResearchReport[] {
    const conditions = [];
    if (options.taskId !== undefined) {
      conditions.push(eq(researchReports.taskId, options.taskId));
    }
    if (options.productId !== undefined) {
      conditions.push(
        sql`EXISTS (SELECT 1 FROM json_each(${researchReports.productIdsJson}) WHERE json_each.value = ${options.productId})`,
      );
    }
    if (options.format !== undefined) {
      conditions.push(eq(researchReports.format, options.format));
    }

    const ordered = this.db
      .select()
      .from(researchReports)
      .where(and(...conditions))
      .orderBy(desc(researchReports.generatedAt), desc(researchReports.id));

    const rows =
      options.limit === undefined
        ? ordered.all()
        : ordered
            .limit(options.limit)
            .offset(options.offset ?? 0)
            .all();

    return rows.map(toReport);
  }
}

function taskValues(input: CreateResearchTaskInput) {
  const platforms = input.platforms ?? input.input.platforms;

  return {
    id: input.id,
    kind: RESEARCH_COLLECTION_KIND,
    name: input.name,
    status: input.status ?? 'pending',
    payloadJson: stringifyJson({ input: input.input, platforms }),
    progress: input.progress ?? 0,
    startedAt: input.startedAt ?? null,
    completedAt: input.completedAt ?? null,
    lastFailureJson:
      input.lastFailure === undefined || input.lastFailure === null
        ? null
        : JSON.stringify(input.lastFailure),
    lastStage: input.lastStage ?? null,
    lastProgressMessage: input.lastProgressMessage ?? null,
    lastActivityAt: input.lastActivityAt ?? null,
    nextAttemptAt: input.nextAttemptAt ?? null,
    attemptCount: input.attemptCount ?? 0,
    leaseOwner: input.leaseOwner ?? null,
    leaseExpiresAt: input.leaseExpiresAt ?? null,
    heartbeatAt: input.heartbeatAt ?? null,
    createdAt: input.createdAt ?? nowIso(),
  };
}

function stepValues(input: CreateResearchTaskStepInput) {
  return {
    id: input.id,
    jobId: input.taskId,
    name: input.name,
    status: input.status ?? 'pending',
    inputJson: input.input === undefined ? null : JSON.stringify(input.input),
    outputJson: input.output === undefined ? null : JSON.stringify(input.output),
    startedAt: input.startedAt ?? null,
    completedAt: input.completedAt ?? null,
    error: input.error ?? null,
    errorCode: input.errorCode ?? null,
    failureJson:
      input.failure === undefined || input.failure === null ? null : JSON.stringify(input.failure),
    retryCount: input.retryCount ?? 0,
    createdAt: input.createdAt ?? nowIso(),
  };
}

function toTask(row: TaskJobRow): ResearchTask {
  const payload = parseJson<ResearchTaskPayload>(row.payloadJson, {});
  const input =
    payload.input !== undefined && payload.input !== null
      ? payload.input
      : { goal: '', platforms: [] };
  const platforms = Array.isArray(payload.platforms)
    ? payload.platforms
    : Array.isArray(input.platforms)
      ? input.platforms
      : [];

  return {
    id: row.id,
    name: row.name,
    status: row.status as TaskStatus,
    input,
    platforms,
    progress: row.progress,
    startedAt: row.startedAt ?? undefined,
    completedAt: row.completedAt ?? undefined,
    lastFailure: parseJson<CollectionFailure | undefined>(row.lastFailureJson, undefined),
    lastStage: row.lastStage ?? undefined,
    lastProgressMessage: row.lastProgressMessage ?? undefined,
    lastActivityAt: row.lastActivityAt ?? undefined,
    nextAttemptAt: row.nextAttemptAt ?? undefined,
    attemptCount: row.attemptCount,
    createdAt: row.createdAt,
  };
}

function toStep(row: TaskJobStepRow): ResearchTaskStep {
  return {
    id: row.id,
    taskId: row.jobId,
    name: row.name,
    status: row.status as TaskStatus,
    input: parseJson<unknown>(row.inputJson, undefined),
    output: parseJson<unknown>(row.outputJson, undefined),
    startedAt: row.startedAt ?? undefined,
    completedAt: row.completedAt ?? undefined,
    error: row.error ?? undefined,
    errorCode: row.errorCode ?? undefined,
    failure: parseJson<CollectionFailure | undefined>(row.failureJson, undefined),
    retryCount: row.retryCount,
  };
}

function toReport(row: ResearchReportRow): ResearchReport {
  return {
    id: row.id,
    taskId: row.taskId,
    opportunityIds: parseJson<string[]>(row.opportunityIdsJson, []),
    productIds: parseJson<string[]>(row.productIdsJson, []),
    format: row.format as ReportFormat,
    filePath: row.filePath,
    generatedAt: row.generatedAt,
    evidenceIds: parseJson<string[]>(row.evidenceIdsJson, []),
  };
}
