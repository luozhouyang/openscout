import type {
  ResearchTask,
  ResearchTaskInput,
  ResearchTaskStep,
  TaskStatus,
} from '@product-scout/contracts';
import {
  type CreateResearchTaskInput,
  type CreateResearchTaskStepInput,
  type DatabaseClient,
  ResearchRepository,
  type UpdateResearchTaskInput,
  type UpdateResearchTaskStepInput,
  researchTaskSteps,
  researchTasks,
} from '@product-scout/database';
import {
  decideTaskRetry,
  transition,
  type CreateStepInput,
  type CreateTaskInput,
  type RecoverTaskOptions,
  type RecoverTaskResult,
  type TaskFailure,
  type TaskStore,
  type UpdateStepInput,
  type UpdateTaskInput,
} from '@product-scout/task-engine';
import { and, asc, eq, inArray, isNotNull, lte, or } from 'drizzle-orm';

/** Domain-specialized task store for research/collection tasks. */
export type ResearchTaskStore = TaskStore<ResearchTask, ResearchTaskStep, ResearchTaskInput>;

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

export interface SqliteResearchTaskStoreOptions {
  /** Clock used for due-time checks; defaults to the system clock. */
  now?: () => Date;
}

/**
 * SQLite-backed research task store. The research repository already owns the
 * JSON.stringify/parse boundary, so callers only see contracts types.
 */
export class SqliteResearchTaskStore implements ResearchTaskStore {
  private readonly repository: ResearchRepository;
  private readonly now: () => Date;

  constructor(
    private readonly db: DatabaseClient,
    options: SqliteResearchTaskStoreOptions = {},
  ) {
    this.repository = new ResearchRepository(db);
    this.now = options.now ?? (() => new Date());
  }

  createTask(input: CreateTaskInput<ResearchTaskInput>): ResearchTask {
    return this.repository.createTask({
      id: input.id,
      name: input.name,
      input: input.input,
      status: input.status,
      platforms: readPlatforms(input),
      progress: input.progress,
      startedAt: input.startedAt,
      completedAt: input.completedAt,
      createdAt: input.createdAt,
      ...taskRuntimeFields(input),
    } as CreateResearchTaskInput);
  }

  createTaskWithSteps(
    input: CreateTaskInput<ResearchTaskInput>,
    steps: CreateStepInput[],
  ): ResearchTask {
    return this.repository.createTaskWithSteps(
      {
        id: input.id,
        name: input.name,
        input: input.input,
        status: input.status,
        platforms: readPlatforms(input),
        progress: input.progress,
        startedAt: input.startedAt,
        completedAt: input.completedAt,
        createdAt: input.createdAt,
        ...taskRuntimeFields(input),
      } as CreateResearchTaskInput,
      steps.map((step) => ({
        id: step.id,
        taskId: step.taskId,
        name: step.name,
        status: step.status,
        input: step.input,
        output: step.output,
        startedAt: step.startedAt,
        completedAt: step.completedAt,
        error: step.error,
        retryCount: step.retryCount,
        createdAt: step.createdAt,
        ...stepRuntimeFields(step),
      })) as CreateResearchTaskStepInput[],
    );
  }

  getTask(id: string): ResearchTask | undefined {
    return this.repository.findTask(id);
  }

  updateTask(id: string, patch: UpdateTaskInput<ResearchTaskInput>): void {
    if (patch.status !== undefined) {
      const current = this.repository.findTask(id);
      if (current !== undefined) {
        transition(current.status, patch.status);
      }
    }

    this.repository.updateTask(id, {
      name: patch.name,
      status: patch.status,
      input: patch.input,
      platforms: readPlatforms(patch),
      progress: patch.progress,
      startedAt: patch.startedAt,
      completedAt: patch.completedAt,
      ...taskRuntimeFields(patch),
    } as UpdateResearchTaskInput);
  }

  createStep(input: CreateStepInput): ResearchTaskStep {
    return this.repository.createStep({
      id: input.id,
      taskId: input.taskId,
      name: input.name,
      status: input.status,
      input: input.input,
      output: input.output,
      startedAt: input.startedAt,
      completedAt: input.completedAt,
      error: input.error,
      retryCount: input.retryCount,
      createdAt: input.createdAt,
      ...stepRuntimeFields(input),
    } as CreateResearchTaskStepInput);
  }

  updateStep(id: string, patch: UpdateStepInput): void {
    if (patch.status !== undefined) {
      const current = this.repository.findStep(id);
      if (current !== undefined) {
        transition(current.status, patch.status);
      }
    }

    this.repository.updateStep(id, {
      status: patch.status,
      name: patch.name,
      input: patch.input,
      output: patch.output,
      startedAt: patch.startedAt,
      completedAt: patch.completedAt,
      error: patch.error,
      retryCount: patch.retryCount,
      ...stepRuntimeFields(patch),
    } as UpdateResearchTaskStepInput);
  }

  listSteps(taskId: string): ResearchTaskStep[] {
    return this.repository.listSteps(taskId);
  }

