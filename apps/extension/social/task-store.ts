import {
  SocialCaptureTaskSchema,
  type SocialCaptureTask,
  type SocialPlatform,
} from '@product-scout/contracts';

/**
 * Extension-side state for one dispatched social capture task.
 *
 * The background worker can be suspended at any moment, so the dispatcher only
 * ever mutates state through this store. The default store is in-memory; an
 * optional persistence boundary snapshots the same values for a durable
 * implementation without changing task semantics.
 *
 * States are replaced, never mutated in place, so a caller holding an earlier
 * snapshot sees a consistent value and a persistence write can serialize the
 * value it captured.
 */

/** Lifecycle of one dispatched task. */
export type SocialTaskStatus =
  | 'accepted'
  | 'running'
  | 'completed'
  | 'partial'
  | 'failed'
  | 'cancelled';

/** Counters accumulated from accepted content batches. */
export interface SocialTaskProgress {
  posts: number;
  comments: number;
  pages: number;
  batches: number;
  /** Detail pages that finished, whether they succeeded or not. */
  details: number;
}

/** One bounded task error, carrying a stable code. */
export interface SocialTaskError {
  code: string;
  message: string;
  at: string;
}

/** Full in-memory state for one task. */
export interface SocialTaskState {
  taskId: string;
  task: SocialCaptureTask;
  platform: SocialPlatform;
  status: SocialTaskStatus;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  progress: SocialTaskProgress;
  /** Accepted batch ids, oldest first; the ack/idempotency key set. */
  batchIds: string[];
  /** Search-result post URLs, in capture order, bounded. */
  detailUrls: string[];
  /** True once the content script reported the search phase finished. */
  searchComplete: boolean;
  /** Detail pages planned after the search phase. */
  detailsPlanned: number;
  /** True once a done batch or a completed content status arrived. */
  doneReceived: boolean;
  errors: SocialTaskError[];
  warnings: string[];
  errorCode?: string;
  message?: string;
}

export interface SocialTaskStoreOptions {
  now?: () => string;
  persistence?: SocialTaskPersistence;
  /** Oldest batch ids are pruned above this bound. Defaults to 100. */
  maxBatchIds?: number;
  /** Newest errors are kept below this bound. Defaults to 50. */
  maxErrors?: number;
  /** Newest warnings are kept below this bound. Defaults to 50. */
  maxWarnings?: number;
  /** Search-result URLs kept for detail navigation. Defaults to 30. */
  maxDetailUrls?: number;
  /** Tasks kept in memory; the oldest terminal task is pruned first. Defaults to 100. */
  maxTasks?: number;
}

/** Optional durable boundary for the in-memory store. */
export interface SocialTaskPersistence {
  load(): Promise<SocialTaskState[]>;
  save(tasks: readonly SocialTaskState[]): Promise<void>;
}

const SOCIAL_TASK_STATUSES: ReadonlySet<SocialTaskStatus> = new Set([
  'accepted',
  'running',
  'completed',
  'partial',
  'failed',
  'cancelled',
]);

const TERMINAL_STATUSES: ReadonlySet<SocialTaskStatus> = new Set([
  'completed',
  'partial',
  'failed',
  'cancelled',
]);

const ALLOWED_TRANSITIONS: Readonly<Record<SocialTaskStatus, ReadonlySet<SocialTaskStatus>>> = {
  accepted: new Set(['running', 'failed', 'cancelled']),
  running: new Set(['completed', 'partial', 'failed', 'cancelled']),
  completed: new Set(),
  partial: new Set(),
  failed: new Set(),
  cancelled: new Set(),
};

export const SOCIAL_TASK_DEFAULT_MAX_BATCH_IDS = 100;
export const SOCIAL_TASK_DEFAULT_MAX_ERRORS = 50;
export const SOCIAL_TASK_DEFAULT_MAX_WARNINGS = 50;
export const SOCIAL_TASK_DEFAULT_MAX_DETAIL_URLS = 30;
export const SOCIAL_TASK_DEFAULT_MAX_TASKS = 100;

