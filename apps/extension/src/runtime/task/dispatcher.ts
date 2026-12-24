import {
  CollectActionSchema,
  type AuthState,
  type CollectAction,
  type CollectionFailure,
  type CollectPlatform,
  type CollectionTaskHeartbeatPhase,
  type CollectTaskMode,
  type MessageEnvelope,
} from '@openscout/contracts';
import { AppError, newId } from '@openscout/shared';

import {
  CheckpointManager,
  encodeDoneCheckpoint,
  encodePageCheckpoint,
  isDoneCheckpoint,
  parsePageCheckpoint,
  type PageDecision,
} from './checkpoints.ts';
import { isRetryableTaskError as isRetryable } from './errors.ts';
import {
  DEFAULT_ATTEMPT_ID,
  deriveExecutionId,
  deriveResultBatchId,
  executionFromTask,
  type ExtensionExecutionRecord,
  type ResultBatchRecord,
} from './execution-model.ts';
import {
  TERMINAL_TASK_STATUSES,
  taskDefaults,
  type ResultRecord,
  type TaskRecord,
  type TaskStatus,
} from './model.ts';
import { recordIdentity } from './page-runtime.ts';
import type {
  CheckpointStorePort,
  ExecutionStorePort,
  IngestResult,
  ResultBatchStorePort,
  ResultStorePort,
  TaskStorePort,
} from './ports.ts';
import { buildCollectionFailure } from './task-failure.ts';

export interface AcceptTaskInput {
  /** Optional idempotency key supplied by the desktop host. */
  taskId?: string | undefined;
  name?: string | undefined;
  platform: CollectPlatform;
  action: CollectAction;
  query?: string | undefined;
  marketId?: string | undefined;
  expectedCurrency?: string | undefined;
  url: string;
  maxItems?: number | undefined;
  /** Per-task page cap; falls back to the dispatcher default when omitted. */
  maxPages?: number | undefined;
  /** Expected page login state; a mismatch fails instead of retrying. */
  expectedAuthState?: AuthState | undefined;
  /** Login state observed when the task was accepted. Not a credential. */
  authState?: AuthState | undefined;
  /** Scheduled plan that produced the task; empty for manual tasks. */
  scheduleId?: string | undefined;
  /** When true results stay local and are never sent as desktop envelopes. */
  localOnly?: boolean | undefined;
  checkpoint?: string | undefined;
  /**
   * Explicit permission to restart a task that already reached a terminal
   * state. Duplicate `collect.task` deliveries must never wipe a finished task.
   */
  rerun?: boolean | undefined;
  /** Delivery semantic; only `rerun` may delete results/checkpoints. */
  mode?: CollectTaskMode | undefined;
  /** Stable per-delivery attempt id echoed on accepted/heartbeat/failed events. */
  attemptId?: string | undefined;
  /** Desktop-assigned execution id for v2 dispatch; legacy tasks derive one. */
  executionId?: string | undefined;
}

/** One page handed to the platform extractor. */
export interface ExtractPageInput {
  task: TaskRecord;
  taskId: string;
  platform: CollectPlatform;
  action: CollectAction;
  url: string;
  pageIndex: number;
  checkpoint?: string | undefined;
  query?: string | undefined;
  marketId?: string | undefined;
  expectedCurrency?: string | undefined;
  maxItems?: number | undefined;
  /** Expected page login state; the content script fails on a mismatch. */
  expectedAuthState?: AuthState | undefined;
  /** True for the first page of this pass; the tab must reload before extraction. */
  firstPage?: boolean | undefined;
}

/** Extraction output for one page. `nextCheckpoint` ends pagination when absent. */
export interface ExtractPageResult {
  records: unknown[];
  warnings?: string[] | undefined;
  nextCheckpoint?: string | undefined;
  nextUrl?: string | undefined;
  pageUrl?: string | undefined;
  extractedAt?: string | undefined;
  done?: boolean | undefined;
  totalChunks?: number | undefined;
  chunkIndex?: number | undefined;
  /** Page-level login state reported by the content script. */
  authState?: AuthState | undefined;
}

export type PageExtractor = (input: ExtractPageInput) => Promise<ExtractPageResult>;

export interface TaskRunOptions {
  /** Defaults to true when an extractor is configured. */
  execute?: boolean | undefined;
}

/** Current run phase/page position exposed for heartbeat emission. */
export interface TaskRunSnapshot {
  phase: CollectionTaskHeartbeatPhase;
  pageIndex: number;
}

export interface TaskDispatcherOptions {
  store: TaskStorePort;
  now?: () => string;
  /** Called after the new state is persisted, never before. */
  onChange?: (task: TaskRecord) => void;
  /** Optional page extractor. Without it, lifecycle transitions are passive. */
  extract?: PageExtractor;
  results?: ResultStorePort;
  checkpoints?: CheckpointStorePort;
  /** Optional v2 execution records; legacy task storage remains authoritative. */
  executions?: ExecutionStorePort;
  /** Optional v2 batch records with idempotency key execution+page+chunk. */
  resultBatches?: ResultBatchStorePort;
  onResult?: (result: IngestResult, batch?: ResultBatchRecord) => void;
  sleep?: (milliseconds: number) => Promise<void>;
  /**
   * Maximum absolute page index per task (`pageIndex < maxPages`). Defaults to
   * 10. This is a product cap, not a per-pass budget, so pause/resume cannot
   * reset it.
   */
  maxPages?: number;
  /** Total attempts per page, including the first. Defaults to 3 (2 retries). */
  maxAttempts?: number;
  /** Base exponential-backoff delay. Defaults to 250ms. */
  retryBaseDelayMs?: number;
  /**
   * Called before *every* extraction attempt, including retries. A rejection
   * (for example a pacing budget or cooldown) stops the page without calling
   * the extractor and is never retried.
   */
  beforePage?: (input: ExtractPageInput) => Promise<void>;
  /**
   * Called after an extraction attempt actually ran and failed. Successes and
   * pre-extraction rejections never reach this hook.
   */
  afterPageFailure?: (input: ExtractPageInput, error: unknown) => Promise<void>;
  /**
   * Optional cooperative preemption check at a page boundary.
   *
   * Returning true puts the task back into the accepted queue with its
   * checkpoint intact, so the scheduler can start a waiting product task. The
   * review task is picked up again when the higher-priority queue is empty.
   */
  shouldYield?: (task: TaskRecord) => Promise<boolean> | boolean;
}

