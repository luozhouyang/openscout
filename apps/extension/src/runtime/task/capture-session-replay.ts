import {
  COLLECT_PLATFORMS,
  QuickRecordSchema,
  type CollectPlatform,
  type SessionCollectAckPayload,
  type SessionCollectPayload,
} from '@product-scout/contracts';

import type { ResultRecord, TaskRecord, TaskStatus } from '../../host/storage/db.ts';
import type { ResultStore } from '../../host/storage/result-store.ts';
import type { TaskStore } from '../../host/storage/task-store.ts';

/** Hard cap from the session envelope contract. */
export const MAX_SESSION_BATCH_RECORDS = 100;
/** Consecutive non-rate-limit failures of one batch before replay pauses. */
export const MAX_SESSION_BATCH_ATTEMPTS = 8;
/** Fully synced sessions are kept this long for history before pruning. */
export const SESSION_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
/** Envelopes sent by one replay pass; the background schedules the next pass. */
export const SESSION_REPLAY_PASS_LIMIT = 10;

const PLATFORM_SET: ReadonlySet<string> = new Set(COLLECT_PLATFORMS);
const TERMINAL_STATUSES: ReadonlySet<TaskStatus> = new Set(['completed', 'failed', 'cancelled']);

export function sessionPlatform(value: string | undefined): CollectPlatform | undefined {
  return typeof value === 'string' && PLATFORM_SET.has(value)
    ? (value as CollectPlatform)
    : undefined;
}

function orderedResults(results: readonly ResultRecord[]): ResultRecord[] {
  return [...results].sort((left, right) => {
    const pageOrder = (left.pageIndex ?? 0) - (right.pageIndex ?? 0);
    if (pageOrder !== 0) {
      return pageOrder;
    }
    const chunkOrder = (left.chunkIndex ?? 0) - (right.chunkIndex ?? 0);
    return chunkOrder === 0 ? left.resultId.localeCompare(right.resultId) : chunkOrder;
  });
}

function lastBatchIndex(results: readonly ResultRecord[]): number {
  return results.reduce((max, row) => Math.max(max, row.pageIndex ?? 0), -1);
}

export function isSessionTerminal(task: Pick<TaskRecord, 'status'>): boolean {
  return TERMINAL_STATUSES.has(task.status);
}

/** Batch indexes acknowledged out of order above the contiguous prefix. */
function acknowledgedHoles(task: TaskRecord): Set<number> {
  return new Set(task.ackedBatchIndexes ?? []);
}

/**
 * True when the desktop accepted a batch, either inside the contiguous prefix
 * or as an out-of-order hole. The done marker is deliberately not covered.
 */
export function isBatchAcknowledged(task: TaskRecord, batchIndex: number): boolean {
  return batchIndex <= (task.syncedBatchIndex ?? -1) || acknowledgedHoles(task).has(batchIndex);
}

function acknowledgeBatch(
  task: TaskRecord,
  batchIndex: number,
): Pick<TaskRecord, 'syncedBatchIndex' | 'ackedBatchIndexes'> {
  const prefix = task.syncedBatchIndex ?? -1;
  const holes = acknowledgedHoles(task);
  holes.add(batchIndex);

  let next = prefix;
  while (holes.has(next + 1)) {
    holes.delete(next + 1);
    next += 1;
  }
  for (const value of holes) {
    if (value <= next) {
      holes.delete(value);
    }
  }

  return {
    syncedBatchIndex: next,
    ackedBatchIndexes: [...holes].sort((left, right) => left - right),
  };
}

function withAuthState(
  authState: TaskRecord['authState'],
): { authState: NonNullable<TaskRecord['authState']> } | Record<string, never> {
  return authState === undefined ? {} : { authState };
}

/** Stable done-marker index; persisted on the task before the marker is sent. */
export function resolveDoneBatchIndex(
  task: TaskRecord,
  taskResults: readonly ResultRecord[],
): number | undefined {
  if (task.doneBatchIndex !== undefined) {
    return task.doneBatchIndex;
  }
  return isSessionTerminal(task) ? lastBatchIndex(orderedResults(taskResults)) + 1 : undefined;
}

/**
 * Builds the empty, `done: true` marker that closes a session.
 *
 * Its index is one past the highest persisted data batch. A done
 * acknowledgement is tracked separately and never covers missing data batches;
 * the desktop accepts late data batches after the marker.
 */
export function sessionDonePayload(
  task: TaskRecord,
  taskResults: readonly ResultRecord[],
  now: () => string,
): SessionCollectPayload | undefined {
  if (task.doneAcked === true || !isSessionTerminal(task)) {
    return undefined;
  }

  const platform = sessionPlatform(task.platform);
  const pageUrl = task.url;
  const batchIndex = resolveDoneBatchIndex(task, taskResults);
  if (platform === undefined || pageUrl === undefined || pageUrl.length === 0) {
    return undefined;
  }
  if (batchIndex === undefined) {
    return undefined;
  }

  return {
    sessionId: task.taskId,
    platform,
    ...(task.query === undefined ? {} : { query: task.query }),
    pageUrl,
    batchIndex,
    records: [],
    extractedAt: now(),
    ...withAuthState(task.authState),
    warnings: [],
    completeness: 1,
    done: true,
  };
}

