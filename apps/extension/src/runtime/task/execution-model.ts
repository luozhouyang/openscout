import type { AuthState } from '@openscout/contracts';

import { isDoneCheckpoint, parsePageCheckpoint } from './checkpoints.ts';
import type { CheckpointRecord, ResultRecord, TaskKind, TaskRecord, TaskStatus } from './model.ts';

/** Lifecycle status owned by the extension for one execution attempt. */
export type ExtensionExecutionStatus =
  | 'accepted'
  | 'running'
  | 'paused'
  | 'partial'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type ExecutionType = 'extension' | 'local';

export type ExecutionTaskKind = 'collection' | 'quick' | 'session' | 'social';

/** Versioned, sequence-ordered resume point for one execution. */
export interface ExecutionCheckpoint {
  /** Checkpoint format/collector contract version. */
  version: number;
  /** Monotonic sequence within a checkpoint version. */
  sequence: number;
  currentPage?: number | undefined;
  currentCursor?: string | undefined;
  currentUrl?: string | undefined;
  collectedCount: number;
  lastSuccessfulPage?: number | undefined;
  collectorState?: Record<string, unknown> | undefined;
  updatedAt: string;
}

/** Stored checkpoint row; keyed by its execution id in `execution_checkpoints`. */
export interface ExecutionCheckpointRecord extends ExecutionCheckpoint {
  executionId: string;
  taskId: string;
}

export interface ExtensionExecutionRecord {
  executionId: string;
  taskId: string;
  attemptId: string;
  executionType: ExecutionType;
  taskKind?: ExecutionTaskKind | undefined;
  platform: string;
  collectorType: string;
  status: ExtensionExecutionStatus;
  sessionId: string;
  tabId?: number | undefined;
  input: Record<string, unknown>;
  config: Record<string, unknown>;
  localOnly?: boolean | undefined;
  checkpoint?: ExecutionCheckpoint | undefined;
  checkpointVersion?: number | undefined;
  resultBatchIds: string[];
  createdAt: string;
  updatedAt: string;
  startedAt?: string | undefined;
  completedAt?: string | undefined;
  errorCode?: string | undefined;
  errorMessage?: string | undefined;
  /** True when a migrated legacy row could not be mapped without review. */
  needsReview?: boolean | undefined;
  reviewReasons?: string[] | undefined;
}

export type ResultBatchAckStatus = 'accepted' | 'already_received';

export interface ResultBatchAck {
  batchId: string;
  idempotencyKey: string;
  status: ResultBatchAckStatus;
  receivedAt: string;
}

export interface ResultBatchDiagnostic {
  batchId: string;
  idempotencyKey: string;
  reason: string;
  receivedAt: string;
  /** Stable reject code when the diagnostic came from `result.batch.reject`. */
  code?: string | undefined;
  /** False when the desktop rejected the batch permanently. */
  retryable?: boolean | undefined;
}

export interface ResultBatchRecord {
  batchId: string;
  /** `executionId + pageIndex + chunkIndex`. */
  idempotencyKey: string;
  taskId: string;
  attemptId: string;
  executionId: string;
  platform: string;
  collectorType: string;
  action?: string | undefined;
  /** Normalized page index; never undefined/NULL. */
  pageIndex: number;
  chunkIndex: number;
  totalChunks?: number | undefined;
  isFinal?: boolean | undefined;
  pageUrl?: string | undefined;
  extractedAt?: string | undefined;
  collectedAt?: string | undefined;
  authState?: AuthState | undefined;
  warnings?: string[] | undefined;
  schemaVersion: number;
  recordCount: number;
  payloadBytes?: number | undefined;
  records: unknown[];
  nextCheckpoint?: Record<string, unknown> | undefined;
  /** Legacy v1 cursor string retained when mapped from a result row. */
  legacyCheckpoint?: string | undefined;
  /** Legacy v1 result id retained when mapped from a result row. */
  legacyResultId?: string | undefined;
  createdAt: string;
  receivedAt?: string | undefined;
  deliveredAt?: string | undefined;
  ackedAt?: string | undefined;
  diagnostics?: ResultBatchDiagnostic[] | undefined;
  /** Set by a v2 `result.batch.reject`; never moves `ackedAt` backwards. */
  rejectedAt?: string | undefined;
  lastRejectCode?: string | undefined;
  lastRejectMessage?: string | undefined;
  rejectCount?: number | undefined;
}

