import type { IDBPDatabase } from 'idb';

import type { CheckpointRecord } from '../../runtime/task/model.ts';
import type { CheckpointStorePort } from '../../runtime/task/ports.ts';
import { DATABASE_NAME, getDatabase, type ExtensionDatabase } from './db';

export type { CheckpointRecord } from './db';

/** Persists one resumable checkpoint per task, keyed by `taskId`. */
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