export function isSocialTaskTerminal(status: SocialTaskStatus): boolean {
  return TERMINAL_STATUSES.has(status);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function boundedString(value: string, max: number): string {
  return value.length <= max ? value : value.slice(0, max);
}

function pushBounded<T>(values: readonly T[], value: T, max: number): T[] {
  return [...values, value].slice(-max);
}

function uniqueStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const value of values) {
    if (seen.has(value)) {
      continue;
    }
    seen.add(value);
    unique.push(value);
  }
  return unique;
}

function zeroProgress(): SocialTaskProgress {
  return { posts: 0, comments: 0, pages: 0, batches: 0, details: 0 };
}

function maxCount(left: number, right: number): number {
  return Math.max(left, right);
}

export interface SocialTaskBatchInput {
  batchId: string;
  batchIndex: number;
  records: number;
  comments: number;
  done?: boolean;
  warnings?: readonly string[];
  /** Search-result URLs carried by this batch, in record order. */
  postUrls?: readonly string[];
}

export interface SocialTaskMutation {
  state: SocialTaskState | undefined;
  changed: boolean;
}

/** Thrown when the task store is full of non-terminal tasks. */
export class SocialTaskCapacityError extends Error {
  readonly maxTasks: number;

  constructor(maxTasks: number) {
    super(`social task store is full (${maxTasks} tasks)`);
    this.name = 'SocialTaskCapacityError';
    this.maxTasks = maxTasks;
  }
}

/**
 * In-memory store for dispatched social tasks.
 *
 * All methods are synchronous on purpose: `status(taskId)` must answer from the
 * background event loop without touching IndexedDB. A configured persistence
 * boundary receives serialized snapshots after every mutation and can be
 * flushed explicitly; a failed write never fails a task transition.
 */
export class SocialTaskStore {
  private readonly now: () => string;
  private readonly persistence: SocialTaskPersistence | undefined;
  private readonly maxBatchIds: number;
  private readonly maxErrors: number;
  private readonly maxWarnings: number;
  private readonly maxDetailUrls: number;
  private readonly maxTasks: number;
  private readonly tasks = new Map<string, SocialTaskState>();
  private persistenceQueue: Promise<void> = Promise.resolve();

  constructor(options: SocialTaskStoreOptions = {}) {
    this.now = options.now ?? (() => new Date().toISOString());
    this.persistence = options.persistence;
    this.maxBatchIds = Math.max(1, options.maxBatchIds ?? SOCIAL_TASK_DEFAULT_MAX_BATCH_IDS);
    this.maxErrors = Math.max(1, options.maxErrors ?? SOCIAL_TASK_DEFAULT_MAX_ERRORS);
    this.maxWarnings = Math.max(1, options.maxWarnings ?? SOCIAL_TASK_DEFAULT_MAX_WARNINGS);
    this.maxDetailUrls = Math.max(1, options.maxDetailUrls ?? SOCIAL_TASK_DEFAULT_MAX_DETAIL_URLS);
    this.maxTasks = Math.max(1, options.maxTasks ?? SOCIAL_TASK_DEFAULT_MAX_TASKS);
  }

  /** Loads persisted tasks; invalid entries are skipped instead of trusted. */
  async restore(): Promise<SocialTaskState[]> {
    if (this.persistence === undefined) {
      return this.list();
    }

    let stored: SocialTaskState[];
    try {
      stored = await this.persistence.load();
    } catch {
      return this.list();
    }

    for (const value of stored) {
      const state = this.normalizePersisted(value);
      if (state !== undefined && !this.tasks.has(state.taskId)) {
        this.tasks.set(state.taskId, state);
      }
    }
    return this.list();
  }

  get(taskId: string): SocialTaskState | undefined {
    return this.tasks.get(taskId);
  }

  has(taskId: string): boolean {
    return this.tasks.has(taskId);
  }

  list(): SocialTaskState[] {
    return [...this.tasks.values()];
  }

