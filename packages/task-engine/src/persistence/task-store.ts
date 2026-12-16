import type { TaskEntity, TaskFailure, TaskStatus, TaskStepEntity } from '../types.ts';

/** Runtime summary and lease fields persisted on a task row. */
export interface TaskRuntimeFields {
  /** `null` clears a previously recorded failure. */
  lastFailure?: TaskFailure | null | undefined;
  lastStage?: string | null | undefined;
  lastProgressMessage?: string | null | undefined;
  lastActivityAt?: string | null | undefined;
  nextAttemptAt?: string | null | undefined;
  attemptCount?: number | undefined;
  leaseOwner?: string | null | undefined;
  leaseExpiresAt?: string | null | undefined;
  heartbeatAt?: string | null | undefined;
}

export interface CreateTaskInput<TPayload = unknown> extends TaskRuntimeFields {
  id: string;
  kind?: string | undefined;
  name: string;
  input: TPayload;
  status?: TaskStatus | undefined;
  progress?: number | undefined;
  startedAt?: string | undefined;
  completedAt?: string | undefined;
  createdAt?: string | undefined;
  /** Domain adapters may persist additional fields alongside the generic columns. */
  [key: string]: unknown;
}

export interface UpdateTaskInput<TPayload = unknown> extends TaskRuntimeFields {
  kind?: string | undefined;
  name?: string | undefined;
  status?: TaskStatus | undefined;
  input?: TPayload | undefined;
  progress?: number | undefined;
  startedAt?: string | undefined;
  completedAt?: string | undefined;
  /** Domain adapters may persist additional fields alongside the generic columns. */
  [key: string]: unknown;
}

export interface CreateStepInput {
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
  failure?: TaskFailure | null | undefined;
  retryCount?: number | undefined;
  createdAt?: string | undefined;
}

export interface UpdateStepInput {
  name?: string | undefined;
  status?: TaskStatus | undefined;
  input?: unknown;
  output?: unknown;
  startedAt?: string | undefined;
  completedAt?: string | undefined;
  error?: string | undefined;
  errorCode?: string | null | undefined;
  failure?: TaskFailure | null | undefined;
  retryCount?: number | undefined;
}

export interface RecoverTaskOptions {
  /**
   * Move an interrupted `running` task to `retry_scheduled` instead of
   * pausing it when no retryable failure is recorded. Defaults to false for
   * conservative, manual recovery. A recorded failure still goes through the
   * retry policy (so blocked/exhausted failures pause instead).
   */
  scheduleRetry?: boolean | undefined;
  /** Explicit next attempt time; overrides the policy-computed timestamp. */
  nextAttemptAt?: string | undefined;
  /** Clock used when computing the default next attempt time. */
  now?: Date | string | undefined;
  random?: (() => number) | undefined;
  /** Maximum attempts for transient/ingestion retry decisions. */
  maxAttempts?: number | undefined;
}

export interface RecoverTaskResult {
  /** Whether the task itself moved from `running` to `paused`. */
  paused: boolean;
  /** Steps moved from `running` back to `pending`. */
  requeuedStepIds: string[];
}

/**
 * Generic persistence boundary for the task engine. Implementations are
 * synchronous because the desktop build uses a single local SQLite writer.
 *
 * Status writes go through the state machine at this boundary, so callers
 * cannot persist an invalid transition by calling `updateTask`/`updateStep`
 * directly. Recovery is the one administrative exception and uses
 * `recoverTask`, whose pause + step requeue happens atomically.
 */
export interface TaskStore<
  TTask extends TaskEntity = TaskEntity,
  TStep extends TaskStepEntity = TaskStepEntity,
  TInput = unknown,
> {
  createTask(input: CreateTaskInput<TInput>): TTask;
  /**
   * Creates the task and all of its steps atomically: a failing step insert
   * rolls the task back. Use this to enqueue a task whose step list is known
   * up front.
   */
  createTaskWithSteps(input: CreateTaskInput<TInput>, steps: CreateStepInput[]): TTask;
  getTask(id: string): TTask | undefined;
  updateTask(id: string, patch: UpdateTaskInput<TInput>): void;

  createStep(input: CreateStepInput): TStep;
  updateStep(id: string, patch: UpdateStepInput): void;
  listSteps(taskId: string): TStep[];

  /**
   * Atomically move the oldest pending step of a non-terminal task
   * (optionally scoped to one task) to `running` and return it. Returns
   * `undefined` when nothing is claimable.
   */
  claimNextStep(taskId?: string): TStep | undefined;

  /**
   * Non-terminal tasks (pending, running, waiting_for_browser, paused,
   * retry_scheduled, blocked), oldest first. Scheduling decides which of
   * those are actually startable.
   */
  listRunnableTasks(limit?: number, offset?: number): TTask[];

  /**
   * Recovery primitive: in one transaction, requeue every `running` step of
   * the task. An interrupted `running` task is paused (or moved to
   * `retry_scheduled` when `options.scheduleRetry` is set / a retryable
   * failure is recorded); `retry_scheduled` and `blocked` tasks keep their
   * status. Terminal tasks are not paused, but their running steps are still
   * requeued. Idempotent.
   */
  recoverTask(taskId: string, options?: RecoverTaskOptions): RecoverTaskResult;
}
