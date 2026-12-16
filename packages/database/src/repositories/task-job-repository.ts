import type { TaskStatus } from '@product-scout/contracts';
import { and, asc, desc, eq } from 'drizzle-orm';

import type { DatabaseClient } from '../client.ts';
import { taskJobEvents, taskJobs, taskJobSteps } from '../schema/index.ts';
import { nowIso, parseJson, stringifyJson } from './json.ts';

export interface CreateTaskJobInput {
  id: string;
  kind: string;
  name: string;
  payload?: unknown;
  status?: TaskStatus | undefined;
  progress?: number | undefined;
  startedAt?: string | undefined;
  completedAt?: string | undefined;
  lastFailure?: unknown;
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

export interface UpdateTaskJobInput {
  kind?: string | undefined;
  name?: string | undefined;
  status?: TaskStatus | undefined;
  payload?: unknown;
  progress?: number | undefined;
  startedAt?: string | undefined;
  completedAt?: string | undefined;
  lastFailure?: unknown;
  lastStage?: string | null | undefined;
  lastProgressMessage?: string | null | undefined;
  lastActivityAt?: string | null | undefined;
  nextAttemptAt?: string | null | undefined;
  attemptCount?: number | undefined;
  leaseOwner?: string | null | undefined;
  leaseExpiresAt?: string | null | undefined;
  heartbeatAt?: string | null | undefined;
}

export interface ListTaskJobsOptions {
  kind?: string | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

export interface TaskJobRecord {
  id: string;
  kind: string;
  name: string;
  status: TaskStatus;
  /** Decoded `payload_json`; the schema is owned by the job kind. */
  payload: unknown;
  progress: number;
  startedAt?: string | undefined;
  completedAt?: string | undefined;
  createdAt: string;
  lastFailure?: unknown;
  lastStage?: string | undefined;
  lastProgressMessage?: string | undefined;
  lastActivityAt?: string | undefined;
  nextAttemptAt?: string | undefined;
  attemptCount: number;
  leaseOwner?: string | undefined;
  leaseExpiresAt?: string | undefined;
  heartbeatAt?: string | undefined;
}

type TaskJobRow = typeof taskJobs.$inferSelect;

function toTaskJob(row: TaskJobRow): TaskJobRecord {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    status: row.status as TaskStatus,
    payload: parseJson<unknown>(row.payloadJson, {}),
    progress: row.progress,
    ...(row.startedAt === null ? {} : { startedAt: row.startedAt }),
    ...(row.completedAt === null ? {} : { completedAt: row.completedAt }),
    createdAt: row.createdAt,
    ...(row.lastFailureJson === null
      ? {}
      : { lastFailure: parseJson<unknown>(row.lastFailureJson, null) }),
    ...(row.lastStage === null ? {} : { lastStage: row.lastStage }),
    ...(row.lastProgressMessage === null ? {} : { lastProgressMessage: row.lastProgressMessage }),
    ...(row.lastActivityAt === null ? {} : { lastActivityAt: row.lastActivityAt }),
    ...(row.nextAttemptAt === null ? {} : { nextAttemptAt: row.nextAttemptAt }),
    attemptCount: row.attemptCount,
    ...(row.leaseOwner === null ? {} : { leaseOwner: row.leaseOwner }),
    ...(row.leaseExpiresAt === null ? {} : { leaseExpiresAt: row.leaseExpiresAt }),
    ...(row.heartbeatAt === null ? {} : { heartbeatAt: row.heartbeatAt }),
  };
}

function taskJobValues(input: CreateTaskJobInput) {
  return {
    id: input.id,
    kind: input.kind,
    name: input.name,
    status: input.status ?? 'pending',
    payloadJson: stringifyJson(input.payload ?? {}),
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

/**
 * Generic persistence for `task_jobs` rows.
 *
 * The repository is intentionally domain-agnostic: `kind` identifies the job
 * family and `payload` is arbitrary JSON owned by that kind. Steps and events
 * live in their own repositories (`TaskJobStepRepository` and
 * `TaskJobEventRepository`).
 */
export class TaskJobRepository {
  constructor(private readonly db: DatabaseClient) {}

  createJob(input: CreateTaskJobInput): TaskJobRecord {
    const row = this.db.insert(taskJobs).values(taskJobValues(input)).returning().get();
    return toTaskJob(row);
  }

  updateJob(id: string, patch: UpdateTaskJobInput): void {
    const set: Record<string, unknown> = {};
    if (patch.kind !== undefined) set['kind'] = patch.kind;
    if (patch.name !== undefined) set['name'] = patch.name;
    if (patch.status !== undefined) set['status'] = patch.status;
    if (patch.payload !== undefined) set['payloadJson'] = stringifyJson(patch.payload);
    if (patch.progress !== undefined) set['progress'] = patch.progress;
    if (patch.startedAt !== undefined) set['startedAt'] = patch.startedAt;
    if (patch.completedAt !== undefined) set['completedAt'] = patch.completedAt;
    if (patch.lastFailure !== undefined) {
      set['lastFailureJson'] =
        patch.lastFailure === null ? null : JSON.stringify(patch.lastFailure);
    }
    if (patch.lastStage !== undefined) set['lastStage'] = patch.lastStage;
    if (patch.lastProgressMessage !== undefined) {
      set['lastProgressMessage'] = patch.lastProgressMessage;
    }
    if (patch.lastActivityAt !== undefined) set['lastActivityAt'] = patch.lastActivityAt;
    if (patch.nextAttemptAt !== undefined) set['nextAttemptAt'] = patch.nextAttemptAt;
    if (patch.attemptCount !== undefined) set['attemptCount'] = patch.attemptCount;
    if (patch.leaseOwner !== undefined) set['leaseOwner'] = patch.leaseOwner;
    if (patch.leaseExpiresAt !== undefined) set['leaseExpiresAt'] = patch.leaseExpiresAt;
    if (patch.heartbeatAt !== undefined) set['heartbeatAt'] = patch.heartbeatAt;

    if (Object.keys(set).length === 0) {
      return;
    }

    this.db.update(taskJobs).set(set).where(eq(taskJobs.id, id)).run();
  }

  findJob(id: string, options: { kind?: string | undefined } = {}): TaskJobRecord | undefined {
    const condition =
      options.kind === undefined
        ? eq(taskJobs.id, id)
        : and(eq(taskJobs.id, id), eq(taskJobs.kind, options.kind));
    const row = this.db.select().from(taskJobs).where(condition).get();
    return row === undefined ? undefined : toTaskJob(row);
  }

  /**
   * Deletes a job and its steps/events in one transaction. Domain-owned rows
   * (for example research reports) are the caller's responsibility.
   */
  deleteJob(id: string): boolean {
    return this.db.transaction((tx) => {
      const existing = tx
        .select({ id: taskJobs.id })
        .from(taskJobs)
        .where(eq(taskJobs.id, id))
        .get();
      if (existing === undefined) {
        return false;
      }

      tx.delete(taskJobEvents).where(eq(taskJobEvents.jobId, id)).run();
      tx.delete(taskJobSteps).where(eq(taskJobSteps.jobId, id)).run();
      return tx.delete(taskJobs).where(eq(taskJobs.id, id)).run().changes > 0;
    });
  }

  listJobs(options: ListTaskJobsOptions = {}): TaskJobRecord[] {
    const conditions = [];
    if (options.kind !== undefined) {
      conditions.push(eq(taskJobs.kind, options.kind));
    }
    const query = this.db
      .select()
      .from(taskJobs)
      .where(conditions.length === 0 ? undefined : and(...conditions))
      .orderBy(desc(taskJobs.createdAt), asc(taskJobs.id));
    const limit = options.limit;
    const rows =
      limit === undefined
        ? query.all()
        : query
            .limit(limit)
            .offset(options.offset ?? 0)
            .all();
    return rows.map(toTaskJob);
  }
}
