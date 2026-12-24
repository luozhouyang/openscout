import type { IDBPDatabase } from 'idb';

import {
  checkpointCore,
  compareExecutionCheckpoints,
  mergeExecutionCheckpoint,
  normalizeExecutionCheckpoint,
  type ExecutionCheckpoint,
  type ExecutionCheckpointRecord,
  type ExtensionExecutionRecord,
  type ExtensionExecutionStatus,
} from '../../runtime/task/execution-model.ts';
import type { ExecutionStorePort } from '../../runtime/task/ports.ts';
import { DATABASE_NAME, getDatabase, type ExtensionDatabase } from './db';

export type { ExtensionExecutionRecord, ExtensionExecutionStatus } from './db';

function freshestCheckpoint(
  ...checkpoints: (ExecutionCheckpoint | undefined)[]
): ExecutionCheckpoint | undefined {
  let best: ExecutionCheckpoint | undefined;
  for (const checkpoint of checkpoints) {
    if (checkpoint === undefined) {
      continue;
    }
    if (best === undefined || compareExecutionCheckpoints(checkpoint, best) > 0) {
      best = checkpoint;
    }
  }
  return best;
}

/**
 * Persists v2 execution records in IndexedDB.
 *
 * State is keyed by `executionId`. `upsert` keeps the newest checkpoint by
 * `(version, sequence)`, unions accepted batch ids, and lets a brand-new
 * attempt inherit the latest checkpoint of an earlier execution for the same
 * task so resume never restarts from page 0.
 */
export class ExecutionStore implements ExecutionStorePort {
  private constructor(private readonly db: IDBPDatabase<ExtensionDatabase>) {}

  static async open(name: string = DATABASE_NAME): Promise<ExecutionStore> {
    return new ExecutionStore(await getDatabase(name));
  }

  /** Raw idempotent write keyed by `executionId` (checkpoint untouched). */
  async put(record: ExtensionExecutionRecord): Promise<void> {
    await this.db.put('executions', record);
  }

  async upsert(record: ExtensionExecutionRecord): Promise<ExtensionExecutionRecord> {
    const transaction = this.db.transaction(['executions', 'execution_checkpoints'], 'readwrite');
    const executions = transaction.objectStore('executions');
    const checkpointStore = transaction.objectStore('execution_checkpoints');

    const existing = await executions.get(record.executionId);
    const storedCheckpoint = await checkpointStore.get(record.executionId);

    let inheritedCheckpoint: ExecutionCheckpoint | undefined;
    if (existing === undefined) {
      const siblings = await executions.index('by-task').getAll(record.taskId);
      for (const sibling of siblings) {
        if (sibling.executionId === record.executionId) {
          continue;
        }
        inheritedCheckpoint = freshestCheckpoint(
          inheritedCheckpoint,
          checkpointCore(sibling.checkpoint),
        );
      }
    }

    const storedCore = checkpointCore(storedCheckpoint);
    const baseCheckpoint = freshestCheckpoint(
      checkpointCore(existing?.checkpoint),
      storedCore,
      inheritedCheckpoint,
    );
    const incomingCheckpoint =
      record.checkpoint === undefined ? undefined : normalizeExecutionCheckpoint(record.checkpoint);
    const mergedCheckpoint =
      incomingCheckpoint === undefined
        ? baseCheckpoint
        : mergeExecutionCheckpoint(baseCheckpoint, incomingCheckpoint).checkpoint;

    const {
      checkpoint: _recordCheckpoint,
      checkpointVersion: _recordCheckpointVersion,
      ...rest
    } = record;
    const resultBatchIds = [
      ...new Set([...(existing?.resultBatchIds ?? []), ...record.resultBatchIds]),
    ];

    const merged: ExtensionExecutionRecord = {
      ...rest,
      resultBatchIds,
      createdAt: existing?.createdAt ?? record.createdAt,
      updatedAt:
        existing !== undefined && existing.updatedAt > record.updatedAt
          ? existing.updatedAt
          : record.updatedAt,
      ...(record.startedAt === undefined && existing?.startedAt !== undefined
        ? { startedAt: existing.startedAt }
        : {}),
      ...(record.completedAt === undefined && existing?.completedAt !== undefined
        ? { completedAt: existing.completedAt }
        : {}),
      ...(record.errorCode === undefined && existing?.errorCode !== undefined
        ? { errorCode: existing.errorCode }
        : {}),
      ...(record.errorMessage === undefined && existing?.errorMessage !== undefined
        ? { errorMessage: existing.errorMessage }
        : {}),
      ...(mergedCheckpoint === undefined
        ? {}
        : {
            checkpoint: mergedCheckpoint,
            checkpointVersion: mergedCheckpoint.version,
          }),
    };

    await executions.put(merged);

    const storedMerge =
      mergedCheckpoint === undefined
        ? undefined
        : mergeExecutionCheckpoint(storedCore, mergedCheckpoint).checkpoint;
    if (storedMerge !== undefined) {
      const checkpointRecord: ExecutionCheckpointRecord = {
        ...storedMerge,
        executionId: merged.executionId,
        taskId: merged.taskId,
      };
      const storedChanged =
        storedCheckpoint === undefined ||
        storedCore === undefined ||
        compareExecutionCheckpoints(storedMerge, storedCore) !== 0 ||
        storedCheckpoint.taskId !== checkpointRecord.taskId;
      if (storedChanged) {
        await checkpointStore.put(checkpointRecord);
      }
    }

    await transaction.done;
    return merged;
  }