export interface ResultBatchInput {
  batchId?: string | undefined;
  taskId: string;
  attemptId?: string | undefined;
  executionId: string;
  platform: string;
  collectorType?: string | undefined;
  action?: string | undefined;
  pageIndex?: number | undefined;
  chunkIndex?: number | undefined;
  totalChunks?: number | undefined;
  isFinal?: boolean | undefined;
  pageUrl?: string | undefined;
  extractedAt?: string | undefined;
  collectedAt?: string | undefined;
  authState?: AuthState | undefined;
  warnings?: string[] | undefined;
  schemaVersion?: number | undefined;
  payloadBytes?: number | undefined;
  records: unknown[];
  nextCheckpoint?: Record<string, unknown> | string | undefined;
  legacyResultId?: string | undefined;
  createdAt?: string | undefined;
  receivedAt?: string | undefined;
  deliveredAt?: string | undefined;
  ackedAt?: string | undefined;
}

export interface IngestResultBatch {
  batch: ResultBatchRecord;
  created: boolean;
  ack: ResultBatchAck;
  /** Set when the same idempotency key arrived under a different batch id. */
  conflict?: { batchId: string; idempotencyKey: string } | undefined;
}

export interface MigrationFailure {
  source: 'tasks' | 'checkpoints' | 'results' | 'migration';
  id: string;
  reason: string;
}

export interface MigrationStateRecord {
  key: string;
  version: number;
  phase: 'pending' | 'running' | 'completed' | 'failed';
  startedAt?: string | undefined;
  updatedAt: string;
  completedAt?: string | undefined;
  lastRunAt?: string | undefined;
  failures: MigrationFailure[];
  needsReview: string[];
  migratedTasks: number;
  migratedCheckpoints: number;
  migratedResults: number;
  legacyReadOnly: boolean;
}

export const MIGRATION_STATE_KEY = 'indexeddb-v2';
export const DEFAULT_ATTEMPT_ID = 'local';
export const DEFAULT_RESULT_BATCH_SCHEMA_VERSION = 1;
export const DEFAULT_EXECUTION_CHECKPOINT_VERSION = 1;

const EXECUTION_STATUS_BY_VALUE: Readonly<Record<string, true>> = {
  accepted: true,
  running: true,
  paused: true,
  partial: true,
  completed: true,
  failed: true,
  cancelled: true,
};

/**
 * Preserves the legacy `taskId::platform` parse while new ids never invent it.
 *
 * Scheduled desktop tasks historically used `<researchTaskId>::<platform>`.
 * Reading them still yields the base task id and platform; execution ids use
 * `deriveExecutionId` instead.
 */
export function parseLegacyTaskId(raw: string): {
  taskId: string;
  platform?: string | undefined;
} {
  const separator = raw.lastIndexOf('::');
  if (separator <= 0 || separator === raw.length - 2) {
    return { taskId: raw };
  }
  const platform = raw.slice(separator + 2);
  if (platform.length === 0) {
    return { taskId: raw };
  }
  return { taskId: raw.slice(0, separator), platform };
}

/**
 * Builds a stable execution id for a v1 task/attempt pair.
 *
 * Deliberately not `taskId::platform`: the same task may run on several
 * platforms across attempts, and platform is execution context, not identity.
 */
