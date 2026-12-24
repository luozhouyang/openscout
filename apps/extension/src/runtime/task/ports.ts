import type {
  AuthState,
  CollectAction,
  SocialCaptureTask,
  SocialPlatform,
  SocialPlatformAdapter,
} from '@openscout/contracts';

import type {
  CheckpointRecord,
  ResultRecord,
  TaskProgress,
  TaskRecord,
  TaskStatus,
} from './model.ts';
import type {
  ExecutionCheckpoint,
  ExecutionCheckpointRecord,
  ExtensionExecutionRecord,
  IngestResultBatch,
  ResultBatchInput,
  ResultBatchRecord,
} from './execution-model.ts';

/** Resolves a URL or platform to its social adapter. */
export interface SocialAdapterRegistry {
  forUrl(url: URL): SocialPlatformAdapter | undefined;
  get(platform: SocialPlatform): SocialPlatformAdapter | undefined;
  all(): readonly SocialPlatformAdapter[];
}

export interface MutateResult {
  record: TaskRecord | undefined;
  changed: boolean;
}

export interface ResultInput {
  /** Explicit id, normally the originating envelope id when indexes are absent. */
  resultId?: string | undefined;
  taskId: string;
  platform: string;
  pageUrl: string;
  records: unknown[];
  extractedAt: string;
  pageIndex?: number | undefined;
  chunkIndex?: number | undefined;
  totalChunks?: number | undefined;
  warnings?: string[] | undefined;
  /** Resume cursor produced alongside this chunk. */
  checkpoint?: string | undefined;
  /** Action that produced the records; `reviews` routes them to the review table. */
  action?: CollectAction | undefined;
  /** Page-level login state at extraction time. */
  authState?: AuthState | undefined;
}

export interface IngestResult {
  record: ResultRecord;
  created: boolean;
  task: TaskRecord | undefined;
  recordsCollected: number;
  resultCount: number;
}

/** Persisted task queue port used by the collection task runtime. */
export interface TaskStorePort {
  put(task: TaskRecord): Promise<void>;
  get(taskId: string): Promise<TaskRecord | undefined>;
  list(): Promise<TaskRecord[]>;
  listByStatus(status: TaskStatus): Promise<TaskRecord[]>;
  nextAccepted(): Promise<TaskRecord | undefined>;
  hasHigherPriorityAccepted(task: TaskRecord): Promise<boolean>;
  mutate(
    taskId: string,
    mutator: (current: TaskRecord) => TaskRecord | null,
  ): Promise<MutateResult>;
  update(
    taskId: string,
    patch: Partial<Omit<TaskRecord, 'taskId'>>,
  ): Promise<TaskRecord | undefined>;
  delete(taskId: string): Promise<void>;
  count(): Promise<number>;
  clear(): Promise<void>;
}

export interface ResultStorePort {
  ingest(
    input: ResultInput,
    options?: { receivedAt?: string; fallbackId?: string },
  ): Promise<IngestResult>;
  get(resultId: string): Promise<ResultRecord | undefined>;
  listByTask(taskId: string): Promise<ResultRecord[]>;
  deleteByTask(taskId: string): Promise<void>;
  clear(): Promise<void>;
}

export interface CheckpointStorePort {
  save(checkpoint: CheckpointRecord): Promise<void>;
  get(taskId: string): Promise<CheckpointRecord | undefined>;
  delete(taskId: string): Promise<void>;
  list(): Promise<CheckpointRecord[]>;
  clear(): Promise<void>;
}

/** Versioned per-execution checkpoint persistence (IndexedDB v2). */
export interface ExecutionCheckpointStorePort {
  save(
    executionId: string,
    checkpoint: ExecutionCheckpoint,
    taskId?: string,
  ): Promise<{ record: ExecutionCheckpointRecord; changed: boolean }>;
  get(executionId: string): Promise<ExecutionCheckpointRecord | undefined>;
  listByTask(taskId: string): Promise<ExecutionCheckpointRecord[]>;
  delete(executionId: string): Promise<void>;
  list(): Promise<ExecutionCheckpointRecord[]>;
  clear(): Promise<void>;
}

