import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';

import { MIGRATION_STATE_KEY, deriveExecutionId } from '../../runtime/task/execution-model.ts';
import {
  taskDefaults,
  type CheckpointRecord,
  type ResultRecord,
  type TaskRecord,
} from '../../runtime/task/model.ts';
import { ExecutionCheckpointStore } from './checkpoint-store.ts';
import { DATABASE_VERSION, getDatabase } from './db.ts';
import { ExecutionStore } from './execution-store.ts';
import { getMigrationState, migrateLegacyStorage } from './migration.ts';
import { ResultBatchStore } from './result-batch-store.ts';

const NOW = '2026-12-24T00:00:00.000Z';
const NAME = 'migration-v2-test';

function seedLegacyV1(
  tasks: TaskRecord[],
  results: ResultRecord[],
  checkpoints: CheckpointRecord[],
): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const request = indexedDB.open(NAME, 1);
  request.onupgradeneeded = () => {
    const db = request.result;
    const taskStore = db.createObjectStore('tasks', { keyPath: 'taskId' });
    taskStore.createIndex('by-status', 'status');
    taskStore.createIndex('by-updated-at', 'updatedAt');
    const resultStore = db.createObjectStore('results', { keyPath: 'resultId' });
    resultStore.createIndex('by-task', 'taskId');
    db.createObjectStore('checkpoints', { keyPath: 'taskId' });
  };
  request.onerror = () => reject(request.error ?? new Error('failed to seed v1'));
  request.onsuccess = () => {
    const db = request.result;
    const transaction = db.transaction(['tasks', 'results', 'checkpoints'], 'readwrite');
    for (const task of tasks) transaction.objectStore('tasks').put(task);
    for (const result of results) transaction.objectStore('results').put(result);
    for (const checkpoint of checkpoints) transaction.objectStore('checkpoints').put(checkpoint);
    transaction.oncomplete = () => {
      db.close();
      resolve();
    };
    transaction.onerror = () => reject(transaction.error ?? new Error('seed failed'));
  };
  return promise;
}

function legacyTask(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    ...taskDefaults(),
    taskId: 'legacy-task-1',
    status: 'paused',
    kind: 'quick',
    platform: 'etsy',
    action: 'search',
    url: 'https://www.etsy.com/search?q=test',
    query: 'test',
    checkpoint: 'page:2',
    checkpointVersion: 2,
    localOnly: true,
    attemptId: 'attempt-1',
    batchIds: ['legacy-batch-1'],
    ackedBatchIndexes: [0, 2],
    recordsCollected: 4,
    resultCount: 2,
    updatedAt: NOW,
    ...overrides,
  } as TaskRecord;
}

function legacyResult(overrides: Partial<ResultRecord> = {}): ResultRecord {
  return {
    resultId: 'legacy-task-1:0:0',
    taskId: 'legacy-task-1',
    platform: 'etsy',
    pageUrl: 'https://www.etsy.com/search?q=test',
    records: [{ platform: 'etsy', externalId: 'a' }],
    extractedAt: NOW,
    warnings: [],
    receivedAt: NOW,
    pageIndex: 0,
    chunkIndex: 0,
    ...overrides,
  };
}