export function deriveExecutionId(taskId: string, attemptId?: string): string {
  const attempt = attemptId !== undefined && attemptId.length > 0 ? attemptId : DEFAULT_ATTEMPT_ID;
  return `execution:${encodeURIComponent(taskId)}:${encodeURIComponent(attempt)}`;
}

/** Normalizes missing/negative/non-finite page or chunk indexes to safe ints. */
export function normalizeChunkIndex(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.trunc(value));
}

export function resultBatchIdempotencyKey(
  executionId: string,
  pageIndex: number | undefined = 0,
  chunkIndex: number | undefined = 0,
): string {
  return `${executionId}:${normalizeChunkIndex(pageIndex)}:${normalizeChunkIndex(chunkIndex)}`;
}

export function deriveResultBatchId(
  executionId: string,
  pageIndex: number | undefined = 0,
  chunkIndex: number | undefined = 0,
): string {
  return `batch:${resultBatchIdempotencyKey(executionId, pageIndex, chunkIndex)}`;
}

export function mapTaskKindToExecutionTaskKind(kind: TaskKind | undefined): ExecutionTaskKind {
  switch (kind) {
    case 'quick':
      return 'quick';
    case 'session':
      return 'session';
    case 'social':
      return 'social';
    case 'task':
    case undefined:
      return 'collection';
  }
}

export function executionTypeForTask(task: Pick<TaskRecord, 'kind' | 'localOnly'>): ExecutionType {
  if (task.localOnly === true) {
    return 'local';
  }
  return task.kind === 'quick' || task.kind === 'session' || task.kind === 'social'
    ? 'local'
    : 'extension';
}

function normalizeStatus(status: TaskStatus | string | undefined): {
  status: ExtensionExecutionStatus;
  valid: boolean;
} {
  if (status !== undefined && EXECUTION_STATUS_BY_VALUE[status] === true) {
    return { status: status as ExtensionExecutionStatus, valid: true };
  }
  return { status: 'failed', valid: false };
}

function collectLegacyConfig(task: TaskRecord): Record<string, unknown> {
  const config: Record<string, unknown> = {};
  if (task.marketId !== undefined) config['marketId'] = task.marketId;
  if (task.expectedCurrency !== undefined) config['expectedCurrency'] = task.expectedCurrency;
  if (task.maxItems !== undefined) config['maxItems'] = task.maxItems;
  if (task.maxPages !== undefined) config['maxPages'] = task.maxPages;
  if (task.expectedAuthState !== undefined) {
    config['expectedAuthState'] = task.expectedAuthState;
  }
  if (task.authState !== undefined) config['authState'] = task.authState;
  if (task.scheduleId !== undefined) config['scheduleId'] = task.scheduleId;
  if (task.localOnly !== undefined) config['localOnly'] = task.localOnly;
  if (task.batchIds.length > 0) config['batchIds'] = [...task.batchIds];
  if (task.ackedBatchIndexes !== undefined) {
    config['ackedBatchIndexes'] = [...task.ackedBatchIndexes];
  }
  if (task.doneAcked !== undefined) config['doneAcked'] = task.doneAcked;
  if (task.resultCount !== undefined) config['resultCount'] = task.resultCount;
  if (task.kind !== undefined) config['kind'] = task.kind;
  return config;
}

function collectLegacyInput(task: TaskRecord): Record<string, unknown> {
  const input: Record<string, unknown> = {};
  if (task.url !== undefined) input['url'] = task.url;
  if (task.query !== undefined) input['query'] = task.query;
  if (task.action !== undefined) input['action'] = task.action;
  if (task.platform !== undefined) input['platform'] = task.platform;
  if (task.socialTask !== undefined) input['socialTask'] = task.socialTask;
  if (task.quickRequest !== undefined) input['quickRequest'] = task.quickRequest;
  if (task.sourceTabId !== undefined) input['sourceTabId'] = task.sourceTabId;
  if (task.title !== undefined) input['title'] = task.title;
  if (task.targetKind !== undefined) input['targetKind'] = task.targetKind;
  return input;
}

