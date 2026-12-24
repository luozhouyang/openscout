import type { IDBPDatabase } from 'idb';

import {
  DEFAULT_ATTEMPT_ID,
  MIGRATION_STATE_KEY,
  deriveExecutionId,
  executionCheckpointFromLegacyRecord,
  executionFromTask,
  mapTaskKindToExecutionTaskKind,
  resultBatchFromLegacyResult,
  type MigrationFailure,
  type MigrationStateRecord,
} from '../../runtime/task/execution-model.ts';
import type { TaskRecord } from '../../runtime/task/model.ts';
import { DATABASE_NAME, DATABASE_VERSION, getDatabase, type ExtensionDatabase } from './db';
import { ExecutionCheckpointStore } from './checkpoint-store.ts';
import { ExecutionStore } from './execution-store.ts';
import { ResultBatchStore } from './result-batch-store.ts';

export interface MigrateLegacyStorageOptions {
  name?: string;
  now?: () => string;
}

function pendingState(timestamp: string): MigrationStateRecord {
  return {
    key: MIGRATION_STATE_KEY,
    version: DATABASE_VERSION,
    phase: 'pending',
    updatedAt: timestamp,
    failures: [],
    needsReview: [],
    migratedTasks: 0,
    migratedCheckpoints: 0,
    migratedResults: 0,
    legacyReadOnly: true,
  };
}

/** Reads the persisted v1→v2 migration marker, if the database has one. */
export async function getMigrationState(
  name: string = DATABASE_NAME,
): Promise<MigrationStateRecord | undefined> {
  const db = await getDatabase(name);
  return db.get('migration_state', MIGRATION_STATE_KEY);
}

/**
 * Maps legacy `tasks/results/checkpoints` rows into v2 stores.
 *
 * Idempotent and restartable a single row at a time: existing v2 rows are
 * preserved, unmappable legacy rows stay untouched in the legacy stores and
 * are marked `needs_review`, and acknowledged legacy results retain their
 * delivery timestamps. Legacy stores are never cleared.
 */