export interface TerminalTransition {
  task: TaskRecord;
  /** True only for the call that performed the transition. */
  changed: boolean;
}

const PAUSABLE: ReadonlySet<TaskStatus> = new Set(['accepted', 'running']);
const RESUMABLE: ReadonlySet<TaskStatus> = new Set(['paused']);
const CANCELLABLE: ReadonlySet<TaskStatus> = new Set(['accepted', 'running', 'paused']);
const TERMINAL = TERMINAL_TASK_STATUSES;
const STOPPED: ReadonlySet<TaskStatus> = new Set<TaskStatus>([...TERMINAL_TASK_STATUSES, 'paused']);

const DEFAULT_MAX_PAGES = 10;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_DELAY_MS = 250;

/** Internal signal used when a pause/cancel is observed during a retry wait. */
class TaskStoppedError extends Error {
  constructor() {
    super('Task stopped');
    this.name = 'TaskStoppedError';
  }
}

function defaultSleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

/** Returns a validated collect action; legacy/invalid strings stay omitted. */
function collectActionOf(value: string | undefined): CollectAction | undefined {
  if (value === undefined) {
    return undefined;
  }
  const parsed = CollectActionSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Owns task lifecycle transitions and the checkpointed page runner.
 *
 * Every transition is persisted to IndexedDB before `onChange` runs, so the
 * background worker can be torn down at any moment without losing task state.
 * The runner commits a checkpoint before and after every page, and a replayed
 * page is a no-op because result chunks are keyed by `(taskId, pageIndex,
 * chunkIndex)`.
 */
export class TaskDispatcher {
  private readonly store: TaskStorePort;
  private readonly now: () => string;
  private readonly onChange: ((task: TaskRecord) => void) | undefined;
  private readonly extract: PageExtractor | undefined;
  private readonly results: ResultStorePort | undefined;
  private readonly checkpoints: CheckpointStorePort | undefined;
  private readonly executions: ExecutionStorePort | undefined;
  private readonly resultBatches: ResultBatchStorePort | undefined;
  private readonly onResult:
    | ((result: IngestResult, batch?: ResultBatchRecord) => void)
    | undefined;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly maxPages: number;
  private readonly maxAttempts: number;
  private readonly retryBaseDelayMs: number;
  private readonly beforePage: ((input: ExtractPageInput) => Promise<void>) | undefined;
  private readonly afterPageFailure:
    | ((input: ExtractPageInput, error: unknown) => Promise<void>)
    | undefined;
  private readonly shouldYield: ((task: TaskRecord) => Promise<boolean> | boolean) | undefined;
  private readonly running = new Set<string>();
  private readonly runStates = new Map<
    string,
    { phase: CollectionTaskHeartbeatPhase; pageIndex: number; attempt?: number; stage?: string }
  >();
  /**
   * Monotonic per-task run generation. Explicit reruns (and resuming a paused
   * task with an old runner still unwinding) bump it so an in-flight runner
   * cannot persist stale results/checkpoints over the reset task.
   */
  private readonly runGenerations = new Map<string, number>();
  /** Serializes a rerun reset with the active runner's commit section. */
  private readonly taskLocks = new Map<string, Promise<void>>();

  constructor(options: TaskDispatcherOptions) {
    this.store = options.store;
    this.now = options.now ?? (() => new Date().toISOString());
    this.onChange = options.onChange;
    this.extract = options.extract;
    this.results = options.results;
    this.checkpoints = options.checkpoints;
    this.executions = options.executions;
    this.resultBatches = options.resultBatches;
    this.onResult = options.onResult;
    this.sleep = options.sleep ?? defaultSleep;
    this.maxPages = Math.max(1, options.maxPages ?? DEFAULT_MAX_PAGES);
    this.maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
    this.retryBaseDelayMs = Math.max(0, options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS);
    this.beforePage = options.beforePage;
    this.afterPageFailure = options.afterPageFailure;
    this.shouldYield = options.shouldYield;
  }

  /**
   * Idempotent accept keyed by `taskId`.
   *
   * - duplicate active tasks are returned and re-broadcast (acknowledgement);
   * - `rerun` is the only path that deletes persisted results/checkpoints and
   *   resets both terminal and nonterminal tasks to a fresh accepted pass;
   * - `resume` resets a failed or paused task to accepted while preserving
   *   checkpoint and results, clearing the previous error/failure.
   */
  async accept(input: AcceptTaskInput): Promise<TaskRecord> {
    const taskId = input.taskId ?? newId();
    const mode = input.mode ?? (input.rerun === true ? 'rerun' : 'resume');
    const existing = await this.store.get(taskId);
    if (existing !== undefined) {
      const timestamp = this.now();

      if (mode === 'rerun') {
        // Explicit rerun wipes persisted results/checkpoints and restarts the
        // task from page 0 for both terminal and nonterminal states. The reset
        // is serialized with the runner's commit section inside the task lock,
        // and the generation bump invalidates any in-flight runner so a stale
        // page cannot write into the fresh pass.
        const reset = await this.withTaskLock(taskId, async () => {
          this.bumpGeneration(taskId);
          await this.results?.deleteByTask(taskId);
          await this.checkpoints?.delete(taskId);
          const {
            error: _error,
            errorCode: _errorCode,
            failure: _failure,
            checkpoint: _checkpoint,
            resultCount: _count,
            attemptId: _attemptId,
            acceptedAt: _acceptedAt,
            ...rest
          } = existing;
          const fresh: TaskRecord = {
            ...rest,
            taskId,
            status: 'accepted',
            recordsCollected: 0,
            resultCount: 0,
            updatedAt: timestamp,
            acceptedAt: timestamp,
            ...(input.attemptId === undefined ? {} : { attemptId: input.attemptId }),
            ...(input.executionId === undefined ? {} : { executionId: input.executionId }),
            ...(input.checkpoint === undefined ? {} : { checkpoint: input.checkpoint }),
          };
          await this.store.put(fresh);
          await this.syncExecution(fresh);
          return fresh;
        });
        this.notify(reset);
        return reset;
      }

      if (!TERMINAL.has(existing.status)) {
        if (mode === 'resume' && existing.status === 'paused') {
          // A desktop lease-recovery retry sends mode:'resume' for a task
          // that was paused by collect.pause. Re-accept the paused row so the
          // scheduler picks it up again, preserving results and checkpoints
          // and clearing the previous failure/error state.
          const resumed = await this.withTaskLock(taskId, async () => {
            const current = await this.store.get(taskId);
            if (current === undefined) {
              return undefined;
            }
            if (current.status !== 'paused') {
              const updated: TaskRecord =
                (input.attemptId === undefined || input.attemptId === current.attemptId) &&
                (input.executionId === undefined || input.executionId === current.executionId)
                  ? current
                  : {
                      ...current,
                      ...(input.attemptId === undefined ? {} : { attemptId: input.attemptId }),
                      ...(input.executionId === undefined
                        ? {}
                        : { executionId: input.executionId }),
                      updatedAt: timestamp,
                    };
              if (updated !== current) {
                await this.store.put(updated);
              }
              await this.syncExecution(updated);
              return updated;
            }
            this.bumpGeneration(taskId);
            const {
              error: _error,
              errorCode: _errorCode,
              failure: _failure,
              acceptedAt: _acceptedAt,
              ...rest
            } = current;
            const reset: TaskRecord = {
              ...rest,
              taskId,
              status: 'accepted',
              updatedAt: timestamp,
              acceptedAt: timestamp,
              ...(input.attemptId !== undefined
                ? { attemptId: input.attemptId }
                : current.attemptId === undefined
                  ? {}
                  : { attemptId: current.attemptId }),
              ...(input.executionId === undefined
                ? current.executionId === undefined
                  ? {}
                  : { executionId: current.executionId }
                : { executionId: input.executionId }),
              ...(current.checkpoint !== undefined || input.checkpoint === undefined
                ? {}
                : { checkpoint: input.checkpoint }),
            };
            await this.store.put(reset);
            await this.syncExecution(reset);
            return reset;
          });
          if (resumed === undefined) {
            return existing;
          }
          this.notify(resumed);
          return resumed;
        }

        // Duplicate delivery of an active task: re-acknowledge without
        // restarting or discarding progress. A fresh delivery attempt id is
        // remembered so accepted/heartbeat/failed events echo the desktop's
        // current attempt.
        const updated: TaskRecord =
          (input.attemptId === undefined || input.attemptId === existing.attemptId) &&
          (input.executionId === undefined || input.executionId === existing.executionId)
            ? existing
            : {
                ...existing,
                ...(input.attemptId === undefined ? {} : { attemptId: input.attemptId }),
                ...(input.executionId === undefined ? {} : { executionId: input.executionId }),
                updatedAt: timestamp,
              };
        if (updated !== existing) {
          await this.store.put(updated);
        }
        await this.syncExecution(updated);
        this.notify(updated);
        return updated;
      }

      if (mode === 'resume' && existing.status === 'failed') {
        // Retry from the extension checkpoint: keep persisted results and
        // checkpoint, clear the previous structured failure/error, and let the
        // scheduler continue from where the failed pass stopped.
        const {
          error: _error,
          errorCode: _errorCode,
          failure: _failure,
          acceptedAt: _acceptedAt,
          ...rest
        } = existing;
        const reset: TaskRecord = {
          ...rest,
          taskId,
          status: 'accepted',
          updatedAt: timestamp,
          acceptedAt: timestamp,
          ...(input.attemptId !== undefined
            ? { attemptId: input.attemptId }
            : existing.attemptId === undefined
              ? {}
              : { attemptId: existing.attemptId }),
          ...(input.marketId === undefined ? {} : { marketId: input.marketId }),
          ...(input.expectedCurrency === undefined
            ? {}
            : { expectedCurrency: input.expectedCurrency }),
          ...(existing.checkpoint !== undefined || input.checkpoint === undefined
            ? {}
            : { checkpoint: input.checkpoint }),
        };
        await this.store.put(reset);
        await this.syncExecution(reset);
        this.notify(reset);
        return reset;
      }

      // Duplicate delivery of a completed/cancelled task (or a failed task
      // with `mode: 'start'`) never restarts or wipes it.
      return existing;
    }

    const timestamp = this.now();
    const task: TaskRecord = {
      ...taskDefaults(),
      taskId,
      status: 'accepted',
      name: input.name ?? defaultTaskName(input),
      platform: input.platform,
      action: input.action,
      recordsCollected: 0,
      createdAt: timestamp,
      updatedAt: timestamp,
      acceptedAt: timestamp,
      ...(input.attemptId === undefined ? {} : { attemptId: input.attemptId }),
      ...(input.executionId === undefined ? {} : { executionId: input.executionId }),
      ...(input.query === undefined ? {} : { query: input.query }),
      ...(input.marketId === undefined ? {} : { marketId: input.marketId }),
      ...(input.expectedCurrency === undefined ? {} : { expectedCurrency: input.expectedCurrency }),
      url: input.url,
      ...(input.maxItems === undefined ? {} : { maxItems: input.maxItems }),
      ...(input.maxPages === undefined ? {} : { maxPages: input.maxPages }),
      ...(input.expectedAuthState === undefined
        ? {}
        : { expectedAuthState: input.expectedAuthState }),
      ...(input.authState === undefined ? {} : { authState: input.authState }),
      ...(input.scheduleId === undefined ? {} : { scheduleId: input.scheduleId }),
      ...(input.localOnly === undefined ? {} : { localOnly: input.localOnly }),
      ...(input.checkpoint === undefined ? {} : { checkpoint: input.checkpoint }),
    };

    await this.store.put(task);
    await this.syncExecution(task);
    this.notify(task);
    return task;
  }

  async pause(taskId: string): Promise<TaskRecord | undefined> {
    return this.transition(taskId, 'paused', PAUSABLE);
  }

  /**
   * Resumes a paused task.
   *
   * With an extractor configured (the background worker), this continues
   * collecting from the persisted checkpoint. Callers that own scheduling can
   * pass `{ execute: false }` and let the scheduler start the task instead.
   */
  async resume(taskId: string, options: TaskRunOptions = {}): Promise<TaskRecord | undefined> {
    const task = await this.transition(taskId, 'accepted', RESUMABLE);
    if (task === undefined) {
      return undefined;
    }
    if (options.execute !== false && this.extract !== undefined) {
      await this.run(taskId);
    }
    return (await this.store.get(taskId)) ?? task;
  }

  async cancel(taskId: string): Promise<TaskRecord | undefined> {
    return this.transition(taskId, 'cancelled', CANCELLABLE);
  }

  async markRunning(taskId: string): Promise<TaskRecord | undefined> {
    return this.transition(taskId, 'running', new Set<TaskStatus>(['accepted']));
  }

  async complete(taskId: string): Promise<TaskRecord | undefined> {
    return this.transition(taskId, 'completed', new Set<TaskStatus>(['accepted', 'running']));
  }

  async fail(
    taskId: string,
    error: string,
    errorCode?: string,
    failure?: CollectionFailure,
  ): Promise<TaskRecord | undefined> {
    const resolved = await this.resolveFailure(taskId, error, errorCode, failure);
    return this.transition(taskId, 'failed', new Set<TaskStatus>(['accepted', 'running']), {
      error,
      errorCode: errorCode ?? resolved.code,
      failure: resolved,
    });
  }

  /**
   * Atomically completes an active task and reports whether *this* call made
   * the transition. Concurrent callers therefore emit at most one terminal
   * envelope (the pre-check/complete split was racy across IndexedDB
   * transactions).
   */
  async completeOnce(taskId: string): Promise<TerminalTransition | undefined> {
    return this.terminalOnce(taskId, 'completed');
  }

  /** Atomic failure counterpart of `completeOnce`, with structured failure. */
  async failOnce(
    taskId: string,
    error: string,
    errorCode?: string,
    failure?: CollectionFailure,
  ): Promise<TerminalTransition | undefined> {
    const resolved = await this.resolveFailure(taskId, error, errorCode, failure);
    return this.terminalOnce(taskId, 'failed', {
      error,
      errorCode: errorCode ?? resolved.code,
      failure: resolved,
    });
  }

  /**
   * Runs one task from its persisted checkpoint until it completes, pauses,
   * is cancelled or fails. Concurrent calls for the same task are ignored.
   */
  async run(taskId: string): Promise<TaskRecord | undefined> {
    if (this.extract === undefined || this.running.has(taskId)) {
      return this.store.get(taskId);
    }

    const generation = this.generationOf(taskId);
    const task = await this.store.get(taskId);
    if (task === undefined || STOPPED.has(task.status)) {
      return task;
    }

    await this.syncExecution(task);
    this.running.add(taskId);
    try {
      if (task.status === 'accepted') {
        const running = await this.runCommit(taskId, generation, () => this.markRunning(taskId));
        if (running === undefined) {
          return this.store.get(taskId);
        }
      }
      await this.execute(taskId, generation);
    } catch (error) {
      if (error instanceof TaskStoppedError) {
        return this.store.get(taskId);
      }

      const current = await this.store.get(taskId);
      if (
        current === undefined ||
        STOPPED.has(current.status) ||
        !this.isCurrentGeneration(taskId, generation)
      ) {
        return current;
      }

      const meta = this.runStates.get(taskId);
      const failure = buildCollectionFailure(error, {
        stage: meta?.stage ?? 'collection',
        ...(meta?.attempt === undefined ? {} : { attempt: meta.attempt }),
        ...(meta?.pageIndex === undefined ? {} : { pageIndex: meta.pageIndex }),
        ...(current.platform === undefined ? {} : { platform: current.platform }),
        taskId,
      });
      try {
        await this.runCommit(taskId, generation, async () => {
          await this.failOnce(taskId, failure.message, failure.code, failure);
        });
      } catch (commitError) {
        if (commitError instanceof TaskStoppedError) {
          return this.store.get(taskId);
        }
        throw commitError;
      }
    } finally {
      this.running.delete(taskId);
      this.runStates.delete(taskId);
    }

    return this.store.get(taskId);
  }

  private bumpGeneration(taskId: string): void {
    this.runGenerations.set(taskId, this.generationOf(taskId) + 1);
  }

  private generationOf(taskId: string): number {
    return this.runGenerations.get(taskId) ?? 0;
  }

  private isCurrentGeneration(taskId: string, generation: number): boolean {
    return this.generationOf(taskId) === generation;
  }

  /** Serializes task-scoped writes (rerun reset vs runner commits). */
  private async withTaskLock<T>(taskId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.taskLocks.get(taskId) ?? Promise.resolve();
    const next = previous.then(operation, operation);
    const tail = next.then(
      () => undefined,
      () => undefined,
    );
    this.taskLocks.set(taskId, tail);
    try {
      return await next;
    } finally {
      if (this.taskLocks.get(taskId) === tail) {
        this.taskLocks.delete(taskId);
      }
    }
  }

  /**
   * Runs a persistence section only while the caller's run generation is
   * current. A superseded runner throws TaskStoppedError without writing.
   */
  private async runCommit<T>(
    taskId: string,
    generation: number,
    operation: () => Promise<T>,
  ): Promise<T> {
    return this.withTaskLock(taskId, async () => {
      if (!this.isCurrentGeneration(taskId, generation)) {
        throw new TaskStoppedError();
      }
      return operation();
    });
  }

  /** Current phase/page position for one active run, if any. */
  heartbeatSnapshot(taskId: string): TaskRunSnapshot | undefined {
    const state = this.runStates.get(taskId);
    if (state === undefined) {
      return undefined;
    }
    return { phase: state.phase, pageIndex: state.pageIndex };
  }

  private updateRunState(
    taskId: string,
    patch: Partial<{
      phase: CollectionTaskHeartbeatPhase;
      pageIndex: number;
      attempt: number;
      stage: string;
    }>,
  ): void {
    const current = this.runStates.get(taskId) ?? {
      phase: 'opening_tab' as const,
      pageIndex: 0,
    };
    this.runStates.set(taskId, { ...current, ...patch });
  }

  private async resolveFailure(
    taskId: string,
    error: string,
    errorCode: string | undefined,
    failure: CollectionFailure | undefined,
  ): Promise<CollectionFailure> {
    if (failure !== undefined) {
      return failure;
    }
    const existing = await this.store.get(taskId);
    return buildCollectionFailure(
      { code: errorCode, message: error },
      {
        stage: 'background',
        taskId,
        ...(existing?.platform === undefined ? {} : { platform: existing.platform }),
      },
    );
  }

  /** Persists accumulated progress and the next resume checkpoint. */
  async recordProgress(
    taskId: string,
    update: { recordsCollected: number; resultCount?: number; checkpoint?: string },
  ): Promise<TaskRecord | undefined> {
    const result = await this.store.mutate(taskId, (current) => {
      if (TERMINAL.has(current.status)) {
        return null;
      }

      return {
        ...current,
        recordsCollected: update.recordsCollected,
        updatedAt: this.now(),
        ...(update.resultCount === undefined ? {} : { resultCount: update.resultCount }),
        ...(update.checkpoint === undefined ? {} : { checkpoint: update.checkpoint }),
      };
    });

    if (result.record !== undefined && result.changed) {
      await this.syncExecution(result.record);
      this.notify(result.record);
    }
    return result.record;
  }

  /**
   * Writes the current legacy task projection into the v2 execution store.
   *
   * Existing execution rows are merged monotonically; a new attempt inherits
   * the latest checkpoint of an earlier execution for the same task inside
   * `ExecutionStore.upsert`. No-op when v2 stores are not wired.
   */
  private async syncExecution(task: TaskRecord): Promise<ExtensionExecutionRecord | undefined> {
    const executions = this.executions;
    if (executions === undefined) {
      return undefined;
    }
    const executionId = task.executionId ?? deriveExecutionId(task.taskId, task.attemptId);
    const existing = await executions.get(executionId);
    const mapped = executionFromTask(task, {
      ...(task.executionId === undefined ? {} : { executionId: task.executionId }),
      ...(existing === undefined ? {} : { existing }),
    });
    return executions.upsert(mapped);
  }

  private async persistResultBatch(
    task: TaskRecord,
    result: ResultRecord,
    context: {
      pageIndex: number;
      chunkIndex: number;
      isFinal: boolean;
      nextCheckpoint?: string | undefined;
      action?: string | undefined;
    },
  ): Promise<ResultBatchRecord | undefined> {
    const resultBatches = this.resultBatches;
    if (resultBatches === undefined) {
      return undefined;
    }
    const executionId = task.executionId ?? deriveExecutionId(task.taskId, task.attemptId);
    if (this.executions !== undefined && (await this.executions.get(executionId)) === undefined) {
      await this.syncExecution(task);
    }
    const nextCheckpoint =
      context.nextCheckpoint === undefined
        ? result.nextCheckpoint === undefined
          ? undefined
          : { cursor: result.nextCheckpoint }
        : { cursor: context.nextCheckpoint };
    const outcome = await resultBatches.ingest({
      batchId: deriveResultBatchId(executionId, context.pageIndex, context.chunkIndex),
      legacyResultId: result.resultId,
      taskId: task.taskId,
      attemptId: task.attemptId ?? DEFAULT_ATTEMPT_ID,
      executionId,
      platform: result.platform,
      collectorType: context.action ?? task.action ?? task.kind ?? 'collection',
      ...(context.action === undefined ? {} : { action: context.action }),
      pageIndex: context.pageIndex,
      chunkIndex: context.chunkIndex,
      ...(result.totalChunks === undefined ? {} : { totalChunks: result.totalChunks }),
      isFinal: context.isFinal,
      pageUrl: result.pageUrl,
      extractedAt: result.extractedAt,
      collectedAt: result.receivedAt,
      ...(result.authState === undefined ? {} : { authState: result.authState }),
      warnings: result.warnings,
      records: result.records,
      ...(nextCheckpoint === undefined ? {} : { nextCheckpoint }),
      createdAt: result.receivedAt,
      receivedAt: result.receivedAt,
    });
    if (this.executions !== undefined) {
      await this.executions.recordBatch(executionId, outcome.batch.batchId);
    }
    return outcome.batch;
  }

  async get(taskId: string): Promise<TaskRecord | undefined> {
    return this.store.get(taskId);
  }

  async list(): Promise<TaskRecord[]> {
    return this.store.list();
  }

  private async execute(taskId: string, generation: number): Promise<void> {
    const initial = await this.store.get(taskId);
    if (initial === undefined) {
      return;
    }

    const manager =
      this.checkpoints === undefined
        ? undefined
        : new CheckpointManager(this.checkpoints, this.now);
    const resume = await manager?.read(taskId, initial.checkpoint);
    let pageIndex = resume?.pageIndex ?? parsePageCheckpoint(initial.checkpoint) ?? 0;
    let cursor = resume?.cursor ?? initial.checkpoint;
    let url = resume?.url ?? initial.url ?? '';
    this.updateRunState(taskId, { phase: 'opening_tab', pageIndex });
    const stored = this.results === undefined ? [] : await this.results.listByTask(taskId);
    let collected = Math.max(
      initial.recordsCollected,
      stored.reduce((total, record) => total + record.records.length, 0),
    );
    let resultCount = Math.max(initial.resultCount ?? 0, stored.length);
    let firstPage = true;
    const visited = new Set<number>();
    // De-duplicate across the whole task, not just this run: a pause/resume
    // re-snapshots the page and replays cards already persisted above.
    const seenRecords = new Set<string>();
    for (const row of stored) {
      for (const record of row.records) {
        const key = recordIdentity(record);
        if (key !== undefined) {
          seenRecords.add(key);
        }
      }
    }

    try {
      if (resume?.done === true || isDoneCheckpoint(initial.checkpoint)) {
        await this.finishRunnable(taskId, generation);
        return;
      }

      for (;;) {
        if (!this.isCurrentGeneration(taskId, generation)) {
          return;
        }
        const current = await this.store.get(taskId);
        if (current === undefined || STOPPED.has(current.status)) {
          return;
        }
        if (!this.isCurrentGeneration(taskId, generation)) {
          return;
        }

        // Yield between pages, never mid-page: the previous page's records and
        // checkpoint are already committed, so re-queueing is replay-safe.
        if (this.shouldYield !== undefined && (await this.shouldYield(current))) {
          await this.runCommit(taskId, generation, async () => {
            const requeued = await this.store.mutate(taskId, (latest) =>
              latest.status === 'running' || latest.status === 'accepted'
                ? { ...latest, status: 'accepted', updatedAt: this.now() }
                : null,
            );
            if (requeued.changed && requeued.record !== undefined) {
              await this.syncExecution(requeued.record);
              this.notify({ ...requeued.record, taskId });
            }
          });
          return;
        }

        // Read the cap from the task on every iteration: pause/resume or a
        // schedule may change it while the runner is active.
        const maxPages = current.maxPages ?? this.maxPages;
        if (pageIndex >= maxPages) {
          const lastPage = Math.max(0, pageIndex - 1);
          const progress = await this.runCommit(taskId, generation, async () => {
            await manager?.commitDone(taskId, lastPage, { url });
            return this.recordProgress(taskId, {
              recordsCollected: collected,
              resultCount,
              checkpoint: encodeDoneCheckpoint(lastPage),
            });
          });
          if (progress !== undefined && STOPPED.has(progress.status)) {
            return;
          }
          break;
        }

        if (current.status === 'accepted') {
          const running = await this.runCommit(taskId, generation, () => this.markRunning(taskId));
          if (running === undefined) {
            return;
          }
        }
        if (current.maxItems !== undefined && collected >= current.maxItems) {
          const progress = await this.runCommit(taskId, generation, async () => {
            await manager?.commitDone(taskId, Math.max(0, pageIndex - 1), { url });
            return this.recordProgress(taskId, {
              recordsCollected: collected,
              resultCount,
              checkpoint: encodeDoneCheckpoint(Math.max(0, pageIndex - 1)),
            });
          });
          if (progress !== undefined && STOPPED.has(progress.status)) {
            return;
          }
          break;
        }
        if (visited.has(pageIndex)) {
          // A cursor that does not advance cannot be paginated safely.
          break;
        }
        visited.add(pageIndex);

        // A decision is written before its chunk. Applying it is therefore
        // only safe once the page chunk exists; otherwise this is the crash
        // window and the same page must be re-extracted (idempotently).
        const persistedDecision =
          manager === undefined ? undefined : (await manager.read(taskId)).decision;
        if (
          persistedDecision !== undefined &&
          persistedDecision.pageIndex === pageIndex &&
          this.results !== undefined &&
          (await this.results.get(`${taskId}:${pageIndex}:0`)) !== undefined
        ) {
          if (persistedDecision.done) {
            const progress = await this.runCommit(taskId, generation, async () => {
              await manager?.commitDone(taskId, pageIndex, {
                url: persistedDecision.pageUrl ?? url,
              });
              return this.recordProgress(taskId, {
                recordsCollected: collected,
                resultCount,
                checkpoint: encodeDoneCheckpoint(pageIndex),
              });
            });
            if (progress !== undefined && STOPPED.has(progress.status)) {
              return;
            }
            break;
          }

          const decisionPage = parsePageCheckpoint(persistedDecision.nextCheckpoint);
          const decisionNext = decisionPage ?? pageIndex + 1;
          // Etsy paginates by URL only, so a decision without a checkpoint is
          // still a valid continuation once its chunk exists.
          const hasPersistedNext =
            persistedDecision.nextCheckpoint !== undefined ||
            persistedDecision.nextUrl !== undefined;
          if (hasPersistedNext && decisionNext > pageIndex) {
            const nextCursor =
              persistedDecision.nextCheckpoint ?? encodePageCheckpoint(decisionNext);
            const progress = await this.runCommit(taskId, generation, async () => {
              await manager?.commitPage(taskId, decisionNext, {
                cursor: nextCursor,
                url: persistedDecision.nextUrl ?? persistedDecision.pageUrl ?? url,
              });
              return this.recordProgress(taskId, {
                recordsCollected: collected,
                resultCount,
                checkpoint: nextCursor,
              });
            });
            if (progress !== undefined && STOPPED.has(progress.status)) {
              return;
            }
            pageIndex = decisionNext;
            cursor = nextCursor;
            url = persistedDecision.nextUrl ?? url;
            continue;
          }
        }

        await this.runCommit(taskId, generation, async () => {
          await manager?.beginPage(taskId, pageIndex, {
            url,
            ...(cursor === undefined ? {} : { cursor }),
          });
        });

        this.updateRunState(taskId, { phase: 'waiting_pacing', pageIndex });
        const result = await this.extractWithRetry(taskId, generation, {
          task: current,
          taskId,
          platform: (current.platform ?? 'etsy') as CollectPlatform,
          action: (current.action ?? 'search') as CollectAction,
          url,
          pageIndex,
          firstPage,
          ...(cursor === undefined ? {} : { checkpoint: cursor }),
          ...(current.query === undefined ? {} : { query: current.query }),
          ...(current.marketId === undefined ? {} : { marketId: current.marketId }),
          ...(current.expectedCurrency === undefined
            ? {}
            : { expectedCurrency: current.expectedCurrency }),
          ...(current.maxItems === undefined ? {} : { maxItems: current.maxItems }),
          ...(current.expectedAuthState === undefined
            ? {}
            : { expectedAuthState: current.expectedAuthState }),
        });
        this.updateRunState(taskId, { phase: 'persisting', pageIndex });

        if ((result.chunkIndex ?? 0) > 0 || (result.totalChunks ?? 1) > 1) {
          throw new AppError(
            'EXTRACTION_FAILED',
            'Multi-chunk pages are not supported by the page runner; return one chunk per page',
            { retryable: false, context: { pageIndex, taskId } },
          );
        }

        // Scroll batches can repeat cards that are still in the DOM. Only
        // ingest a `platform + externalId` once per task; records without
        // identity are kept rather than silently dropped.
        const uniqueRecords = result.records.filter((record) => {
          const key = recordIdentity(record);
          if (key === undefined) {
            return true;
          }
          if (seenRecords.has(key)) {
            return false;
          }
          seenRecords.add(key);
          return true;
        });

        // The task's maxItems is a total budget, so each page may only ingest
        // its share of the remaining allowance.
        const remaining =
          current.maxItems === undefined
            ? Number.POSITIVE_INFINITY
            : Math.max(0, current.maxItems - collected);
        const pageRecords = uniqueRecords.slice(0, remaining);
        const truncatedByMax = pageRecords.length < uniqueRecords.length;

        const pageUrl = result.pageUrl ?? url;
        const extractedAt = result.extractedAt ?? this.now();
        // `nextUrl` alone is a valid continuation: Etsy navigates to the next
        // results document without a same-document cursor.
        const hasNext =
          result.done !== true &&
          (result.nextCheckpoint !== undefined || result.nextUrl !== undefined);
        const parsedNext = parsePageCheckpoint(result.nextCheckpoint);
        const nextPage = parsedNext ?? pageIndex + 1;
        const advances = hasNext && nextPage > pageIndex;
        const projectedCollected = collected + pageRecords.length;
        const reachedMaxItems =
          current.maxItems !== undefined && projectedCollected >= current.maxItems;
        const reachedPageCap = nextPage >= maxPages;
        const done =
          !advances || result.done === true || truncatedByMax || reachedMaxItems || reachedPageCap;
        const decision: PageDecision = {
          pageIndex,
          done,
          pageUrl,
          ...(advances && result.nextCheckpoint !== undefined
            ? { nextCheckpoint: result.nextCheckpoint }
            : {}),
          ...(advances && result.nextUrl !== undefined ? { nextUrl: result.nextUrl } : {}),
        };

        // Write the pagination decision before the chunk. A crash between the
        // two writes is recovered by re-extracting this page (same pageIndex),
        // never by inventing `page:N+1`. The whole commit runs under the task
        // lock so an explicit rerun cannot interleave its reset.
        // Legacy tasks may carry an action outside the contract enum; omitting
        // it preserves the old listing behavior instead of poisoning the
        // collect.result payload (which the desktop would reject wholesale).
        const resultAction = collectActionOf(current.action);
        const resumeCursor = done
          ? encodeDoneCheckpoint(pageIndex)
          : (result.nextCheckpoint ?? encodePageCheckpoint(nextPage));
        const stoppedDuringCommit = await this.runCommit(taskId, generation, async () => {
          await manager?.saveDecision(taskId, pageIndex, decision, {
            cursor,
            url: pageUrl,
          });

          if (this.results !== undefined) {
            const outcome = await this.results.ingest({
              taskId,
              platform: current.platform ?? 'unknown',
              pageUrl,
              records: pageRecords,
              extractedAt,
              pageIndex,
              chunkIndex: result.chunkIndex ?? 0,
              warnings: result.warnings ?? [],
              ...(result.totalChunks === undefined ? {} : { totalChunks: result.totalChunks }),
              ...(decision.nextCheckpoint === undefined
                ? {}
                : { checkpoint: decision.nextCheckpoint }),
              ...(resultAction === undefined ? {} : { action: resultAction }),
              ...(result.authState === undefined ? {} : { authState: result.authState }),
            });
            collected = outcome.recordsCollected;
            resultCount = outcome.resultCount;
            const batch = await this.persistResultBatch(current, outcome.record, {
              pageIndex,
              chunkIndex: result.chunkIndex ?? 0,
              isFinal: done,
              ...(decision.nextCheckpoint === undefined
                ? {}
                : { nextCheckpoint: decision.nextCheckpoint }),
              ...(resultAction === undefined ? {} : { action: resultAction }),
            });
            this.onResult?.(outcome, batch);
          } else {
            collected += pageRecords.length;
            resultCount += 1;
          }

          if (done) {
            await manager?.commitDone(taskId, pageIndex, {
              url: result.nextUrl ?? pageUrl,
            });
          } else {
            await manager?.commitPage(taskId, nextPage, {
              url: result.nextUrl ?? pageUrl,
              cursor: result.nextCheckpoint ?? encodePageCheckpoint(nextPage),
            });
          }
          const progress = await this.recordProgress(taskId, {
            recordsCollected: collected,
            resultCount,
            checkpoint: resumeCursor,
          });
          return progress === undefined || STOPPED.has(progress.status);
        });
        if (stoppedDuringCommit) {
          return;
        }
        if (done) {
          break;
        }

        firstPage = false;
        pageIndex = nextPage;
        cursor = result.nextCheckpoint ?? encodePageCheckpoint(nextPage);
        url = result.nextUrl ?? url;
        this.updateRunState(taskId, { phase: 'navigating', pageIndex });
      }

      await this.finishRunnable(taskId, generation);
    } catch (error) {
      if (error instanceof TaskStoppedError) {
        return;
      }
      throw error;
    }
  }

  private async finishRunnable(taskId: string, generation: number): Promise<void> {
    await this.runCommit(taskId, generation, async () => {
      const current = await this.store.get(taskId);
      if (current?.status === 'running' || current?.status === 'accepted') {
        await this.completeOnce(taskId);
      }
    });
  }

  private async extractWithRetry(
    taskId: string,
    generation: number,
    input: ExtractPageInput,
  ): Promise<ExtractPageResult> {
    const extract = this.extract;
    if (extract === undefined) {
      throw new Error('No extractor configured');
    }

    let attempt = 0;
    for (;;) {
      if (!this.isCurrentGeneration(taskId, generation)) {
        throw new TaskStoppedError();
      }
      attempt += 1;
      this.updateRunState(taskId, {
        phase: 'waiting_pacing',
        pageIndex: input.pageIndex,
        attempt,
        stage: 'pacing',
      });
      // Budget/cooldown checks run before every attempt: a retry must not
      // bypass pacing. A rejection here is terminal for the page and is not
      // recorded as an extraction failure.
      await this.beforePage?.(input);
      if (!this.isCurrentGeneration(taskId, generation)) {
        throw new TaskStoppedError();
      }
      this.updateRunState(taskId, {
        phase: 'extracting',
        pageIndex: input.pageIndex,
        attempt,
        stage: 'extracting',
      });
      try {
        const result = await extract(input);
        if (!this.isCurrentGeneration(taskId, generation)) {
          throw new TaskStoppedError();
        }
        return result;
      } catch (error) {
        if (error instanceof TaskStoppedError) {
          throw error;
        }
        if (!this.isCurrentGeneration(taskId, generation)) {
          throw new TaskStoppedError();
        }
        // Only an attempt that actually reached the platform can produce a
        // shared cooldown / requires-user state.
        await this.afterPageFailure?.(input, error);
        if (!this.isCurrentGeneration(taskId, generation)) {
          throw new TaskStoppedError();
        }
        const current = await this.store.get(taskId);
        if (
          current === undefined ||
          STOPPED.has(current.status) ||
          !this.isCurrentGeneration(taskId, generation)
        ) {
          throw new TaskStoppedError();
        }
        if (attempt >= this.maxAttempts || !isRetryable(error)) {
          throw error;
        }
        await this.sleep(this.retryBaseDelayMs * 2 ** (attempt - 1));
        if (!this.isCurrentGeneration(taskId, generation)) {
          throw new TaskStoppedError();
        }
        const afterWait = await this.store.get(taskId);
        if (
          afterWait === undefined ||
          STOPPED.has(afterWait.status) ||
          !this.isCurrentGeneration(taskId, generation)
        ) {
          throw new TaskStoppedError();
        }
      }
    }
  }

  private async terminalOnce(
    taskId: string,
    status: 'completed' | 'failed',
    patch: Partial<Omit<TaskRecord, 'taskId' | 'status'>> = {},
  ): Promise<TerminalTransition | undefined> {
    const result = await this.store.mutate(taskId, (current) => {
      if (current.status !== 'accepted' && current.status !== 'running') {
        return null;
      }

      return {
        ...current,
        ...patch,
        taskId,
        status,
        updatedAt: this.now(),
      };
    });

    if (result.record === undefined) {
      return undefined;
    }
    if (result.changed) {
      await this.syncExecution(result.record);
      this.notify(result.record);
    }
    return { task: result.record, changed: result.changed };
  }

  private async transition(
    taskId: string,
    status: TaskStatus,
    allowed: ReadonlySet<TaskStatus>,
    patch: Partial<Omit<TaskRecord, 'taskId' | 'status'>> = {},
  ): Promise<TaskRecord | undefined> {
    const result = await this.store.mutate(taskId, (current) => {
      if (!allowed.has(current.status)) {
        return null;
      }

      return {
        ...current,
        ...patch,
        taskId,
        status,
        updatedAt: this.now(),
      };
    });

    if (result.record !== undefined && result.changed) {
      await this.syncExecution(result.record);
      this.notify(result.record);
    }
    return result.record;
  }

  private notify(task: TaskRecord): void {
    if (this.onChange === undefined) {
      return;
    }

    try {
      this.onChange(task);
    } catch (error) {
      console.error('[dispatcher] task change listener failed', error);
    }
  }
}

function defaultTaskName(input: AcceptTaskInput): string {
  const suffix = input.query === undefined || input.query === '' ? '' : `: ${input.query}`;
  return `${input.platform} ${input.action}${suffix}`;
}

/**
 * Builds the terminal `task.completed` envelope.
 *
 * Completion is emitted only after the dispatcher persisted the task, so a
 * desktop restart that misses the frame can still see the terminal state in
 * IndexedDB the next time the worker starts.
 */
export function taskCompletedEnvelope(
  task: TaskRecord,
  now: string = new Date().toISOString(),
): MessageEnvelope {
  return {
    id: newId(),
    version: '1',
    type: 'task.completed',
    timestamp: now,
    source: 'extension',
    target: 'desktop',
    correlationId: task.taskId,
    payload: { taskId: task.taskId },
  };
}

/** Terminal failure envelope, emitted only after the failure is persisted. */
export function taskFailedEnvelope(
  task: TaskRecord,
  error: string,
  now: string = new Date().toISOString(),
): MessageEnvelope {
  return {
    id: newId(),
    version: '1',
    type: 'task.failed',
    timestamp: now,
    source: 'extension',
    target: 'desktop',
    correlationId: task.taskId,
    payload: {
      taskId: task.taskId,
      error,
      ...(task.errorCode === undefined ? {} : { errorCode: task.errorCode }),
      ...(task.failure === undefined ? {} : { failure: task.failure }),
      ...(task.attemptId === undefined ? {} : { attemptId: task.attemptId }),
      ...(task.checkpoint === undefined ? {} : { checkpoint: task.checkpoint }),
      ...(task.failure?.retryAfterMs === undefined
        ? {}
        : { retryAfterMs: task.failure.retryAfterMs }),
    },
  };
}