function checkpointContentMatches(left: ExecutionCheckpoint, right: ExecutionCheckpoint): boolean {
  return (
    left.currentPage === right.currentPage &&
    left.currentCursor === right.currentCursor &&
    left.currentUrl === right.currentUrl &&
    left.collectedCount === right.collectedCount &&
    left.lastSuccessfulPage === right.lastSuccessfulPage
  );
}

/**
 * Maps the legacy `TaskRecord.checkpoint` cursor into a versioned checkpoint.
 *
 * Existing checkpoints win when the legacy cursor did not move so repeated
 * syncs do not inflate the sequence.
 */
export function executionCheckpointFromLegacyTask(
  task: TaskRecord,
  existing?: ExecutionCheckpoint,
  versionOverride?: number,
): ExecutionCheckpoint | undefined {
  if (task.checkpoint === undefined) {
    return existing;
  }

  const cursor = task.checkpoint;
  const page = parsePageCheckpoint(cursor);
  const done = isDoneCheckpoint(cursor);
  const collectedCount = task.recordsCollected;
  const currentPage = page ?? existing?.currentPage;
  const lastSuccessfulPage = done
    ? (page ?? existing?.lastSuccessfulPage)
    : page !== undefined && page > 0
      ? page - 1
      : existing?.lastSuccessfulPage;
  const candidate: ExecutionCheckpoint = {
    version: existing?.version ?? versionOverride ?? DEFAULT_EXECUTION_CHECKPOINT_VERSION,
    sequence: existing?.sequence ?? 0,
    ...(currentPage === undefined ? {} : { currentPage }),
    currentCursor: cursor,
    ...(task.url !== undefined
      ? { currentUrl: task.url }
      : existing?.currentUrl !== undefined
        ? { currentUrl: existing.currentUrl }
        : {}),
    collectedCount,
    ...(lastSuccessfulPage === undefined ? {} : { lastSuccessfulPage }),
    ...(existing?.collectorState === undefined ? {} : { collectorState: existing.collectorState }),
    updatedAt: task.updatedAt,
  };

  if (existing !== undefined && checkpointContentMatches(existing, candidate)) {
    return existing;
  }

  const sequence =
    existing === undefined
      ? Math.max(page ?? 0, collectedCount)
      : Math.max(existing.sequence + 1, page ?? 0);
  return {
    ...candidate,
    sequence,
  };
}

/** Maps a stored legacy `CheckpointRecord` into a versioned checkpoint. */
export function executionCheckpointFromLegacyRecord(
  record: CheckpointRecord,
  task?: TaskRecord,
  existing?: ExecutionCheckpoint,
): ExecutionCheckpoint {
  const cursor = record.cursor ?? task?.checkpoint;
  const page = record.pageIndex ?? parsePageCheckpoint(cursor);
  const done = isDoneCheckpoint(cursor);
  const collectedCount = task?.recordsCollected ?? existing?.collectedCount ?? 0;
  const collectorState =
    typeof record.data === 'object' && record.data !== null && !Array.isArray(record.data)
      ? (record.data as Record<string, unknown>)
      : existing?.collectorState;
  const currentPage = page ?? existing?.currentPage;
  const lastSuccessfulPage = done
    ? (page ?? existing?.lastSuccessfulPage)
    : page !== undefined && page > 0
      ? page - 1
      : existing?.lastSuccessfulPage;
  const candidate: ExecutionCheckpoint = {
    version: existing?.version ?? DEFAULT_EXECUTION_CHECKPOINT_VERSION,
    sequence: existing?.sequence ?? 0,
    ...(currentPage === undefined ? {} : { currentPage }),
    ...(cursor === undefined ? {} : { currentCursor: cursor }),
    ...(record.url !== undefined
      ? { currentUrl: record.url }
      : task?.url !== undefined
        ? { currentUrl: task.url }
        : existing?.currentUrl !== undefined
          ? { currentUrl: existing.currentUrl }
          : {}),
    collectedCount,
    ...(lastSuccessfulPage === undefined ? {} : { lastSuccessfulPage }),
    ...(collectorState === undefined ? {} : { collectorState }),
    updatedAt: record.updatedAt,
  };

  if (existing !== undefined && checkpointContentMatches(existing, candidate)) {
    return { ...existing, updatedAt: record.updatedAt };
  }

  const sequence =
    existing === undefined
      ? Math.max(page ?? 0, collectedCount)
      : Math.max(existing.sequence + 1, page ?? 0);
  return { ...candidate, sequence };
}