  /** Inserts a validated task; an existing id is never reset. */
  create(task: SocialCaptureTask): SocialTaskState {
    const existing = this.tasks.get(task.taskId);
    if (existing !== undefined) {
      return existing;
    }

    this.pruneForInsert();
    if (this.tasks.size >= this.maxTasks) {
      // Every slot is still running: reject instead of silently evicting work
      // that still owns tabs, batches and a desktop run.
      throw new SocialTaskCapacityError(this.maxTasks);
    }
    const timestamp = this.now();
    const state: SocialTaskState = {
      taskId: task.taskId,
      task,
      platform: task.platform,
      status: 'accepted',
      createdAt: timestamp,
      updatedAt: timestamp,
      progress: zeroProgress(),
      batchIds: [],
      detailUrls: [],
      searchComplete: false,
      detailsPlanned: 0,
      doneReceived: false,
      errors: [],
      warnings: [],
    };
    this.tasks.set(state.taskId, state);
    this.queuePersist();
    return state;
  }

  /** Applies an allowed lifecycle transition. Terminal states never change. */
  transition(
    taskId: string,
    status: SocialTaskStatus,
    patch: Partial<Omit<SocialTaskState, 'taskId' | 'status' | 'task' | 'platform'>> = {},
  ): SocialTaskMutation {
    return this.mutate(taskId, (current) => {
      if (current.status === status) {
        return null;
      }
      if (!ALLOWED_TRANSITIONS[current.status].has(status)) {
        return null;
      }

      const timestamp = this.now();
      return {
        ...current,
        ...patch,
        taskId,
        status,
        updatedAt: timestamp,
        ...(isSocialTaskTerminal(status) ? { completedAt: timestamp } : {}),
      };
    });
  }

  /** Terminal convenience wrapper; only the first call changes the state. */
  finish(
    taskId: string,
    status: 'completed' | 'partial' | 'failed' | 'cancelled',
    patch: Partial<Omit<SocialTaskState, 'taskId' | 'status' | 'task' | 'platform'>> = {},
  ): SocialTaskMutation {
    return this.transition(taskId, status, patch);
  }

  /**
   * Generic read-modify-write. The mutator returns `null` to leave the state
   * untouched; the returned `changed` flag distinguishes that from a no-op
   * write of the same content.
   */
  mutate(
    taskId: string,
    mutator: (current: SocialTaskState) => SocialTaskState | null,
  ): SocialTaskMutation {
    const current = this.tasks.get(taskId);
    if (current === undefined) {
      return { state: undefined, changed: false };
    }

    const next = mutator(current);
    if (next === null || next === current) {
      return { state: current, changed: false };
    }

    this.tasks.set(taskId, next);
    this.queuePersist();
    return { state: next, changed: true };
  }

  /**
   * Records one accepted content batch.
   *
   * A duplicate batch id is ignored: counts, warnings and the done flag are not
   * applied twice. The returned `added` flag lets the dispatcher decide whether
   * to forward the batch envelope.
   */
  recordBatch(
    taskId: string,
    input: SocialTaskBatchInput,
  ): { state: SocialTaskState | undefined; added: boolean } {
    let added = false;
    const mutation = this.mutate(taskId, (current) => {
      if (isSocialTaskTerminal(current.status) || current.batchIds.includes(input.batchId)) {
        return null;
      }

      added = true;
      const warnings = (input.warnings ?? []).filter(
        (warning) => typeof warning === 'string' && warning.length > 0,
      );
      const postUrls = (input.postUrls ?? []).filter(
        (url) => typeof url === 'string' && url.length > 0,
      );
      const timestamp = this.now();
      return {
        ...current,
        progress: {
          posts: current.progress.posts + Math.max(0, input.records),
          comments: current.progress.comments + Math.max(0, input.comments),
          pages: Math.max(current.progress.pages, Math.max(0, input.batchIndex) + 1),
          batches: current.progress.batches + 1,
          details: current.progress.details,
        },
        batchIds: pushBounded(current.batchIds, input.batchId, this.maxBatchIds),
        detailUrls: this.appendDetailUrls(current.detailUrls, postUrls),
        warnings: this.appendWarnings(current.warnings, warnings),
        doneReceived: current.doneReceived || input.done === true,
        updatedAt: timestamp,
      };
    });

    return { state: mutation.state, added };
  }

  /** Marks the search phase complete without changing counters twice. */
  markSearchComplete(taskId: string): SocialTaskMutation {
    return this.mutate(taskId, (current) => {
      if (current.searchComplete || isSocialTaskTerminal(current.status)) {
        return null;
      }
      return { ...current, searchComplete: true, updatedAt: this.now() };
    });
  }