/**
 * Returns every persisted batch the desktop has not acknowledged, ascending.
 *
 * Acknowledgement is per batch: an out-of-order ack for a later batch never
 * hides a lower hole. A terminal session appends its done marker while that
 * marker is still unacknowledged, independently of the data batches.
 */
export function pendingSessionBatches(
  task: TaskRecord,
  taskResults: readonly ResultRecord[],
  now: () => string,
): SessionCollectPayload[] {
  if (task.kind !== 'session') {
    return [];
  }

  const platform = sessionPlatform(task.platform);
  if (platform === undefined) {
    return [];
  }

  const ordered = orderedResults(taskResults);
  const batches: SessionCollectPayload[] = [];

  for (const row of ordered) {
    const batchIndex = row.pageIndex ?? 0;
    if (isBatchAcknowledged(task, batchIndex)) {
      continue;
    }
    // Rows predating record validation are skipped instead of being sent as
    // an envelope the desktop would reject for the whole session.
    const parsedRecords = QuickRecordSchema.array()
      .max(MAX_SESSION_BATCH_RECORDS)
      .safeParse(row.records);
    if (!parsedRecords.success) {
      continue;
    }
    batches.push({
      sessionId: task.taskId,
      platform,
      ...(task.query === undefined ? {} : { query: task.query }),
      pageUrl: row.pageUrl,
      batchIndex,
      records: parsedRecords.data,
      extractedAt: row.extractedAt,
      ...withAuthState(row.authState ?? task.authState),
      warnings: row.warnings,
      completeness: 1,
      done: false,
    });
  }

  const done = sessionDonePayload(task, ordered, now);
  if (done !== undefined) {
    batches.push(done);
  }

  return batches;
}

function attemptKey(batchIndex: number): string {
  return String(batchIndex);
}

function pauseForBatch(task: TaskRecord, batchIndex: number): TaskRecord {
  return {
    ...task,
    batchAttempts: {
      ...task.batchAttempts,
      [attemptKey(batchIndex)]: MAX_SESSION_BATCH_ATTEMPTS,
    },
    syncPaused: true,
    syncPausedBatchIndex: batchIndex,
  };
}

/**
 * Applies one desktop acknowledgement to a session task.
 *
 * Accepted data batches advance the contiguous prefix (or fill a hole);
 * accepted done markers set `doneAcked` only. Rate-limit rejections are
 * temporary and never consume the per-batch failure budget. Repeated failures
 * of the same batch (or a non-retryable rejection) pause replay until the user
 * explicitly retries.
 */
export async function applySessionAck(
  store: TaskStore,
  ack: SessionCollectAckPayload,
  now: () => string,
): Promise<TaskRecord | undefined> {
  const result = await store.mutate(ack.sessionId, (current) => {
    if (current.kind !== 'session') {
      return null;
    }

    const isDoneAck = current.doneBatchIndex === ack.batchIndex;

    if (ack.status === 'accepted') {
      if (isDoneAck) {
        if (current.doneAcked === true && current.ackErrorCode === undefined) {
          return null;
        }
        const attempts = { ...current.batchAttempts };
        delete attempts[attemptKey(ack.batchIndex)];
        return {
          ...current,
          doneAcked: true,
          batchAttempts: attempts,
          ackErrorCode: undefined,
          ackMessage: undefined,
          updatedAt: now(),
        };
      }

      const attempts = { ...current.batchAttempts };
      delete attempts[attemptKey(ack.batchIndex)];
      const clearedPause =
        current.syncPaused === true && current.syncPausedBatchIndex === ack.batchIndex;
      return {
        ...current,
        ...acknowledgeBatch(current, ack.batchIndex),
        batchAttempts: attempts,
        ...(clearedPause ? { syncPaused: undefined, syncPausedBatchIndex: undefined } : {}),
        ackErrorCode: undefined,
        ackMessage: undefined,
        updatedAt: now(),
      };
    }

    if (ack.retryable && ack.errorCode === 'RATE_LIMITED') {
      // Temporary capacity, not a broken batch: record it for diagnostics but
      // leave the per-batch attempt budget and pause state untouched.
      return {
        ...current,
        ackErrorCode: ack.errorCode,
        ackMessage: ack.message,
        updatedAt: now(),
      };
    }

    if (ack.retryable) {
      const key = attemptKey(ack.batchIndex);
      const attempts = {
        ...current.batchAttempts,
        [key]: ((current.batchAttempts ?? {})[key] ?? 0) + 1,
      };
      const exhausted = (attempts[key] ?? 0) >= MAX_SESSION_BATCH_ATTEMPTS;
      return {
        ...current,
        batchAttempts: attempts,
        ...(exhausted || current.syncPaused === true
          ? {
              syncPaused: true,
              syncPausedBatchIndex: current.syncPausedBatchIndex ?? ack.batchIndex,
            }
          : {}),
        ackErrorCode: ack.errorCode,
        ackMessage: ack.message,
        updatedAt: now(),
      };
    }

    return {
      ...pauseForBatch(current, ack.batchIndex),
      ackErrorCode: ack.errorCode ?? 'REJECTED',
      ackMessage: ack.message ?? 'Session batch was rejected',
      updatedAt: now(),
    };
  });
  return result.record;
}