  async get(executionId: string): Promise<ExtensionExecutionRecord | undefined> {
    return this.db.get('executions', executionId);
  }

  async latestByTask(taskId: string): Promise<ExtensionExecutionRecord | undefined> {
    const executions = await this.listByTask(taskId);
    return executions.sort((left, right) => {
      const updated = right.updatedAt.localeCompare(left.updatedAt);
      return updated === 0 ? right.createdAt.localeCompare(left.createdAt) : updated;
    })[0];
  }

  async listByTask(taskId: string): Promise<ExtensionExecutionRecord[]> {
    return this.db.getAllFromIndex('executions', 'by-task', taskId);
  }

  async listByStatus(status: ExtensionExecutionStatus): Promise<ExtensionExecutionRecord[]> {
    return this.db.getAllFromIndex('executions', 'by-status', status);
  }

  async list(): Promise<ExtensionExecutionRecord[]> {
    return this.db.getAll('executions');
  }

  async updateCheckpoint(
    executionId: string,
    checkpoint: ExecutionCheckpoint,
  ): Promise<ExtensionExecutionRecord | undefined> {
    const transaction = this.db.transaction(['executions', 'execution_checkpoints'], 'readwrite');
    const executions = transaction.objectStore('executions');
    const checkpointStore = transaction.objectStore('execution_checkpoints');
    const existing = await executions.get(executionId);
    if (existing === undefined) {
      await transaction.done;
      return undefined;
    }

    const storedCheckpoint = await checkpointStore.get(executionId);
    const storedCore = checkpointCore(storedCheckpoint);
    const existingCore = checkpointCore(existing.checkpoint);
    const base = freshestCheckpoint(existingCore, storedCore);
    const incoming = normalizeExecutionCheckpoint(checkpoint);
    const outcome = mergeExecutionCheckpoint(base, incoming);

    const changedExecution =
      outcome.changed ||
      existing.checkpointVersion !== outcome.checkpoint.version ||
      compareExecutionCheckpoints(outcome.checkpoint, existingCore ?? incoming) !== 0;

    let updated = existing;
    if (changedExecution) {
      updated = {
        ...existing,
        checkpoint: outcome.checkpoint,
        checkpointVersion: outcome.checkpoint.version,
        updatedAt:
          existing.updatedAt > outcome.checkpoint.updatedAt
            ? existing.updatedAt
            : outcome.checkpoint.updatedAt,
      };
      await executions.put(updated);
    }

    const checkpointRecord: ExecutionCheckpointRecord = {
      ...outcome.checkpoint,
      executionId,
      taskId: existing.taskId,
    };
    if (
      storedCheckpoint === undefined ||
      storedCore === undefined ||
      outcome.changed ||
      storedCheckpoint.taskId !== checkpointRecord.taskId
    ) {
      await checkpointStore.put(checkpointRecord);
    }
    await transaction.done;
    return updated;
  }

  async recordBatch(executionId: string, batchId: string): Promise<void> {
    const transaction = this.db.transaction('executions', 'readwrite');
    const store = transaction.objectStore('executions');
    const existing = await store.get(executionId);
    if (existing === undefined) {
      await transaction.done;
      return;
    }
    if (existing.resultBatchIds.includes(batchId)) {
      await transaction.done;
      return;
    }
    await store.put({
      ...existing,
      resultBatchIds: [...existing.resultBatchIds, batchId],
    });
    await transaction.done;
  }

  async delete(executionId: string): Promise<void> {
    const transaction = this.db.transaction(['executions', 'execution_checkpoints'], 'readwrite');
    await transaction.objectStore('executions').delete(executionId);
    await transaction.objectStore('execution_checkpoints').delete(executionId);
    await transaction.done;
  }

  async clear(): Promise<void> {
    const transaction = this.db.transaction(['executions', 'execution_checkpoints'], 'readwrite');
    await transaction.objectStore('executions').clear();
    await transaction.objectStore('execution_checkpoints').clear();
    await transaction.done;
  }

  async count(): Promise<number> {
    return this.db.count('executions');
  }
}