export async function migrateLegacyStorage(
  options: MigrateLegacyStorageOptions = {},
): Promise<MigrationStateRecord> {
  const name = options.name ?? DATABASE_NAME;
  const now = options.now ?? (() => new Date().toISOString());
  const db: IDBPDatabase<ExtensionDatabase> = await getDatabase(name);
  const executions = await ExecutionStore.open(name);
  const checkpoints = await ExecutionCheckpointStore.open(name);
  const batches = await ResultBatchStore.open(name);

  const timestamp = now();
  const previous = await db.get('migration_state', MIGRATION_STATE_KEY);
  const running: MigrationStateRecord = {
    ...(previous ?? pendingState(timestamp)),
    key: MIGRATION_STATE_KEY,
    version: DATABASE_VERSION,
    phase: 'running',
    startedAt: previous?.startedAt ?? timestamp,
    updatedAt: timestamp,
    lastRunAt: timestamp,
    failures: [],
    needsReview: [],
    migratedTasks: 0,
    migratedCheckpoints: 0,
    migratedResults: 0,
    legacyReadOnly: true,
  };
  delete running.completedAt;
  await db.put('migration_state', running);

  const failures: MigrationFailure[] = [];
  const needsReview = new Set<string>();
  let migratedTasks = 0;
  let migratedCheckpoints = 0;
  let migratedResults = 0;

  try {
    const legacyCheckpoints = await db.getAll('checkpoints');
    const legacyCheckpointTasks = new Set(legacyCheckpoints.map((record) => record.taskId));
    const legacyTasks = await db.getAll('tasks');
    const legacyTaskById = new Map<string, TaskRecord>();
    for (const task of legacyTasks) {
      legacyTaskById.set(task.taskId, task);
      try {
        const executionId = deriveExecutionId(task.taskId, task.attemptId);
        const existing = await executions.get(executionId);
        const mapped = executionFromTask(task, existing === undefined ? {} : { existing });
        if (mapped.needsReview === true) {
          needsReview.add(task.taskId);
        }
        if (existing === undefined) {
          await executions.put(mapped);
          if (mapped.checkpoint !== undefined && !legacyCheckpointTasks.has(task.taskId)) {
            await executions.updateCheckpoint(executionId, mapped.checkpoint);
          }
        }
        migratedTasks += 1;
      } catch (error) {
        failures.push({
          source: 'tasks',
          id: task.taskId,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }

    for (const record of legacyCheckpoints) {
      try {
        const task = legacyTaskById.get(record.taskId);
        const executionId =
          task === undefined
            ? deriveExecutionId(record.taskId)
            : deriveExecutionId(task.taskId, task.attemptId);
        const execution = await executions.get(executionId);
        const stored = await checkpoints.get(executionId);
        // A newer v2 checkpoint (live runtime or earlier migration) wins;
        // replaying the unchanged legacy row must never move progress back.
        if (
          execution !== undefined &&
          stored !== undefined &&
          stored.updatedAt >= record.updatedAt
        ) {
          migratedCheckpoints += 1;
          continue;
        }
        const mapped = executionCheckpointFromLegacyRecord(
          record,
          task,
          stored ? { ...stored } : execution?.checkpoint,
        );
        if (execution === undefined) {
          await checkpoints.save(executionId, mapped, record.taskId);
        } else {
          const outcome = await executions.updateCheckpoint(executionId, mapped);
          if (outcome === undefined) {
            await checkpoints.save(executionId, mapped, record.taskId);
          }
        }
        migratedCheckpoints += 1;
      } catch (error) {
        failures.push({
          source: 'checkpoints',
          id: record.taskId,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const legacyResults = await db.getAll('results');
    for (const result of legacyResults) {
      try {
        const task = legacyTaskById.get(result.taskId);
        const executionId =
          task === undefined
            ? deriveExecutionId(result.taskId)
            : deriveExecutionId(task.taskId, task.attemptId);
        const collectorType =
          task?.action ??
          (task === undefined ? undefined : mapTaskKindToExecutionTaskKind(task.kind));
        const input = resultBatchFromLegacyResult(result, {
          executionId,
          attemptId: task?.attemptId ?? DEFAULT_ATTEMPT_ID,
          ...(collectorType === undefined ? {} : { collectorType }),
        });
        const outcome = await batches.ingest(input, { now: timestamp });
        if (outcome.conflict !== undefined) {
          needsReview.add(`result:${result.resultId}`);
          failures.push({
            source: 'results',
            id: result.resultId,
            reason: `idempotency conflict with batch ${outcome.batch.batchId}`,
          });
        }
        if (task !== undefined) {
          await executions.recordBatch(executionId, outcome.batch.batchId);
        }
        migratedResults += 1;
      } catch (error) {
        failures.push({
          source: 'results',
          id: result.resultId,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const finishedAt = now();
    const completed = failures.length === 0;
    const finalState: MigrationStateRecord = {
      key: MIGRATION_STATE_KEY,
      version: DATABASE_VERSION,
      phase: completed ? 'completed' : 'failed',
      startedAt: running.startedAt,
      updatedAt: finishedAt,
      lastRunAt: timestamp,
      ...(completed ? { completedAt: finishedAt } : {}),
      failures,
      needsReview: [...needsReview],
      migratedTasks,
      migratedCheckpoints,
      migratedResults,
      legacyReadOnly: true,
    };
    await db.put('migration_state', finalState);
    return finalState;
  } catch (error) {
    const finishedAt = now();
    const failed = failures.concat({
      source: 'migration',
      id: MIGRATION_STATE_KEY,
      reason: error instanceof Error ? error.message : String(error),
    });
    const finalState: MigrationStateRecord = {
      key: MIGRATION_STATE_KEY,
      version: DATABASE_VERSION,
      phase: 'failed',
      startedAt: running.startedAt,
      updatedAt: finishedAt,
      lastRunAt: timestamp,
      failures: failed,
      needsReview: [...needsReview],
      migratedTasks,
      migratedCheckpoints,
      migratedResults,
      legacyReadOnly: true,
    };
    await db.put('migration_state', finalState);
    throw error;
  }
}