  /** Records how many detail pages the dispatcher plans to visit. */
  planDetails(taskId: string, planned: number): SocialTaskMutation {
    return this.mutate(taskId, (current) => {
      if (isSocialTaskTerminal(current.status)) {
        return null;
      }
      const detailsPlanned = Math.max(0, Math.trunc(planned));
      if (current.detailsPlanned === detailsPlanned) {
        return null;
      }
      return { ...current, detailsPlanned, updatedAt: this.now() };
    });
  }

  /** Counts one finished detail page, success or failure. */
  recordDetail(taskId: string): SocialTaskMutation {
    return this.mutate(taskId, (current) => {
      if (isSocialTaskTerminal(current.status)) {
        return null;
      }
      return {
        ...current,
        progress: {
          ...current.progress,
          details: Math.min(
            current.detailsPlanned === 0 ? Number.MAX_SAFE_INTEGER : current.detailsPlanned,
            current.progress.details + 1,
          ),
        },
        updatedAt: this.now(),
      };
    });
  }

  /** Adds unique search-result URLs, oldest first, bounded. */
  addDetailUrls(taskId: string, urls: readonly string[]): SocialTaskMutation {
    return this.mutate(taskId, (current) => {
      if (isSocialTaskTerminal(current.status)) {
        return null;
      }
      const next = this.appendDetailUrls(current.detailUrls, urls);
      if (next.length === current.detailUrls.length) {
        return null;
      }
      return { ...current, detailUrls: next, updatedAt: this.now() };
    });
  }

  /** Marks the whole task done (a done batch or a completed content status). */
  markDone(taskId: string): SocialTaskMutation {
    return this.mutate(taskId, (current) => {
      if (current.doneReceived || isSocialTaskTerminal(current.status)) {
        return null;
      }
      return { ...current, doneReceived: true, updatedAt: this.now() };
    });
  }

  /**
   * Merges content-reported progress.
   *
   * Only the page count is taken from the content report. Post/comment counts
   * are derived exclusively from accepted batches: raising them here would
   * make `recordBatch` add the same rows a second time.
   */
  mergeProgress(
    taskId: string,
    progress: Partial<Pick<SocialTaskProgress, 'posts' | 'comments' | 'pages'>>,
  ): SocialTaskMutation {
    return this.mutate(taskId, (current) => {
      if (isSocialTaskTerminal(current.status)) {
        return null;
      }
      const next: SocialTaskProgress = {
        ...current.progress,
        pages: maxCount(current.progress.pages, progress.pages ?? current.progress.pages),
      };
      if (next.pages === current.progress.pages) {
        return null;
      }
      return { ...current, progress: next, updatedAt: this.now() };
    });
  }

  addError(taskId: string, error: { code: string; message: string }): SocialTaskMutation {
    return this.mutate(taskId, (current) => {
      if (isSocialTaskTerminal(current.status)) {
        return null;
      }
      const entry: SocialTaskError = {
        code: boundedString(error.code, 64),
        message: boundedString(error.message, 500),
        at: this.now(),
      };
      return {
        ...current,
        errors: pushBounded(current.errors, entry, this.maxErrors),
        updatedAt: entry.at,
      };
    });
  }

  addWarning(taskId: string, warning: string): SocialTaskMutation {
    return this.mutate(taskId, (current) => {
      if (isSocialTaskTerminal(current.status)) {
        return null;
      }
      return {
        ...current,
        warnings: pushBounded(current.warnings, boundedString(warning, 500), this.maxWarnings),
        updatedAt: this.now(),
      };
    });
  }

  delete(taskId: string): boolean {
    const deleted = this.tasks.delete(taskId);
    if (deleted) {
      this.queuePersist();
    }
    return deleted;
  }

  count(): number {
    return this.tasks.size;
  }

  /** Waits for the latest persistence snapshot; tests and shutdown use this. */
  async flush(): Promise<void> {
    await this.persistenceQueue;
  }

  private appendDetailUrls(current: readonly string[], urls: readonly string[]): string[] {
    const combined = uniqueStrings([...current, ...urls.filter((url) => url.length > 0)]);
    // Keep the earliest URLs: detail navigation runs in search-result order.
    return combined.slice(0, this.maxDetailUrls);
  }

