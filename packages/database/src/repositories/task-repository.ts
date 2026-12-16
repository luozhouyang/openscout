import {
  type CreateStepInput,
  type CreateTaskInput,
  decideTaskRetry,
  type RecoverTaskOptions,
  type RecoverTaskResult,
  type TaskFailure,
  type TaskJob,
  type TaskJobStep,
  type TaskStatus,
  type TaskStore,
  transition,
  type UpdateStepInput,
  type UpdateTaskInput,
} from '@product-scout/task-engine';
import { and, asc, desc, eq, inArray, isNotNull, lte, or } from 'drizzle-orm';

import type { DatabaseClient } from '../client.ts';
import { taskJobEvents, taskJobSteps, taskJobs } from '../schema/index.ts';

/** Statuses that are not terminal; recovery and scheduling may still touch them. */
const NON_TERMINAL_STATUSES: TaskStatus[] = [
  'pending',
  'running',
  'waiting_for_browser',
  'paused',
  'retry_scheduled',
  'blocked',
];

/**
 * Task statuses whose pending steps can be claimed. `blocked` always waits for
 * a human action, and `retry_scheduled` is only claimable once its
 * `nextAttemptAt` is due (see `claimNextStep`).
 */
const CLAIMABLE_TASK_STATUSES: TaskStatus[] = [
  'pending',
  'running',
  'waiting_for_browser',
  'paused',
];

export interface TaskRepositoryOptions {
  /** Clock used for due-time checks and claim timestamps; defaults to the system clock. */
  now?: () => Date;
}

type TaskJobRow = typeof taskJobs.$inferSelect;
type TaskJobStepRow = typeof taskJobSteps.$inferSelect;

/**
 * Generic SQLite-backed task store over `task_jobs` / `task_job_steps`.
 * Domain adapters store their request payload as `TaskJob.input` JSON and map
 * it to their own contract types; this store stays domain agnostic.
 */
export class TaskRepository implements TaskStore<TaskJob, TaskJobStep, unknown> {
  private readonly now: () => Date;

  constructor(
    private readonly db: DatabaseClient,
    options: TaskRepositoryOptions = {},
  ) {
    this.now = options.now ?? (() => new Date());
  }

  createTask(input: CreateTaskInput<unknown>): TaskJob {
    const row = this.db.insert(taskJobs).values(taskValues(input)).returning().get();

    return toJob(row);
  }

  createTaskWithSteps(input: CreateTaskInput<unknown>, steps: CreateStepInput[]): TaskJob {
    return this.db.transaction((tx) => {
      const taskRow = tx.insert(taskJobs).values(taskValues(input)).returning().get();

      for (const step of steps) {
        tx.insert(taskJobSteps).values(stepValues(step)).run();
      }

      return toJob(taskRow);
    });
  }

  getTask(id: string): TaskJob | undefined {
    const row = this.db.select().from(taskJobs).where(eq(taskJobs.id, id)).get();
    return row ? toJob(row) : undefined;
  }

  /** Finds a job by id, optionally scoped to one job kind. */
  findJob(id: string, options: { kind?: string | undefined } = {}): TaskJob | undefined {
    const condition =
      options.kind === undefined
        ? eq(taskJobs.id, id)
        : and(eq(taskJobs.id, id), eq(taskJobs.kind, options.kind));
    const row = this.db.select().from(taskJobs).where(condition).get();
    return row === undefined ? undefined : toJob(row);
  }

  /** Generic job queries for adapters and diagnostics; newest first. */
  listJobs(
    options: {
      kind?: string | undefined;
      limit?: number | undefined;
      offset?: number | undefined;
    } = {},
  ): TaskJob[] {
    const conditions = [];
    if (options.kind !== undefined) {
      conditions.push(eq(taskJobs.kind, options.kind));
    }
    const query = this.db
      .select()
      .from(taskJobs)
      .where(conditions.length === 0 ? undefined : and(...conditions))
      .orderBy(desc(taskJobs.createdAt), asc(taskJobs.id));
    const rows =
      options.limit === undefined
        ? query.all()
        : query
            .limit(toNonNegativeInteger(options.limit, 100))
            .offset(toNonNegativeInteger(options.offset ?? 0, 0))
            .all();
    return rows.map(toJob);
  }