/** Execution record persistence (IndexedDB v2). */
export interface ExecutionStorePort {
  put(record: ExtensionExecutionRecord): Promise<void>;
  upsert(record: ExtensionExecutionRecord): Promise<ExtensionExecutionRecord>;
  get(executionId: string): Promise<ExtensionExecutionRecord | undefined>;
  latestByTask(taskId: string): Promise<ExtensionExecutionRecord | undefined>;
  listByTask(taskId: string): Promise<ExtensionExecutionRecord[]>;
  listByStatus(status: ExtensionExecutionRecord['status']): Promise<ExtensionExecutionRecord[]>;
  list(): Promise<ExtensionExecutionRecord[]>;
  updateCheckpoint(
    executionId: string,
    checkpoint: ExecutionCheckpoint,
  ): Promise<ExtensionExecutionRecord | undefined>;
  recordBatch(executionId: string, batchId: string): Promise<void>;
  delete(executionId: string): Promise<void>;
  clear(): Promise<void>;
}

/** ResultBatch persistence keyed by `executionId + pageIndex + chunkIndex`. */
export interface ResultBatchStorePort {
  ingest(input: ResultBatchInput, options?: { now?: string }): Promise<IngestResultBatch>;
  get(batchId: string): Promise<ResultBatchRecord | undefined>;
  getByIdempotencyKey(idempotencyKey: string): Promise<ResultBatchRecord | undefined>;
  listByExecution(executionId: string): Promise<ResultBatchRecord[]>;
  listByTask(taskId: string): Promise<ResultBatchRecord[]>;
  acknowledge(
    batchId: string,
    at?: string,
  ): Promise<{ batch: ResultBatchRecord | undefined; changed: boolean }>;
  acknowledgeByBatchOrKey(
    batchId: string,
    idempotencyKey?: string,
    at?: string,
  ): Promise<{ batch: ResultBatchRecord | undefined; changed: boolean }>;
  reject(
    batchId: string,
    rejection: { code: string; message: string; retryable: boolean },
    at?: string,
  ): Promise<{ batch: ResultBatchRecord | undefined; changed: boolean }>;
  listPendingAck(executionId?: string): Promise<ResultBatchRecord[]>;
  pruneAcked(options?: {
    retentionMs?: number;
    now?: string;
    before?: string;
  }): Promise<{ deleted: string[] }>;
  deleteByExecution(executionId: string): Promise<void>;
  clear(): Promise<void>;
}

export interface TaskBatchInput {
  batchId: string;
  batchIndex: number;
  records: number;
  comments: number;
  done?: boolean;
  warnings?: readonly string[];
  /** Search-result URLs carried by this batch, in record order. */
  postUrls?: readonly string[];
}

export interface TaskMutation {
  state: TaskRecord | undefined;
  changed: boolean;
}

/** In-memory task state store port used by the social capture task runtime. */
export interface TaskStateStorePort {
  get(taskId: string): TaskRecord | undefined;
  create(task: SocialCaptureTask): TaskRecord;
  transition(
    taskId: string,
    status: TaskStatus,
    patch?: Partial<Omit<TaskRecord, 'taskId' | 'status' | 'socialTask' | 'platform'>>,
  ): TaskMutation;
  finish(
    taskId: string,
    status: 'completed' | 'partial' | 'failed' | 'cancelled',
    patch?: Partial<Omit<TaskRecord, 'taskId' | 'status' | 'socialTask' | 'platform'>>,
  ): TaskMutation;
  mutate(taskId: string, mutator: (current: TaskRecord) => TaskRecord | null): TaskMutation;
  recordBatch(
    taskId: string,
    input: TaskBatchInput,
  ): { state: TaskRecord | undefined; added: boolean };
  markSearchComplete(taskId: string): TaskMutation;
  planDetails(taskId: string, planned: number): TaskMutation;
  recordDetail(taskId: string): TaskMutation;
  addDetailUrls(taskId: string, urls: readonly string[]): TaskMutation;
  markDone(taskId: string): TaskMutation;
  mergeProgress(
    taskId: string,
    progress: Partial<Pick<TaskProgress, 'posts' | 'comments' | 'pages'>>,
  ): TaskMutation;
  addError(taskId: string, error: { code: string; message: string }): TaskMutation;
  addWarning(taskId: string, warning: string): TaskMutation;
}

/** Browser tab operations the social task runtime needs. */
export interface SocialTaskTabsPort {
  openTaskTab(url: string, options?: { active?: boolean }): Promise<number>;
  waitForContentReady(tabId: number): Promise<unknown>;
  closeTaskTab(tabId: number): Promise<void>;
  sendToTab(tabId: number, message: unknown): Promise<unknown>;
}

export { isTaskTerminal } from './model.ts';

/** Thrown when the task store is full of non-terminal tasks. */
export class TaskCapacityError extends Error {
  readonly maxTasks: number;

  constructor(maxTasks: number) {
    super(`task store is full (${maxTasks} tasks)`);
    this.name = 'TaskCapacityError';
    this.maxTasks = maxTasks;
  }
}
