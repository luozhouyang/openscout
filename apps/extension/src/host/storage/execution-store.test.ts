import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';

import {
  deriveExecutionId,
  type ExecutionCheckpoint,
  type ExtensionExecutionRecord,
} from '../../runtime/task/execution-model.ts';
import { ExecutionCheckpointStore } from './checkpoint-store.ts';
import { ExecutionStore } from './execution-store.ts';

const NOW = '2026-12-24T00:00:00.000Z';
const NAME = 'execution-store-test';

function checkpoint(
  version: number,
  sequence: number,
  overrides: Partial<ExecutionCheckpoint> = {},
): ExecutionCheckpoint {
  return {
    version,
    sequence,
    currentPage: sequence,
    currentCursor: `page:${sequence}`,
    collectedCount: sequence * 2,
    updatedAt: NOW,
    ...overrides,
  };
}

function execution(
  executionId: string,
  overrides: Partial<ExtensionExecutionRecord> = {},
): ExtensionExecutionRecord {
  return {
    executionId,
    taskId: 'task-1',
    attemptId: 'attempt-1',
    executionType: 'extension',
    taskKind: 'collection',
    platform: 'etsy',
    collectorType: 'search',
    status: 'accepted',
    sessionId: '',
    input: { url: 'https://www.etsy.com/search?q=test' },
    config: { maxPages: 5 },
    resultBatchIds: [],
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

describe('ExecutionStore', () => {
  it('upserts monotonically and merges checkpoints by version then sequence', async () => {
    const store = await ExecutionStore.open(NAME);
    const checkpointStore = await ExecutionCheckpointStore.open(NAME);
    const executionId = deriveExecutionId('task-1', 'attempt-1');

    const created = await store.upsert(execution(executionId, { checkpoint: checkpoint(1, 2) }));
    expect(created.checkpoint).toMatchObject({ version: 1, sequence: 2 });
    expect(created.checkpointVersion).toBe(1);

    const newer = await store.upsert(
      execution(executionId, {
        status: 'running',
        checkpoint: checkpoint(1, 5, { collectedCount: 10 }),
      }),
    );
    expect(newer.status).toBe('running');
    expect(newer.checkpoint).toMatchObject({
      version: 1,
      sequence: 5,
      collectedCount: 10,
    });

    const stale = await store.upsert(
      execution(executionId, {
        status: 'paused',
        checkpoint: checkpoint(1, 4, { collectedCount: 999 }),
      }),
    );
    expect(stale.status).toBe('paused');
    expect(stale.checkpoint?.sequence).toBe(5);
    expect(stale.checkpoint?.collectedCount).toBe(10);

    const newerVersion = await store.upsert(
      execution(executionId, {
        checkpoint: checkpoint(2, 1, { collectedCount: 12 }),
      }),
    );
    expect(newerVersion.checkpoint).toMatchObject({
      version: 2,
      sequence: 1,
      collectedCount: 12,
    });
    expect(newerVersion.checkpointVersion).toBe(2);

    const lowerVersion = await store.upsert(
      execution(executionId, {
        checkpoint: checkpoint(1, 99, { collectedCount: 500 }),
      }),
    );
    expect(lowerVersion.checkpoint).toMatchObject({ version: 2, sequence: 1 });

    const storedCheckpoint = await checkpointStore.get(executionId);
    expect(storedCheckpoint).toMatchObject({
      executionId,
      taskId: 'task-1',
      version: 2,
      sequence: 1,
    });
    const storedExecution = await store.get(executionId);
    expect(
      storedExecution?.checkpoint !== undefined && 'executionId' in storedExecution.checkpoint,
    ).toBe(false);
  });

  it('inherits the latest checkpoint when a new attempt starts', async () => {
    const store = await ExecutionStore.open(NAME);
    const firstId = deriveExecutionId('task-2', 'attempt-1');
    const secondId = deriveExecutionId('task-2', 'attempt-2');

    await store.upsert(
      execution(firstId, {
        taskId: 'task-2',
        attemptId: 'attempt-1',
        status: 'failed',
        checkpoint: checkpoint(2, 7, { collectedCount: 14 }),
      }),
    );
    const second = await store.upsert(
      execution(secondId, {
        taskId: 'task-2',
        attemptId: 'attempt-2',
        status: 'accepted',
      }),
    );

    expect(second.executionId).toBe(secondId);
    expect(second.checkpoint).toMatchObject({
      version: 2,
      sequence: 7,
      collectedCount: 14,
    });
    expect(second.checkpointVersion).toBe(2);
    expect(await store.latestByTask('task-2')).toBeDefined();
  });

  it('updates checkpoints monotonically and records batch ids once', async () => {
    const store = await ExecutionStore.open(NAME);
    const checkpointStore = await ExecutionCheckpointStore.open(NAME);
    const executionId = deriveExecutionId('task-3', 'attempt-1');
    await store.upsert(execution(executionId, { taskId: 'task-3' }));

    const updated = await store.updateCheckpoint(
      executionId,
      checkpoint(1, 3, { updatedAt: '2026-12-24T00:03:00.000Z' }),
    );
    expect(updated?.checkpoint).toMatchObject({ version: 1, sequence: 3 });
    expect(updated?.checkpointVersion).toBe(1);

    const stale = await store.updateCheckpoint(executionId, checkpoint(1, 2));
    expect(stale?.checkpoint?.sequence).toBe(3);
    expect((await checkpointStore.get(executionId))?.sequence).toBe(3);

    const advanced = await store.updateCheckpoint(executionId, checkpoint(1, 4));
    expect(advanced?.checkpoint?.sequence).toBe(4);

    await store.recordBatch(executionId, 'batch-1');
    await store.recordBatch(executionId, 'batch-1');
    await store.recordBatch(executionId, 'batch-2');
    expect((await store.get(executionId))?.resultBatchIds).toEqual(['batch-1', 'batch-2']);

    await store.delete(executionId);
    expect(await store.get(executionId)).toBeUndefined();
    expect(await checkpointStore.get(executionId)).toBeUndefined();
  });
});