export interface MapLegacyTaskOptions {
  existing?: ExtensionExecutionRecord | undefined;
  executionId?: string | undefined;
  attemptId?: string | undefined;
  collectorType?: string | undefined;
  sessionId?: string | undefined;
  tabId?: number | undefined;
  input?: Record<string, unknown> | undefined;
  config?: Record<string, unknown> | undefined;
  checkpoint?: ExecutionCheckpoint | undefined;
}

/**
 * Converts a v1 `TaskRecord` into an execution record while retaining legacy
 * fields (`taskKind`, `localOnly`, `batchIds`, `ackedBatchIndexes`, etc.).
 */
export function executionFromTask(
  task: TaskRecord,
  options: MapLegacyTaskOptions = {},
): ExtensionExecutionRecord {
  const legacy = parseLegacyTaskId(task.taskId);
  const attemptId = options.attemptId ?? task.attemptId ?? DEFAULT_ATTEMPT_ID;
  const executionId =
    options.executionId ?? deriveExecutionId(task.taskId, task.attemptId ?? attemptId);
  const status = normalizeStatus(task.status);
  const taskKind = mapTaskKindToExecutionTaskKind(task.kind);
  const platform = task.platform ?? legacy.platform ?? 'unknown';
  const collectorType =
    options.collectorType ?? task.action ?? (taskKind === 'collection' ? 'collection' : taskKind);
  const existing = options.existing;
  const reviewReasons: string[] = [];
  if (task.taskId.length === 0) reviewReasons.push('missing taskId');
  if (platform === 'unknown') reviewReasons.push('missing platform');
  if (!status.valid) reviewReasons.push(`unrecognized status: ${String(task.status)}`);
  if (EXECUTION_STATUS_BY_VALUE[task.status] !== true) {
    reviewReasons.push('status needs review');
  }

  const legacyCheckpointVersionValue = (task as unknown as Record<string, unknown>)[
    'checkpointVersion'
  ];
  const legacyCheckpointVersion =
    typeof legacyCheckpointVersionValue === 'number' &&
    Number.isFinite(legacyCheckpointVersionValue) &&
    legacyCheckpointVersionValue >= 1
      ? Math.trunc(legacyCheckpointVersionValue)
      : undefined;
  const checkpoint =
    options.checkpoint ??
    (existing?.checkpoint !== undefined
      ? (executionCheckpointFromLegacyTask(task, existing.checkpoint, legacyCheckpointVersion) ??
        existing.checkpoint)
      : executionCheckpointFromLegacyTask(task, undefined, legacyCheckpointVersion));
  const batchIds = [...new Set([...(existing?.resultBatchIds ?? []), ...(task.batchIds ?? [])])];
  const input = options.input ?? collectLegacyInput(task);
  const config = options.config ?? {
    ...existing?.config,
    ...collectLegacyConfig(task),
  };
  const startedAt =
    existing?.startedAt ??
    (task.status !== 'accepted'
      ? (task.acceptedAt ?? task.createdAt ?? task.updatedAt)
      : undefined);
  const isTerminal = ['completed', 'partial', 'failed', 'cancelled'].includes(task.status);
  const completedAt =
    existing?.completedAt ?? task.completedAt ?? (isTerminal ? task.updatedAt : undefined);
  const needsReview = existing?.needsReview === true || reviewReasons.length > 0;
  const reasons = [...new Set([...(existing?.reviewReasons ?? []), ...reviewReasons])];

  const record: ExtensionExecutionRecord = {
    executionId,
    taskId: task.taskId,
    attemptId,
    executionType: executionTypeForTask(task),
    taskKind,
    platform,
    collectorType,
    status: status.status,
    sessionId: options.sessionId ?? (task.kind === 'session' ? task.taskId : ''),
    ...(options.tabId !== undefined
      ? { tabId: options.tabId }
      : task.sourceTabId !== undefined
        ? { tabId: task.sourceTabId }
        : existing?.tabId !== undefined
          ? { tabId: existing.tabId }
          : {}),
    input,
    config,
    ...(task.localOnly !== undefined
      ? { localOnly: task.localOnly }
      : existing?.localOnly !== undefined
        ? { localOnly: existing.localOnly }
        : {}),
    ...(checkpoint === undefined ? {} : { checkpoint }),
    ...(checkpoint !== undefined
      ? { checkpointVersion: checkpoint.version }
      : existing?.checkpointVersion !== undefined
        ? { checkpointVersion: existing.checkpointVersion }
        : legacyCheckpointVersion !== undefined
          ? { checkpointVersion: legacyCheckpointVersion }
          : {}),
    resultBatchIds: batchIds,
    createdAt: existing?.createdAt ?? task.createdAt ?? task.acceptedAt ?? task.updatedAt,
    updatedAt: task.updatedAt,
    ...(startedAt === undefined ? {} : { startedAt }),
    ...(completedAt === undefined ? {} : { completedAt }),
    ...(task.errorCode === undefined
      ? existing?.errorCode === undefined
        ? {}
        : { errorCode: existing.errorCode }
      : { errorCode: task.errorCode }),
    ...(task.error === undefined
      ? existing?.errorMessage === undefined
        ? {}
        : { errorMessage: existing.errorMessage }
      : { errorMessage: task.error }),
    ...(needsReview ? { needsReview: true } : {}),
    ...(reasons.length > 0 ? { reviewReasons: reasons } : {}),
  };
  return record;
}

