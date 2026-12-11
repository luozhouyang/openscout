import {
  QuickRecordSchema,
  type CollectPlatform,
  type SessionCollectAckPayload,
  type SessionCollectPayload,
} from '@product-scout/contracts';

import type { ResultRecord, TaskRecord, TaskStatus } from '../storage/db';
import type { ResultStore } from '../storage/result-store';
import type { TaskStore } from '../storage/task-store';

/** Hard cap from the session envelope contract. */
export const MAX_SESSION_BATCH_RECORDS = 100;
/** Consecutive retryable rejections before a session stops replaying. */
export const MAX_SESSION_SYNC_ATTEMPTS = 5;
/** Fully synced sessions are kept this long for history before pruning. */
export const SESSION_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

const TERMINAL_STATUSES: ReadonlySet<TaskStatus> = new Set(['completed', 'failed', 'cancelled']);

function sessionPlatform(value: string | undefined): CollectPlatform | undefined {
  return value === 'etsy' || value === 'temu' ? value : undefined;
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

function withAuthState(
  authState: TaskRecord['authState'],
): { authState: NonNullable<TaskRecord['authState']> } | Record<string, never> {
  return authState === undefined ? {} : { authState };
}

/**
 * Builds the single empty, `done: true` marker that closes a session.
 *
 * Its index is one past the highest persisted batch, so it stays stable when
 * the same session is replayed; the desktop can therefore de-duplicate it by
 * `(sessionId, batchIndex)` exactly like any other batch.
 */
export function sessionDonePayload(
  task: TaskRecord,
  taskResults: readonly ResultRecord[],
  now: () => string,
): SessionCollectPayload | undefined {
  const platform = sessionPlatform(task.platform);
  const pageUrl = task.url;
  if (platform === undefined || pageUrl === undefined || pageUrl.length === 0) {
    return undefined;
  }

  const batchIndex = lastBatchIndex(orderedResults(taskResults)) + 1;
  if (batchIndex <= (task.syncedBatchIndex ?? -1)) {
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
 * Batches are read back from IndexedDB rather than memory, so a worker restart
 * or an offline desktop can replay exactly what was captured. A terminal
 * session appends its done marker only while that marker is still unacked.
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

  const synced = task.syncedBatchIndex ?? -1;
  const ordered = orderedResults(taskResults);
  const batches: SessionCollectPayload[] = [];

  for (const row of ordered) {
    const batchIndex = row.pageIndex ?? 0;
    if (batchIndex <= synced) {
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

  if (isSessionTerminal(task) && task.syncPaused !== true) {
    const done = sessionDonePayload(task, ordered, now);
    if (done !== undefined) {
      batches.push(done);
    }
  }

  return batches;
}

/**
 * Applies one desktop acknowledgement to a session task.
 *
 * Accepted batches advance the high-water mark and reset retry bookkeeping.
 * Retryable rejections keep the batch pending up to the retry budget; a
 * non-retryable rejection pauses replay because resending cannot succeed.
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

    if (ack.status === 'accepted') {
      const synced = Math.max(current.syncedBatchIndex ?? -1, ack.batchIndex);
      const alreadySettled =
        synced === (current.syncedBatchIndex ?? -1) &&
        current.replayAttempts === undefined &&
        current.ackErrorCode === undefined &&
        current.syncPaused !== true;
      if (alreadySettled) {
        return null;
      }

      return {
        ...current,
        syncedBatchIndex: synced,
        replayAttempts: 0,
        syncPaused: undefined,
        ackErrorCode: undefined,
        ackMessage: undefined,
        updatedAt: now(),
      };
    }

    if (ack.retryable) {
      const attempts = (current.replayAttempts ?? 0) + 1;
      return {
        ...current,
        replayAttempts: attempts,
        ...(attempts >= MAX_SESSION_SYNC_ATTEMPTS ? { syncPaused: true } : {}),
        ackErrorCode: ack.errorCode,
        ackMessage: ack.message,
        updatedAt: now(),
      };
    }

    return {
      ...current,
      replayAttempts: MAX_SESSION_SYNC_ATTEMPTS,
      syncPaused: true,
      ackErrorCode: ack.errorCode ?? 'REJECTED',
      ackMessage: ack.message ?? 'Session batch was rejected',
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
  /** Maximum sessions considered in one pass; each may contribute batches. */
  limitSessions?: number;
}

/**
 * Re-sends persisted, unacknowledged session batches in capture order.
 *
 * Replay is deliberately independent of the channel's outbox: every pending
 * batch is rebuilt from IndexedDB, so a lost or capped outbox entry heals on
 * the next reconnect. The desktop de-duplicates `(sessionId, batchIndex)`.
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

  async replay(options: SessionReplayOptions = {}): Promise<number> {
    const limit = options.limitSessions ?? 20;
    const tasks = (await this.options.store.list())
      .filter((task) => task.kind === 'session' && task.syncPaused !== true)
      .sort((left, right) => {
        const created = (left.createdAt ?? '').localeCompare(right.createdAt ?? '');
        return created === 0 ? left.taskId.localeCompare(right.taskId) : created;
      })
      .slice(0, limit);

    let sent = 0;
    for (const task of tasks) {
      const batches = await this.pending(task.taskId);
      for (const payload of batches) {
        this.options.send(payload);
        sent += 1;
      }
    }
    return sent;
  }

  async handleAck(ack: SessionCollectAckPayload): Promise<TaskRecord | undefined> {
    return applySessionAck(this.options.store, ack, this.now);
  }

  /**
   * Removes sessions whose done marker was acknowledged and whose last ack is
   * older than the retention window. Unsynced or paused sessions are kept.
   */
  async prune(): Promise<number> {
    const cutoff = new Date(Date.parse(this.now()) - this.retentionMs).toISOString();
    let pruned = 0;

    for (const task of await this.options.store.list()) {
      if (task.kind !== 'session' || !isSessionTerminal(task) || task.updatedAt >= cutoff) {
        continue;
      }
      const results = await this.options.results.listByTask(task.taskId);
      const doneIndex = lastBatchIndex(results) + 1;
      if ((task.syncedBatchIndex ?? -1) < doneIndex) {
        continue;
      }
      await this.options.results.deleteByTask(task.taskId);
      await this.options.store.delete(task.taskId);
      pruned += 1;
    }

    return pruned;
  }
}