  /**
   * Deletes a job and its steps/events in one transaction. Domain-owned rows
   * such as research reports are the caller's responsibility.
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

  findStep(id: string): TaskJobStep | undefined {
    const row = this.findStepRow(id);
    return row === undefined ? undefined : toStep(row);
  }

  updateTask(id: string, patch: UpdateTaskInput<unknown>): void {
    if (patch.status !== undefined) {
      const current = this.findTaskRow(id);
      if (current !== undefined) {
        transition(current.status as TaskStatus, patch.status);
      }
    }

    const set: Record<string, unknown> = {};
    if (patch.kind !== undefined) set['kind'] = patch.kind;
    if (patch.name !== undefined) set['name'] = patch.name;
    if (patch.status !== undefined) set['status'] = patch.status;
    if (patch.input !== undefined) set['payloadJson'] = JSON.stringify(patch.input);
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

  createStep(input: CreateStepInput): TaskJobStep {
    const row = this.db.insert(taskJobSteps).values(stepValues(input)).returning().get();

    return toStep(row);
  }

  updateStep(id: string, patch: UpdateStepInput): void {
    if (patch.status !== undefined) {
      const current = this.findStepRow(id);
      if (current !== undefined) {
        transition(current.status as TaskStatus, patch.status);
      }
    }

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

  listSteps(taskId: string): TaskJobStep[] {
    return this.db
      .select()
      .from(taskJobSteps)
      .where(eq(taskJobSteps.jobId, taskId))
      .orderBy(asc(taskJobSteps.createdAt))
      .all()
      .map(toStep);
  }

  claimNextStep(taskId?: string): TaskJobStep | undefined {
    const now = this.now().toISOString();
    const claimedId = this.db.transaction((tx) => {
      const claimableTask = or(
        inArray(taskJobs.status, CLAIMABLE_TASK_STATUSES),
        and(
          eq(taskJobs.status, 'retry_scheduled'),
          isNotNull(taskJobs.nextAttemptAt),
          lte(taskJobs.nextAttemptAt, now),
        ),
      );
      const conditions = [eq(taskJobSteps.status, 'pending'), claimableTask!];
      if (taskId !== undefined) {
        conditions.push(eq(taskJobSteps.jobId, taskId));
      }

      const candidate = tx
        .select({ id: taskJobSteps.id })
        .from(taskJobSteps)
        .innerJoin(taskJobs, eq(taskJobSteps.jobId, taskJobs.id))
        .where(and(...conditions))
        .orderBy(asc(taskJobSteps.createdAt), asc(taskJobSteps.id))
        .get();

      if (candidate === undefined) {
        return undefined;
      }

      // Conditional update: the row must still be pending inside this
      // transaction, so a claim can never hand out the same step twice.
      const claimed = tx
        .update(taskJobSteps)
        .set({ status: 'running', startedAt: now })
        .where(and(eq(taskJobSteps.id, candidate.id), eq(taskJobSteps.status, 'pending')))
        .returning({ id: taskJobSteps.id })
        .get();

      return claimed?.id;
    });

    if (claimedId === undefined) {
      return undefined;
    }

    const row = this.findStepRow(claimedId);
    return row === undefined ? undefined : toStep(row);
  }

  listRunnableTasks(limit = 100, offset = 0): TaskJob[] {
    return this.db
      .select()
      .from(taskJobs)
      .where(inArray(taskJobs.status, NON_TERMINAL_STATUSES))
      .orderBy(asc(taskJobs.createdAt), asc(taskJobs.id))
      .limit(toNonNegativeInteger(limit, 100))
      .offset(toNonNegativeInteger(offset, 0))
      .all()
      .map(toJob);
  }

  recoverTask(taskId: string, options: RecoverTaskOptions = {}): RecoverTaskResult {
    return this.db.transaction((tx) => {
      const taskRow = tx.select().from(taskJobs).where(eq(taskJobs.id, taskId)).get();

      if (taskRow === undefined) {
        return { paused: false, requeuedStepIds: [] };
      }

      const existing = toJob(taskRow);

      // Requeue first, then update the task, inside the same transaction. A
      // crash rolls both writes back instead of leaving a paused task with
      // running steps.
      const requeued = tx
        .update(taskJobSteps)
        .set({ status: 'pending' })
        .where(and(eq(taskJobSteps.jobId, taskId), eq(taskJobSteps.status, 'running')))
        .returning({ id: taskJobSteps.id })
        .all();

      let paused = false;
      if (existing.status === 'running') {
        const now = normalizeNow(options.now);
        const recordedFailure = existing.lastFailure;
        let failure: TaskFailure | undefined =
          recordedFailure === undefined
            ? undefined
            : normalizeRecoveryFailure(recordedFailure, existing.attemptCount ?? 0);
        if (failure === undefined && options.scheduleRetry === true) {
          failure = {
            code: 'BROWSER_DISCONNECTED',
            kind: 'transient',
            message: 'Task was interrupted while running',
            stage: 'recovery',
            retryable: true,
            attempt: (existing.attemptCount ?? 0) + 1,
          };
        }

        const decision =
          failure === undefined
            ? undefined
            : decideTaskRetry(failure, {
                now,
                ...(options.random === undefined ? {} : { random: options.random }),
                ...(options.maxAttempts === undefined ? {} : { maxAttempts: options.maxAttempts }),
              });

        if (decision?.action === 'retry') {
          const nextAttemptAt = options.nextAttemptAt ?? decision.nextAttemptAt;
          transition(existing.status, 'retry_scheduled');
          tx.update(taskJobs)
            .set({ status: 'retry_scheduled', nextAttemptAt })
            .where(eq(taskJobs.id, taskId))
            .run();
        } else {
          transition(existing.status, 'paused');
          tx.update(taskJobs).set({ status: 'paused' }).where(eq(taskJobs.id, taskId)).run();
          paused = true;
        }
      }

      return {
        paused,
        requeuedStepIds: requeued.map((row) => row.id),
      };
    });
  }

  private findTaskRow(id: string): TaskJobRow | undefined {
    return this.db.select().from(taskJobs).where(eq(taskJobs.id, id)).get();
  }

  private findStepRow(id: string): TaskJobStepRow | undefined {
    return this.db.select().from(taskJobSteps).where(eq(taskJobSteps.id, id)).get();
  }
}

function taskValues(input: CreateTaskInput<unknown>) {
  return {
    id: input.id,
    kind: input.kind ?? 'generic',
    name: input.name,
    status: input.status ?? 'pending',
    payloadJson: JSON.stringify(input.input ?? null),
    progress: input.progress ?? 0,
    startedAt: input.startedAt ?? null,
    completedAt: input.completedAt ?? null,
    createdAt: input.createdAt ?? nowIso(),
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
  };
}

function stepValues(input: CreateStepInput) {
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

function toJob(row: TaskJobRow): TaskJob {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    status: row.status as TaskStatus,
    input: parseJson<unknown>(row.payloadJson, null),
    progress: row.progress,
    startedAt: row.startedAt ?? undefined,
    completedAt: row.completedAt ?? undefined,
    createdAt: row.createdAt,
    lastFailure: parseJson<TaskFailure | undefined>(row.lastFailureJson, undefined),
    lastStage: row.lastStage ?? undefined,
    lastProgressMessage: row.lastProgressMessage ?? undefined,
    lastActivityAt: row.lastActivityAt ?? undefined,
    nextAttemptAt: row.nextAttemptAt ?? undefined,
    attemptCount: row.attemptCount,
    leaseOwner: row.leaseOwner ?? undefined,
    leaseExpiresAt: row.leaseExpiresAt ?? undefined,
    heartbeatAt: row.heartbeatAt ?? undefined,
  };
}

function toStep(row: TaskJobStepRow): TaskJobStep {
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
    failure: parseJson<TaskFailure | undefined>(row.failureJson, undefined),
    retryCount: row.retryCount,
    createdAt: row.createdAt,
  };
}

function normalizeRecoveryFailure(failure: TaskFailure, attemptCount: number): TaskFailure {
  // Honor the failure's own attempt so maxAttempts/backoff are stable across
  // restarts, but never ignore a higher persisted attemptCount.
  const recordedAttempt = Number.isFinite(failure.attempt)
    ? Math.max(1, Math.floor(failure.attempt))
    : 1;
  const persistedAttempt = Number.isFinite(attemptCount)
    ? Math.max(0, Math.floor(attemptCount))
    : 0;
  const attempt = Math.max(1, recordedAttempt, persistedAttempt);
  // Retryability is derived from the failure kind by decideTaskRetry, keeping
  // recovery consistent with the shared retry policy even for legacy rows.
  return attempt === failure.attempt ? failure : { ...failure, attempt };
}

function normalizeNow(value: Date | string | undefined): Date {
  const date = value === undefined ? new Date() : value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new TypeError('recoverTask received an invalid timestamp');
  }
  return date;
}

function nowIso(): string {
  return new Date().toISOString();
}

function toNonNegativeInteger(value: number, fallback: number): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }

  return Math.max(0, Math.floor(value));
}

function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (value === null || value === undefined || value === '') {
    return fallback;
  }

  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}
