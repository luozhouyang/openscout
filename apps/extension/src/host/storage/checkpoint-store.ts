import type { IDBPDatabase } from 'idb';

import {
  checkpointCore,
  mergeExecutionCheckpoint,
  normalizeExecutionCheckpoint,
  type ExecutionCheckpoint,
  type ExecutionCheckpointRecord,
} from '../../runtime/task/execution-model.ts';
import type { CheckpointRecord } from '../../runtime/task/model.ts';
import type {
  CheckpointStorePort,
  ExecutionCheckpointStorePort,
} from '../../runtime/task/ports.ts';
import { DATABASE_NAME, getDatabase, type ExtensionDatabase } from './db';

export type { CheckpointRecord } from './db';

/**
 * Persists one resumable legacy checkpoint per task, keyed by `taskId`.
 *
 * v1 rows stay readable for the compatibility window; new writes belong to
 * `ExecutionCheckpointStore` (versioned, per execution).
 */
export class CheckpointStore implements CheckpointStorePort {
  private constructor(private readonly db: IDBPDatabase<ExtensionDatabase>) {}

  static async open(name: string = DATABASE_NAME): Promise<CheckpointStore> {
    return new CheckpointStore(await getDatabase(name));
  }

  /** Idempotent upsert: the newest checkpoint for a task replaces the old one. */
  async save(checkpoint: CheckpointRecord): Promise<void> {
    await this.db.put('checkpoints', checkpoint);
  }

  async get(taskId: string): Promise<CheckpointRecord | undefined> {
    return this.db.get('checkpoints', taskId);
  }

  async delete(taskId: string): Promise<void> {
    await this.db.delete('checkpoints', taskId);
  }

  async list(): Promise<CheckpointRecord[]> {
    return this.db.getAll('checkpoints');
  }

  async clear(): Promise<void> {
    await this.db.clear('checkpoints');
  }
}

/**
 * v2 execution checkpoints: unique per execution, ordered by `(version,
 * sequence)`. A stale or replayed checkpoint can never move progress backwards.
 */
export class ExecutionCheckpointStore implements ExecutionCheckpointStorePort {
  private constructor(private readonly db: IDBPDatabase<ExtensionDatabase>) {}

  static async open(name: string = DATABASE_NAME): Promise<ExecutionCheckpointStore> {
    return new ExecutionCheckpointStore(await getDatabase(name));
  }

  async save(
    executionId: string,
    checkpoint: ExecutionCheckpoint,
    taskId?: string,
  ): Promise<{ record: ExecutionCheckpointRecord; changed: boolean }> {
    const normalized = normalizeExecutionCheckpoint(checkpoint);
    const transaction = this.db.transaction('execution_checkpoints', 'readwrite');
    const store = transaction.objectStore('execution_checkpoints');
    const existing = await store.get(executionId);
    const outcome = mergeExecutionCheckpoint(checkpointCore(existing), normalized);
    const record: ExecutionCheckpointRecord = {
      ...outcome.checkpoint,
      executionId,
      taskId: taskId ?? existing?.taskId ?? '',
    };
    const changed = existing === undefined || outcome.changed || existing.taskId !== record.taskId;
    if (changed) {
      await store.put(record);
    }
    await transaction.done;
    return { record: changed ? record : (existing ?? record), changed };
  }

  async get(executionId: string): Promise<ExecutionCheckpointRecord | undefined> {
    return this.db.get('execution_checkpoints', executionId);
  }

  async listByTask(taskId: string): Promise<ExecutionCheckpointRecord[]> {
    return this.db.getAllFromIndex('execution_checkpoints', 'by-task', taskId);
  }

  async delete(executionId: string): Promise<void> {
    await this.db.delete('execution_checkpoints', executionId);
  }

  async list(): Promise<ExecutionCheckpointRecord[]> {
    return this.db.getAll('execution_checkpoints');
  }

  async clear(): Promise<void> {
    await this.db.clear('execution_checkpoints');
  }
}