  claimNextStep(taskId?: string): ResearchTaskStep | undefined {
    const now = this.now().toISOString();
    const claimedId = this.db.transaction((tx) => {
      const claimableTask = or(
        inArray(researchTasks.status, CLAIMABLE_TASK_STATUSES),
        and(
          eq(researchTasks.status, 'retry_scheduled'),
          isNotNull(researchTasks.nextAttemptAt),
          lte(researchTasks.nextAttemptAt, now),
        ),
      );
      const conditions = [eq(researchTaskSteps.status, 'pending'), claimableTask!];
      if (taskId !== undefined) {
        conditions.push(eq(researchTaskSteps.taskId, taskId));
      }

      const candidate = tx
        .select({ id: researchTaskSteps.id })
        .from(researchTaskSteps)
        .innerJoin(researchTasks, eq(researchTaskSteps.taskId, researchTasks.id))
        .where(and(...conditions))
        .orderBy(asc(researchTaskSteps.createdAt), asc(researchTaskSteps.id))
        .get();

      if (candidate === undefined) {
        return undefined;
      }

      // Conditional update: the row must still be pending inside this
      // transaction, so a claim can never hand out the same step twice.
      const claimed = tx
        .update(researchTaskSteps)
        .set({ status: 'running', startedAt: nowIso() })
        .where(and(eq(researchTaskSteps.id, candidate.id), eq(researchTaskSteps.status, 'pending')))
        .returning({ id: researchTaskSteps.id })
        .get();

      return claimed?.id;
    });

    return claimedId === undefined ? undefined : this.repository.findStep(claimedId);
  }

  listRunnableTasks(limit = 100, offset = 0): ResearchTask[] {
    const rows = this.db
      .select({ id: researchTasks.id })
      .from(researchTasks)
      .where(inArray(researchTasks.status, NON_TERMINAL_STATUSES))
      .orderBy(asc(researchTasks.createdAt), asc(researchTasks.id))
      .limit(toNonNegativeInteger(limit, 100))
      .offset(toNonNegativeInteger(offset, 0))
      .all();

    return rows
      .map((row) => this.repository.findTask(row.id))
      .filter((task): task is ResearchTask => task !== undefined);
  }

  recoverTask(taskId: string, options: RecoverTaskOptions = {}): RecoverTaskResult {
    const existing = this.repository.findTask(taskId);

    return this.db.transaction((tx) => {
      const task = tx
        .select({ status: researchTasks.status })
        .from(researchTasks)
        .where(eq(researchTasks.id, taskId))
        .get();

      if (task === undefined) {
        return { paused: false, requeuedStepIds: [] };
      }

      // Requeue first, then update the task, inside the same transaction. A
      // crash rolls both writes back instead of leaving a paused task with
      // running steps.
      const requeued = tx
        .update(researchTaskSteps)
        .set({ status: 'pending' })
        .where(and(eq(researchTaskSteps.taskId, taskId), eq(researchTaskSteps.status, 'running')))
        .returning({ id: researchTaskSteps.id })
        .all();

      let paused = false;
      if (task.status === 'running') {
        const now = normalizeNow(options.now);
        const recordedFailure = existing?.lastFailure;
        let failure: TaskFailure | undefined =
          recordedFailure === undefined
            ? undefined
            : normalizeRecoveryFailure(recordedFailure, existing?.attemptCount ?? 0);
        if (failure === undefined && options.scheduleRetry === true) {
          failure = {
            code: 'BROWSER_DISCONNECTED',
            kind: 'transient',
            message: 'Collection task was interrupted while running',
            stage: 'recovery',
            retryable: true,
            attempt: (existing?.attemptCount ?? 0) + 1,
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
          transition(task.status, 'retry_scheduled');
          tx.update(researchTasks)
            .set({ status: 'retry_scheduled', nextAttemptAt })
            .where(eq(researchTasks.id, taskId))
            .run();
        } else {
          transition(task.status, 'paused');
          tx.update(researchTasks)
            .set({ status: 'paused' })
            .where(eq(researchTasks.id, taskId))
            .run();
          paused = true;
        }
      }

      return {
        paused,
        requeuedStepIds: requeued.map((row) => row.id),
      };
    });
  }
}

function readPlatforms(
  input: CreateTaskInput<ResearchTaskInput> | UpdateTaskInput<ResearchTaskInput>,
): string[] | undefined {
  const platforms = input['platforms'];
  return Array.isArray(platforms)
    ? platforms.filter((value): value is string => typeof value === 'string')
    : undefined;
}

function taskRuntimeFields(
  input: UpdateTaskInput<ResearchTaskInput> | CreateTaskInput<ResearchTaskInput>,
) {
  return {
    lastFailure: input.lastFailure,
    lastStage: input.lastStage,
    lastProgressMessage: input.lastProgressMessage,
    lastActivityAt: input.lastActivityAt,
    nextAttemptAt: input.nextAttemptAt,
    attemptCount: input.attemptCount,
    leaseOwner: input.leaseOwner,
    leaseExpiresAt: input.leaseExpiresAt,
    heartbeatAt: input.heartbeatAt,
  };
}

function stepRuntimeFields(input: UpdateStepInput | CreateStepInput) {
  return {
    errorCode: input.errorCode,
    failure: input.failure,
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