export interface MapLegacyResultOptions {
  executionId: string;
  attemptId?: string | undefined;
  collectorType?: string | undefined;
}

/** Maps a v1 `ResultRecord` into a v2 result batch input, preserving ACKs. */
export function resultBatchFromLegacyResult(
  result: ResultRecord,
  options: MapLegacyResultOptions,
): ResultBatchInput {
  const pageIndex = normalizeChunkIndex(result.pageIndex);
  const chunkIndex = normalizeChunkIndex(result.chunkIndex);
  const attemptId = options.attemptId ?? DEFAULT_ATTEMPT_ID;
  const collectorType = options.collectorType ?? result.action ?? 'collection';
  return {
    batchId: result.resultId,
    legacyResultId: result.resultId,
    taskId: result.taskId,
    attemptId,
    executionId: options.executionId,
    platform: result.platform,
    collectorType,
    ...(result.action === undefined ? {} : { action: result.action }),
    pageIndex,
    chunkIndex,
    pageUrl: result.pageUrl,
    extractedAt: result.extractedAt,
    ...(result.authState === undefined ? {} : { authState: result.authState }),
    warnings: [...result.warnings],
    schemaVersion: DEFAULT_RESULT_BATCH_SCHEMA_VERSION,
    records: [...result.records],
    ...(result.nextCheckpoint === undefined
      ? {}
      : {
          nextCheckpoint: { cursor: result.nextCheckpoint },
        }),
    createdAt: result.receivedAt,
    receivedAt: result.receivedAt,
    ...(result.deliveredAt === undefined
      ? {}
      : { deliveredAt: result.deliveredAt, ackedAt: result.deliveredAt }),
  };
}

