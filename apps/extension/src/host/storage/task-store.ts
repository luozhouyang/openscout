import type { IDBPDatabase } from 'idb';

import type { TaskRecord, TaskStatus } from '../../runtime/task/model.ts';
import type { TaskStorePort } from '../../runtime/task/ports.ts';
import { DATABASE_NAME, getDatabase, type ExtensionDatabase } from './db';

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
export class TaskStore implements TaskStorePort {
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

  /**
   * Next task to run, highest priority first.
   *
   * Product data (search/detail/seller) always wins over a background review
   * run. Reviews are a bounded low-priority job: letting one start ahead of a
   * queued product task would make the product view wait behind up to 100
   * reviews and many page loads. Within the same priority the oldest task wins
   * so recovered work is retried in order.
   */
  async nextAccepted(): Promise<TaskRecord | undefined> {
    const accepted = await this.listByStatus('accepted');
    return accepted
      .filter((task) => task.kind !== 'quick' && task.kind !== 'session')
      .sort((left, right) => {
        const priority = taskPriority(right) - taskPriority(left);
        return priority === 0 ? left.updatedAt.localeCompare(right.updatedAt) : priority;
      })[0];
  }

  /**
   * True when a higher-priority task is waiting behind `task`.
   *
   * The dispatcher uses this to yield a running review task at a page
   * boundary. Checkpointed progress makes the yield safe and the review task
   * resumes as soon as the product queue drains.
   */
  async hasHigherPriorityAccepted(task: TaskRecord): Promise<boolean> {
    const accepted = await this.listByStatus('accepted');
    const currentPriority = taskPriority(task);
    return accepted.some(
      (candidate) =>
        candidate.taskId !== task.taskId &&
        candidate.kind !== 'quick' &&
        candidate.kind !== 'session' &&
        taskPriority(candidate) > currentPriority,
    );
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

/** Product collection outranks reviews; reviews are the only background tier. */
export function taskPriority(task: Pick<TaskRecord, 'action'>): number {
  return task.action === 'reviews' ? 0 : 1;
}