describe('IndexedDB v1 → v2 migration', () => {
  it('upgrades to version 2 without dropping legacy stores or rows', async () => {
    const task = legacyTask();
    const result = legacyResult();
    const checkpoint: CheckpointRecord = {
      taskId: task.taskId,
      updatedAt: NOW,
      pageIndex: 2,
      cursor: 'page:2',
      url: task.url,
    };
    await seedLegacyV1([task], [result], [checkpoint]);

    const db = await getDatabase(NAME);
    expect(db.version).toBe(DATABASE_VERSION);
    expect(DATABASE_VERSION).toBe(2);
    const storeNames = [
      'tasks',
      'results',
      'checkpoints',
      'executions',
      'execution_checkpoints',
      'result_batches',
      'migration_state',
    ] as const;
    for (const name of storeNames) {
      expect(db.objectStoreNames.contains(name)).toBe(true);
    }
    expect(await db.get('tasks', task.taskId)).toEqual(task);
    expect(await db.get('results', result.resultId)).toEqual(result);
    expect(await db.get('checkpoints', checkpoint.taskId)).toEqual(checkpoint);
    const pending = await db.get('migration_state', MIGRATION_STATE_KEY);
    expect(pending?.phase).toBe('pending');
  });

  it('maps legacy records idempotently and keeps ACK timestamps', async () => {
    const task = legacyTask();
    const delivered: ResultRecord = {
      ...legacyResult(),
      deliveredAt: '2026-12-24T00:01:00.000Z',
    };
    const pendingResult = legacyResult({
      resultId: 'legacy-task-1:1:0',
      pageIndex: 1,
      chunkIndex: 0,
      records: [{ platform: 'etsy', externalId: 'b' }],
    });
    const reviewTask = legacyTask({
      taskId: 'legacy-needs-review',
      platform: undefined,
      kind: undefined,
      localOnly: undefined,
      checkpoint: undefined,
      checkpointVersion: undefined,
      attemptId: undefined,
    } as Partial<TaskRecord>);
    const checkpoint: CheckpointRecord = {
      taskId: task.taskId,
      updatedAt: NOW,
      pageIndex: 2,
      cursor: 'page:2',
      url: task.url,
      data: { decision: { pageIndex: 1, done: false } },
    };
    await seedLegacyV1([task, reviewTask], [delivered, pendingResult], [checkpoint]);

    const state = await migrateLegacyStorage({ name: NAME, now: () => NOW });
    expect(state).toMatchObject({
      key: MIGRATION_STATE_KEY,
      version: 2,
      phase: 'completed',
      migratedTasks: 2,
      migratedCheckpoints: 1,
      migratedResults: 2,
      failures: [],
      legacyReadOnly: true,
    });
    expect(state.needsReview).toContain('legacy-needs-review');
    expect(await getMigrationState(NAME)).toEqual(state);

    const executions = await ExecutionStore.open(NAME);
    const executionId = deriveExecutionId(task.taskId, 'attempt-1');
    const execution = await executions.get(executionId);
    expect(executionId).not.toContain('::');
    expect(executionId).not.toContain('etsy');
    expect(execution).toMatchObject({
      executionId,
      taskId: 'legacy-task-1',
      attemptId: 'attempt-1',
      executionType: 'local',
      taskKind: 'quick',
      platform: 'etsy',
      collectorType: 'search',
      status: 'paused',
      localOnly: true,
      checkpointVersion: 2,
    });
    expect(execution?.checkpoint).toMatchObject({
      version: 2,
      currentCursor: 'page:2',
      currentPage: 2,
    });
    expect(execution?.checkpoint?.sequence).toBeGreaterThanOrEqual(2);
    expect(execution?.config).toMatchObject({
      batchIds: ['legacy-batch-1'],
      ackedBatchIndexes: [0, 2],
    });
    expect(execution?.input).toMatchObject({ url: task.url, query: 'test' });

    const needsReview = await executions.get(deriveExecutionId('legacy-needs-review'));
    expect(needsReview).toMatchObject({
      platform: 'unknown',
      needsReview: true,
    });
    expect(needsReview?.reviewReasons).toContain('missing platform');

    const checkpoints = await ExecutionCheckpointStore.open(NAME);
    expect((await checkpoints.get(executionId))?.currentCursor).toBe('page:2');

    const batches = await ResultBatchStore.open(NAME);
    const deliveredBatch = await batches.getByIdempotencyKey(`${executionId}:0:0`);
    expect(deliveredBatch).toMatchObject({
      batchId: delivered.resultId,
      legacyResultId: delivered.resultId,
      pageIndex: 0,
      chunkIndex: 0,
      deliveredAt: delivered.deliveredAt,
      ackedAt: delivered.deliveredAt,
      recordCount: 1,
    });
    const pendingBatch = await batches.getByIdempotencyKey(`${executionId}:1:0`);
    expect(pendingBatch).toMatchObject({
      batchId: pendingResult.resultId,
      pageIndex: 1,
      chunkIndex: 0,
    });
    expect(pendingBatch?.deliveredAt).toBeUndefined();
    expect(pendingBatch?.ackedAt).toBeUndefined();
    expect(await batches.listPendingAck(executionId)).toHaveLength(1);
    expect(execution?.resultBatchIds).toEqual(
      expect.arrayContaining([delivered.resultId, pendingResult.resultId]),
    );

    // Legacy stores remain untouched and readable.
    const db = await getDatabase(NAME);
    expect(await db.count('tasks')).toBe(2);
    expect(await db.count('results')).toBe(2);
    expect(await db.count('checkpoints')).toBe(1);

    // A rerun is idempotent and does not duplicate v2 rows or advance checkpoints.
    const rerun = await migrateLegacyStorage({ name: NAME, now: () => '2026-12-24T00:05:00.000Z' });
    expect(rerun.phase).toBe('completed');
    expect(rerun.migratedTasks).toBe(2);
    expect(rerun.migratedCheckpoints).toBe(1);
    expect(rerun.migratedResults).toBe(2);
    expect(await batches.listByTask(task.taskId)).toHaveLength(2);
    expect((await executions.get(executionId))?.checkpoint?.sequence).toBe(
      execution?.checkpoint?.sequence,
    );
  });
});