/** Strips storage-only keys so execution rows never duplicate checkpoint metadata. */
export function checkpointCore(
  checkpoint: ExecutionCheckpoint | ExecutionCheckpointRecord | undefined,
): ExecutionCheckpoint | undefined {
  if (checkpoint === undefined) {
    return undefined;
  }
  return normalizeExecutionCheckpoint({
    version: checkpoint.version,
    sequence: checkpoint.sequence,
    ...(checkpoint.currentPage === undefined ? {} : { currentPage: checkpoint.currentPage }),
    ...(checkpoint.currentCursor === undefined ? {} : { currentCursor: checkpoint.currentCursor }),
    ...(checkpoint.currentUrl === undefined ? {} : { currentUrl: checkpoint.currentUrl }),
    collectedCount: checkpoint.collectedCount,
    ...(checkpoint.lastSuccessfulPage === undefined
      ? {}
      : { lastSuccessfulPage: checkpoint.lastSuccessfulPage }),
    ...(checkpoint.collectorState === undefined
      ? {}
      : { collectorState: checkpoint.collectorState }),
    updatedAt: checkpoint.updatedAt,
  });
}

/** Normalizes numeric checkpoint fields at the storage boundary. */
export function normalizeExecutionCheckpoint(checkpoint: ExecutionCheckpoint): ExecutionCheckpoint {
  const version = Number.isFinite(checkpoint.version)
    ? Math.max(1, Math.trunc(checkpoint.version))
    : DEFAULT_EXECUTION_CHECKPOINT_VERSION;
  const sequence = Number.isFinite(checkpoint.sequence)
    ? Math.max(0, Math.trunc(checkpoint.sequence))
    : 0;
  const collectedCount = Number.isFinite(checkpoint.collectedCount)
    ? Math.max(0, Math.trunc(checkpoint.collectedCount))
    : 0;
  return {
    version,
    sequence,
    ...(checkpoint.currentPage === undefined ? {} : { currentPage: checkpoint.currentPage }),
    ...(checkpoint.currentCursor === undefined ? {} : { currentCursor: checkpoint.currentCursor }),
    ...(checkpoint.currentUrl === undefined ? {} : { currentUrl: checkpoint.currentUrl }),
    collectedCount,
    ...(checkpoint.lastSuccessfulPage === undefined
      ? {}
      : { lastSuccessfulPage: checkpoint.lastSuccessfulPage }),
    ...(checkpoint.collectorState === undefined
      ? {}
      : { collectorState: checkpoint.collectorState }),
    updatedAt: checkpoint.updatedAt,
  };
}

/** Compares checkpoint freshness: version first, then sequence. */
export function compareExecutionCheckpoints(
  left: Pick<ExecutionCheckpoint, 'version' | 'sequence'>,
  right: Pick<ExecutionCheckpoint, 'version' | 'sequence'>,
): number {
  if (left.version !== right.version) {
    return left.version - right.version;
  }
  return left.sequence - right.sequence;
}

export interface MergeCheckpointOutcome {
  checkpoint: ExecutionCheckpoint;
  changed: boolean;
}

/**
 * Monotonic checkpoint merge. A stale or equal version/sequence never wins;
 * a newer checkpoint keeps fields it does not override.
 */
export function mergeExecutionCheckpoint(
  current: ExecutionCheckpoint | undefined,
  incoming: ExecutionCheckpoint,
): MergeCheckpointOutcome {
  if (current === undefined) {
    return { checkpoint: incoming, changed: true };
  }
  if (compareExecutionCheckpoints(incoming, current) <= 0) {
    return { checkpoint: current, changed: false };
  }
  const merged: ExecutionCheckpoint = {
    ...current,
    ...incoming,
    version: incoming.version,
    sequence: incoming.sequence,
    collectedCount: Math.max(current.collectedCount, incoming.collectedCount),
    updatedAt: incoming.updatedAt,
  };
  return { checkpoint: merged, changed: true };
}

export { isDoneCheckpoint };
