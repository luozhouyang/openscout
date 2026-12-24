import { describe, expect, it } from 'vitest';

import { CheckpointStore } from '../../host/storage/checkpoint-store.ts';
import { ExecutionStore } from '../../host/storage/execution-store.ts';
import { ResultBatchStore } from '../../host/storage/result-batch-store.ts';
import { ResultStore } from '../../host/storage/result-store.ts';
import { TaskStore } from '../../host/storage/task-store.ts';
import { deriveExecutionId } from './execution-model.ts';
import { TaskDispatcher } from './dispatcher.ts';

const NOW = '2026-12-24T00:00:00.000Z';
const NAME = 'execution-dispatcher-integration-test';

describe('TaskDispatcher v2 execution integration', () => {
  it('records execution state, checkpoint and result batch for a collection run', async () => {
    const store = await TaskStore.open(NAME);
    const results = await ResultStore.open(NAME);
    const checkpoints = await CheckpointStore.open(NAME);
    const executions = await ExecutionStore.open(NAME);
    const resultBatches = await ResultBatchStore.open(NAME);
    const dispatcher = new TaskDispatcher({
      store,
      results,
      checkpoints,
      executions,
      resultBatches,
      now: () => NOW,
      extract: async () => ({
        records: [{ platform: 'etsy', externalId: 'a' }],
        pageUrl: 'https://www.etsy.com/search?q=test',
        extractedAt: NOW,
        done: true,
      }),
    });

    const task = await dispatcher.accept({
      taskId: 'task-exec-1',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=test',
      query: 'test',
      attemptId: 'attempt-1',
    });
    const executionId = deriveExecutionId(task.taskId, 'attempt-1');
    expect(executionId).not.toContain('::');
    expect((await executions.get(executionId))?.status).toBe('accepted');

    await dispatcher.run(task.taskId);

    const execution = await executions.get(executionId);
    expect(execution).toMatchObject({
      executionId,
      taskId: 'task-exec-1',
      attemptId: 'attempt-1',
      executionType: 'extension',
      taskKind: 'collection',
      platform: 'etsy',
      collectorType: 'search',
      status: 'completed',
    });
    expect(execution?.checkpoint).toMatchObject({
      currentCursor: 'page:0:done',
      collectedCount: 1,
    });
    expect(execution?.resultBatchIds).toHaveLength(1);

    const batch = await resultBatches.getByKey(executionId, 0, 0);
    expect(batch).toMatchObject({
      batchId: execution?.resultBatchIds[0],
      taskId: 'task-exec-1',
      executionId,
      pageIndex: 0,
      chunkIndex: 0,
      isFinal: true,
      recordCount: 1,
      legacyResultId: 'task-exec-1:0:0',
    });
    expect(batch?.records).toEqual([{ platform: 'etsy', externalId: 'a' }]);
  });

  it('mirrors pause and cancel transitions into the execution record', async () => {
    const store = await TaskStore.open(NAME);
    const executions = await ExecutionStore.open(NAME);
    const dispatcher = new TaskDispatcher({
      store,
      executions,
      now: () => NOW,
    });
    const task = await dispatcher.accept({
      taskId: 'task-exec-2',
      platform: 'etsy',
      action: 'reviews',
      url: 'https://www.etsy.com/search?q=test',
      attemptId: 'attempt-2',
    });

    await dispatcher.pause(task.taskId);
    const executionId = deriveExecutionId(task.taskId, 'attempt-2');
    expect((await executions.get(executionId))?.status).toBe('paused');
    await dispatcher.cancel(task.taskId);
    expect((await executions.get(executionId))?.status).toBe('cancelled');
  });
});