/** Clears a permanent replay pause and all per-batch attempt bookkeeping. */
export async function clearSessionSyncPause(
  store: TaskStore,
  sessionId: string,
  now: () => string,
): Promise<TaskRecord | undefined> {
  const result = await store.mutate(sessionId, (current) => {
    if (current.kind !== 'session' || current.syncPaused !== true) {
      return null;
    }
    return {
      ...current,
      syncPaused: undefined,
      syncPausedBatchIndex: undefined,
      batchAttempts: {},
      replayAttempts: undefined,
      ackErrorCode: undefined,
      ackMessage: undefined,
      updatedAt: now(),
    };
  });
  return result.record;
}

export interface CaptureSessionReplayOptions {
  store: TaskStore;
  results: ResultStore;
  send: (payload: SessionCollectPayload) => void;
  now?: () => string;
  retentionMs?: number;
}

export interface SessionReplayOptions {
  /** Hard bound on envelopes for this pass (default 10). */
  maxEnvelopes?: number;
}

export interface SessionReplayPass {
  sent: number;
  hasMore: boolean;
}

/**
 * Re-sends persisted, unacknowledged session batches in capture order.
 *
 * Replay is deliberately independent of the channel's outbox: every pending
 * batch is rebuilt from IndexedDB, so a lost or capped outbox entry heals on
 * the next pass. Each pass is bounded by envelopes (not sessions), which keeps
 * the desktop's per-session rate bucket and prevents starvation.
 */
export class CaptureSessionReplay {
  private readonly now: () => string;
  private readonly retentionMs: number;

  constructor(private readonly options: CaptureSessionReplayOptions) {
    this.now = options.now ?? (() => new Date().toISOString());
    this.retentionMs = options.retentionMs ?? SESSION_RETENTION_MS;
  }

  async pending(sessionId: string): Promise<SessionCollectPayload[]> {
    const task = await this.options.store.get(sessionId);
    if (task === undefined || task.kind !== 'session') {
      return [];
    }
    return pendingSessionBatches(task, await this.options.results.listByTask(sessionId), this.now);
  }

  async replay(options: SessionReplayOptions = {}): Promise<SessionReplayPass> {
    const limit = Math.max(1, options.maxEnvelopes ?? SESSION_REPLAY_PASS_LIMIT);
    const tasks = (await this.options.store.list())
      .filter((task) => task.kind === 'session' && task.syncPaused !== true)
      .sort((left, right) => {
        const created = (left.createdAt ?? '').localeCompare(right.createdAt ?? '');
        return created === 0 ? left.taskId.localeCompare(right.taskId) : created;
      });

    const payloads: SessionCollectPayload[] = [];
    let hasMore = false;

    for (const task of tasks) {
      const batches = await this.pending(task.taskId);
      for (const payload of batches) {
        if (payloads.length >= limit) {
          hasMore = true;
          break;
        }
        payloads.push(payload);
      }
      if (payloads.length >= limit) {
        // Conservatively another pass; it stops as soon as nothing remains.
        hasMore = true;
        break;
      }
    }

    for (const payload of payloads) {
      this.options.send(payload);
    }
    return { sent: payloads.length, hasMore };
  }

  async handleAck(ack: SessionCollectAckPayload): Promise<TaskRecord | undefined> {
    return applySessionAck(this.options.store, ack, this.now);
  }

  async retrySync(sessionId: string): Promise<TaskRecord | undefined> {
    return clearSessionSyncPause(this.options.store, sessionId, this.now);
  }

  /**
   * Removes sessions only when every persisted data batch and the done marker
   * were acknowledged and the last ack is older than the retention window.
   */
  async prune(): Promise<number> {
    const cutoff = new Date(Date.parse(this.now()) - this.retentionMs).toISOString();
    let pruned = 0;

    for (const task of await this.options.store.list()) {
      if (task.kind !== 'session' || !isSessionTerminal(task) || task.updatedAt >= cutoff) {
        continue;
      }
      if (task.doneAcked !== true) {
        continue;
      }
      const results = await this.options.results.listByTask(task.taskId);
      const allDataAcked = results.every((row) => isBatchAcknowledged(task, row.pageIndex ?? 0));
      if (!allDataAcked) {
        continue;
      }
      await this.options.results.deleteByTask(task.taskId);
      await this.options.store.delete(task.taskId);
      pruned += 1;
    }

    return pruned;
  }
}