  private appendWarnings(current: readonly string[], warnings: readonly string[]): string[] {
    let next = [...current];
    for (const warning of warnings) {
      next = pushBounded(next, boundedString(warning, 500), this.maxWarnings);
    }
    return next;
  }

  private pruneForInsert(): void {
    if (this.tasks.size < this.maxTasks) {
      return;
    }

    let oldest: SocialTaskState | undefined;
    for (const state of this.tasks.values()) {
      if (!isSocialTaskTerminal(state.status)) {
        continue;
      }
      if (oldest === undefined || state.updatedAt < oldest.updatedAt) {
        oldest = state;
      }
    }
    if (oldest !== undefined) {
      this.tasks.delete(oldest.taskId);
    }
  }

  private queuePersist(): void {
    if (this.persistence === undefined) {
      return;
    }

    const snapshot = this.list();
    this.persistenceQueue = this.persistenceQueue
      .then(() => this.persistence?.save(snapshot))
      .then(() => undefined)
      .catch(() => undefined);
  }

  private normalizePersisted(value: unknown): SocialTaskState | undefined {
    if (!isRecord(value)) {
      return undefined;
    }

    const parsedTask = SocialCaptureTaskSchema.safeParse(value['task']);
    const status = value['status'];
    if (!parsedTask.success || typeof status !== 'string') {
      return undefined;
    }
    if (!SOCIAL_TASK_STATUSES.has(status as SocialTaskStatus)) {
      return undefined;
    }
    const task = parsedTask.data;
    if (value['taskId'] !== task.taskId) {
      return undefined;
    }

    const progress = isRecord(value['progress']) ? value['progress'] : {};
    const errors = Array.isArray(value['errors'])
      ? value['errors'].flatMap((entry): SocialTaskError[] => {
          if (!isRecord(entry)) {
            return [];
          }
          const code = entry['code'];
          const message = entry['message'];
          const at = entry['at'];
          if (typeof code !== 'string' || typeof message !== 'string') {
            return [];
          }
          return [
            {
              code,
              message,
              at: typeof at === 'string' ? at : this.now(),
            },
          ];
        })
      : [];

    const warnings = Array.isArray(value['warnings'])
      ? value['warnings'].filter((entry): entry is string => typeof entry === 'string')
      : [];
    const batchIds = Array.isArray(value['batchIds'])
      ? value['batchIds'].filter((entry): entry is string => typeof entry === 'string')
      : [];
    const detailUrls = Array.isArray(value['detailUrls'])
      ? value['detailUrls'].filter((entry): entry is string => typeof entry === 'string')
      : [];
    const createdAt = typeof value['createdAt'] === 'string' ? value['createdAt'] : this.now();
    const updatedAt = typeof value['updatedAt'] === 'string' ? value['updatedAt'] : createdAt;
    const completedAt = typeof value['completedAt'] === 'string' ? value['completedAt'] : undefined;

    return {
      taskId: task.taskId,
      task,
      platform: task.platform,
      status: status as SocialTaskStatus,
      createdAt,
      updatedAt,
      ...(completedAt === undefined ? {} : { completedAt }),
      progress: {
        posts: typeof progress['posts'] === 'number' ? progress['posts'] : 0,
        comments: typeof progress['comments'] === 'number' ? progress['comments'] : 0,
        pages: typeof progress['pages'] === 'number' ? progress['pages'] : 0,
        batches: typeof progress['batches'] === 'number' ? progress['batches'] : 0,
        details: typeof progress['details'] === 'number' ? progress['details'] : 0,
      },
      batchIds: [...new Set(batchIds)].slice(-this.maxBatchIds),
      detailUrls: [...new Set(detailUrls)].slice(0, this.maxDetailUrls),
      searchComplete: value['searchComplete'] === true,
      detailsPlanned: typeof value['detailsPlanned'] === 'number' ? value['detailsPlanned'] : 0,
      doneReceived: value['doneReceived'] === true,
      errors: errors.slice(-this.maxErrors),
      warnings: warnings.slice(-this.maxWarnings),
      ...(typeof value['errorCode'] === 'string' ? { errorCode: value['errorCode'] } : {}),
      ...(typeof value['message'] === 'string' ? { message: value['message'] } : {}),
    };
  }
}
