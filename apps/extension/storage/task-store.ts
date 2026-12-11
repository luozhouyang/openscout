import type { IDBPDatabase } from 'idb';

import {
  DATABASE_NAME,
  getDatabase,
  type ExtensionDatabase,
  type TaskRecord,
  type TaskStatus,
} from './db';

export type { TaskRecord, TaskStatus } from './db';

export interface MutateResult {
  record: TaskRecord | undefined;
  changed: boolean;
}

/**
 * Persists collection task lifecycle state in IndexedDB.
 *
 * Task state never lives in background memory: every transition is written
 * here first, then broadcast by the dispatcher.
 */
export class TaskStore {
  private constructor(private readonly db: IDBPDatabase<ExtensionDatabase>) {}

  static async open(name: string = DATABASE_NAME): Promise<TaskStore> {
    return new TaskStore(await getDatabase(name));
  }

  /** Idempotent upsert keyed by `taskId`. */
  async put(task: TaskRecord): Promise<void> {
    await this.db.put('tasks', task);
  }

  async get(taskId: string): Promise<TaskRecord | undefined> {
    return this.db.get('tasks', taskId);
  }

  async list(): Promise<TaskRecord[]> {
    return this.db.getAll('tasks');
  }

  async listByStatus(status: TaskStatus): Promise<TaskRecord[]> {
    return this.db.getAllFromIndex('tasks', 'by-status', status);
  }

  /** Oldest queue entry first, so recovered tasks are retried in order. */
  async nextAccepted(): Promise<TaskRecord | undefined> {
    const accepted = await this.listByStatus('accepted');
    return accepted
      .filter((task) => task.kind !== 'quick' && task.kind !== 'session')
      .sort((left, right) => left.updatedAt.localeCompare(right.updatedAt))[0];
  }

  /**
   * Atomic read-modify-write inside one `readwrite` transaction.
   *
   * IndexedDB serializes transactions on the same store, so concurrent
   * dispatcher transitions can never resurrect a stale status or counter.
   * The mutator returns `null` to leave the record unchanged.
   */
  async mutate(
    taskId: string,
    mutator: (current: TaskRecord) => TaskRecord | null,
  ): Promise<MutateResult> {
    const transaction = this.db.transaction('tasks', 'readwrite');
    const store = transaction.objectStore('tasks');
    const current = await store.get(taskId);

    if (current === undefined) {
      await transaction.done;
      return { record: undefined, changed: false };
    }

    const next = mutator(current);
    if (next === null) {
      await transaction.done;
      return { record: current, changed: false };
    }

    await store.put({ ...next, taskId });
    await transaction.done;
    return { record: { ...next, taskId }, changed: true };
  }

  async update(
    taskId: string,
    patch: Partial<Omit<TaskRecord, 'taskId'>>,
  ): Promise<TaskRecord | undefined> {
    const result = await this.mutate(taskId, (current) => ({
      ...current,
      ...patch,
      taskId,
    }));
    return result.record;
  }

  async delete(taskId: string): Promise<void> {
    await this.db.delete('tasks', taskId);
  }

  async count(): Promise<number> {
    return this.db.count('tasks');
  }

  async clear(): Promise<void> {
    await this.db.clear('tasks');
  }
}
