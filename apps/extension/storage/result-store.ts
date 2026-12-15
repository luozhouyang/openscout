import type { AuthState, CollectAction } from '@product-scout/contracts';
import { newId } from '@product-scout/shared';
import type { IDBPDatabase } from 'idb';

import {
  DATABASE_NAME,
  getDatabase,
  type ExtensionDatabase,
  type ResultRecord,
  type TaskRecord,
} from './db';

export type { ResultRecord } from './db';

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

/**
 * Builds the spec's deterministic chunk key: `${taskId}:${pageIndex}:${chunkIndex}`.
 *
 * When a page/chunk is missing there is no stable key, so the caller-provided
 * envelope id is used; otherwise a fresh id keeps a single result unique.
 */
export function deriveResultId(input: ResultInput, fallbackId?: string): string {
  if (input.resultId !== undefined && input.resultId.length > 0) {
    return input.resultId;
  }
  if (input.pageIndex !== undefined || input.chunkIndex !== undefined) {
    return `${input.taskId}:${input.pageIndex ?? 0}:${input.chunkIndex ?? 0}`;
  }
  return fallbackId ?? newId();
}

/**
 * Persists extracted record batches.
 *
 * `ingest` writes the result and recomputes the task counters from the results
 * store inside a single `readwrite` transaction. Replaying the same chunk is a
 * no-op for both the row and the counters.
 */
export class ResultStore {
  private constructor(private readonly db: IDBPDatabase<ExtensionDatabase>) {}

  static async open(name: string = DATABASE_NAME): Promise<ResultStore> {
    return new ResultStore(await getDatabase(name));
  }

  async ingest(
    input: ResultInput,
    options: { receivedAt?: string; fallbackId?: string } = {},
  ): Promise<IngestResult> {
    const receivedAt = options.receivedAt ?? new Date().toISOString();
    const resultId = deriveResultId(input, options.fallbackId);
    const transaction = this.db.transaction(['results', 'tasks'], 'readwrite');
    const results = transaction.objectStore('results');
    const tasks = transaction.objectStore('tasks');

    const existing = await results.get(resultId);
    const record: ResultRecord = {
      resultId,
      taskId: input.taskId,
      platform: input.platform,
      pageUrl: input.pageUrl,
      records: input.records,
      extractedAt: input.extractedAt,
      warnings: input.warnings ?? [],
      receivedAt,
      ...(input.pageIndex === undefined ? {} : { pageIndex: input.pageIndex }),
      ...(input.chunkIndex === undefined ? {} : { chunkIndex: input.chunkIndex }),
      ...(input.totalChunks === undefined ? {} : { totalChunks: input.totalChunks }),
      ...(input.checkpoint === undefined ? {} : { nextCheckpoint: input.checkpoint }),
      ...(input.action === undefined ? {} : { action: input.action }),
      ...(input.authState === undefined ? {} : { authState: input.authState }),
    };

    let stored: ResultRecord | undefined = existing;
    if (existing === undefined) {
      await results.put(record);
      stored = record;
    } else {
      // Replaying an older row (created before results carried provenance)
      // should backfill metadata without changing records or counters.
      const patch: Partial<ResultRecord> = {
        ...(input.checkpoint === undefined || existing.nextCheckpoint === input.checkpoint
          ? {}
          : { nextCheckpoint: input.checkpoint }),
        ...(input.action === undefined || existing.action === input.action
          ? {}
          : { action: input.action }),
        ...(input.authState === undefined || existing.authState === input.authState
          ? {}
          : { authState: input.authState }),
      };
      if (Object.keys(patch).length > 0) {
        stored = { ...existing, ...patch };
        await results.put(stored);
      }
    }

    // Recompute from the store rather than adding a delta, so retries and
    // out-of-order chunks always agree with the persisted rows.
    const taskResults = await results.index('by-task').getAll(input.taskId);
    const recordsCollected = taskResults.reduce((total, entry) => total + entry.records.length, 0);
    const resultCount = taskResults.length;

    const currentTask = await tasks.get(input.taskId);
    let task: TaskRecord | undefined;
    if (currentTask !== undefined) {
      task = {
        ...currentTask,
        recordsCollected,
        resultCount,
        updatedAt: receivedAt,
        ...(input.checkpoint === undefined ? {} : { checkpoint: input.checkpoint }),
      };
      await tasks.put(task);
    }

    await transaction.done;

    return {
      record: stored ?? record,
      created: existing === undefined,
      task,
      recordsCollected,
      resultCount,
    };
  }

  async get(resultId: string): Promise<ResultRecord | undefined> {
    return this.db.get('results', resultId);
  }

  async listByTask(taskId: string): Promise<ResultRecord[]> {
    const results = await this.db.getAllFromIndex('results', 'by-task', taskId);
    return results.sort((left, right) => {
      const chunkOrder = (left.chunkIndex ?? 0) - (right.chunkIndex ?? 0);
      return chunkOrder === 0 ? left.resultId.localeCompare(right.resultId) : chunkOrder;
    });
  }

  /**
   * Marks a chunk as acknowledged by the desktop. Unknown ids are ignored so
   * a stale ack after a rerun cannot resurrect or fail the task.
   */
  async markDelivered(
    resultId: string,
    at: string = new Date().toISOString(),
  ): Promise<ResultRecord | undefined> {
    const transaction = this.db.transaction('results', 'readwrite');
    const store = transaction.objectStore('results');
    const existing = await store.get(resultId);
    if (existing === undefined) {
      await transaction.done;
      return undefined;
    }
    if (existing.deliveredAt !== undefined) {
      await transaction.done;
      return existing;
    }

    const delivered: ResultRecord = { ...existing, deliveredAt: at };
    await store.put(delivered);
    await transaction.done;
    return delivered;
  }

  /** Rows whose chunks have not been confirmed by the desktop yet. */
  async listUndeliveredByTask(taskId: string): Promise<ResultRecord[]> {
    const results = await this.listByTask(taskId);
    return results.filter((result) => result.deliveredAt === undefined);
  }

  async count(): Promise<number> {
    return this.db.count('results');
  }

  async countByTask(taskId: string): Promise<number> {
    return this.db.countFromIndex('results', 'by-task', taskId);
  }

  async deleteByTask(taskId: string): Promise<void> {
    const transaction = this.db.transaction('results', 'readwrite');
    const index = transaction.objectStore('results').index('by-task');
    const keys = await index.getAllKeys(taskId);
    for (const key of keys) {
      await transaction.objectStore('results').delete(key);
    }
    await transaction.done;
  }

  async clear(): Promise<void> {
    await this.db.clear('results');
  }
}
