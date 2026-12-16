import { AppError } from '@product-scout/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { taskDefaults } from './model.ts';

import { CheckpointStore } from '../../host/storage/checkpoint-store.ts';
import type { TaskRecord } from '../../host/storage/db.ts';
import { ResultStore } from '../../host/storage/result-store.ts';
import { TaskStore } from '../../host/storage/task-store.ts';
import { CheckpointManager, isDoneCheckpoint, parsePageCheckpoint } from './checkpoints.ts';
import { TaskDispatcher, taskCompletedEnvelope, taskFailedEnvelope } from './dispatcher.ts';

const NOW = '2026-12-07T00:00:00.000Z';

let store: TaskStore;
let dispatcher: TaskDispatcher;
let changes: TaskRecord[];

beforeEach(async () => {
  store = await TaskStore.open('dispatcher-test');
  await store.clear();
  changes = [];
  dispatcher = new TaskDispatcher({
    store,
    now: () => NOW,
    onChange: (task) => {
      changes.push(task);
    },
  });
});

function input(taskId = 'task-1') {
  return {
    taskId,
    platform: 'etsy' as const,
    action: 'search' as const,
    url: 'https://www.etsy.com/search?q=test',
    query: 'test',
  };
}

describe('TaskDispatcher', () => {
  it('accepts a task, persists before notifying, and is idempotent', async () => {
    const task = await dispatcher.accept(input());
    expect(task).toMatchObject({ taskId: 'task-1', status: 'accepted', recordsCollected: 0 });
    expect(await store.get('task-1')).toMatchObject({ status: 'accepted' });
    expect(changes).toHaveLength(1);

    const again = await dispatcher.accept(input());
    expect(again.status).toBe('accepted');
    // Duplicate active deliveries re-notify so the background can re-ack.
    expect(changes).toHaveLength(2);
    expect(await store.count()).toBe(1);
  });

  it('re-notifies a duplicate running task without resetting progress', async () => {
    await dispatcher.accept(input('active-running'));
    await dispatcher.markRunning('active-running');
    await dispatcher.recordProgress('active-running', {
      recordsCollected: 4,
      resultCount: 1,
      checkpoint: 'page:1',
    });
    changes = [];

    const again = await dispatcher.accept({ ...input('active-running'), mode: 'resume' });

    expect(again).toMatchObject({
      status: 'running',
      recordsCollected: 4,
      checkpoint: 'page:1',
    });
    expect(changes).toHaveLength(1);
    expect(changes[0]?.updatedAt).toBe(again.updatedAt);
  });

  it('resumes a failed task preserving results/checkpoint and only rerun deletes them', async () => {
    const results = await ResultStore.open('dispatcher-test');
    const checkpoints = await CheckpointStore.open('dispatcher-test');
    const taskId = 'resume-failed';
    const failure = {
      code: 'RATE_LIMITED',
      kind: 'rate_limited' as const,
      message: 'slow down',
      stage: 'pacing',
      retryable: true,
      retryAfterMs: 5_000,
      attempt: 1,
    };
    await store.put({
      ...taskDefaults(),
      taskId,
      status: 'failed',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=art',
      checkpoint: 'page:2',
      recordsCollected: 1,
      resultCount: 1,
      error: 'slow down',
      errorCode: 'RATE_LIMITED',
      failure,
      attemptId: 'attempt-old',
      updatedAt: NOW,
    });
    await results.ingest({
      taskId,
      platform: 'etsy',
      pageUrl: 'https://www.etsy.com/search?q=art',
      records: [{ platform: 'etsy', externalId: 'a' }],
      extractedAt: NOW,
      pageIndex: 0,
      chunkIndex: 0,
      warnings: [],
    });
    await checkpoints.save({ taskId, updatedAt: NOW, pageIndex: 2, cursor: 'page:2' });

    const runner = new TaskDispatcher({ store, results, checkpoints, now: () => NOW });

    const resumed = await runner.accept({
      ...input(taskId),
      mode: 'resume',
      attemptId: 'attempt-new',
      checkpoint: 'page:0',
    });

    expect(resumed).toMatchObject({
      status: 'accepted',
      recordsCollected: 1,
      resultCount: 1,
      checkpoint: 'page:2',
      attemptId: 'attempt-new',
      acceptedAt: NOW,
    });
    expect(resumed.error).toBeUndefined();
    expect(resumed.errorCode).toBeUndefined();
    expect(resumed.failure).toBeUndefined();
    expect(await results.listByTask(taskId)).toHaveLength(1);
    expect(await checkpoints.get(taskId)).toMatchObject({ pageIndex: 2 });

    // Rerun is the only mode that clears persisted results and checkpoints.
    await store.update(taskId, {
      status: 'failed',
      error: 'slow down',
      errorCode: 'RATE_LIMITED',
      failure,
    });
    const rerun = await runner.accept({
      ...input(taskId),
      mode: 'rerun',
      attemptId: 'attempt-rerun',
    });

    expect(rerun).toMatchObject({
      status: 'accepted',
      recordsCollected: 0,
      resultCount: 0,
      attemptId: 'attempt-rerun',
    });
    expect(rerun.checkpoint).toBeUndefined();
    expect(rerun.error).toBeUndefined();
    expect(rerun.errorCode).toBeUndefined();
    expect(rerun.failure).toBeUndefined();
    expect(await results.listByTask(taskId)).toEqual([]);
    expect(await checkpoints.get(taskId)).toBeUndefined();
  });

  it('resumes a paused task preserving results/checkpoint and clearing failure state', async () => {
    const results = await ResultStore.open('dispatcher-test');
    const checkpoints = await CheckpointStore.open('dispatcher-test');
    const taskId = 'resume-paused';
    const failure = {
      code: 'RATE_LIMITED',
      kind: 'rate_limited' as const,
      message: 'slow down',
      stage: 'pacing',
      retryable: true,
      retryAfterMs: 5_000,
      attempt: 1,
    };
    await store.put({
      ...taskDefaults(),
      taskId,
      status: 'paused',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=art',
      checkpoint: 'page:2',
      recordsCollected: 1,
      resultCount: 1,
      error: 'paused after a failure',
      errorCode: 'RATE_LIMITED',
      failure,
      attemptId: 'attempt-old',
      acceptedAt: '2026-12-06T00:00:00.000Z',
      updatedAt: NOW,
    });
    await results.ingest({
      taskId,
      platform: 'etsy',
      pageUrl: 'https://www.etsy.com/search?q=art',
      records: [{ platform: 'etsy', externalId: 'a' }],
      extractedAt: NOW,
      pageIndex: 0,
      chunkIndex: 0,
      warnings: [],
    });
    await checkpoints.save({ taskId, updatedAt: NOW, pageIndex: 2, cursor: 'page:2' });

    const notifications: TaskRecord[] = [];
    const runner = new TaskDispatcher({
      store,
      results,
      checkpoints,
      now: () => NOW,
      onChange: (task) => {
        notifications.push(task);
      },
    });

    const resumed = await runner.accept({
      ...input(taskId),
      mode: 'resume',
      attemptId: 'attempt-new',
      checkpoint: 'page:0',
    });

    expect(resumed).toMatchObject({
      status: 'accepted',
      recordsCollected: 1,
      resultCount: 1,
      checkpoint: 'page:2',
      attemptId: 'attempt-new',
      acceptedAt: NOW,
      updatedAt: NOW,
    });
    expect(resumed.error).toBeUndefined();
    expect(resumed.errorCode).toBeUndefined();
    expect(resumed.failure).toBeUndefined();
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({ status: 'accepted', attemptId: 'attempt-new' });
    expect(await results.listByTask(taskId)).toHaveLength(1);
    expect(await checkpoints.get(taskId)).toMatchObject({ pageIndex: 2, cursor: 'page:2' });
  });

  it('explicit rerun resets paused and accepted tasks and clears results/checkpoints', async () => {
    const results = await ResultStore.open('dispatcher-test');
    const checkpoints = await CheckpointStore.open('dispatcher-test');
    const runner = new TaskDispatcher({
      store,
      results,
      checkpoints,
      now: () => NOW,
    });

    for (const status of ['paused', 'accepted'] as const) {
      const taskId = `rerun-${status}`;
      const failure = {
        code: 'EXTRACTION_FAILED',
        kind: 'transient' as const,
        message: 'old failure',
        stage: 'extracting',
        retryable: true,
        attempt: 1,
      };
      await store.put({
        ...taskDefaults(),
        taskId,
        status,
        platform: 'etsy',
        action: 'search',
        url: 'https://www.etsy.com/search?q=art',
        checkpoint: 'page:2',
        recordsCollected: 3,
        resultCount: 1,
        error: 'old failure',
        errorCode: 'EXTRACTION_FAILED',
        failure,
        attemptId: 'attempt-old',
        updatedAt: NOW,
      });
      await results.ingest({
        taskId,
        platform: 'etsy',
        pageUrl: 'https://www.etsy.com/search?q=art',
        records: [{ platform: 'etsy', externalId: 'a' }],
        extractedAt: NOW,
        pageIndex: 0,
        chunkIndex: 0,
        warnings: [],
      });
      await checkpoints.save({ taskId, updatedAt: NOW, pageIndex: 2, cursor: 'page:2' });

      const reset = await runner.accept({
        ...input(taskId),
        mode: 'rerun',
        attemptId: 'attempt-new',
      });

      expect(reset).toMatchObject({
        taskId,
        status: 'accepted',
        recordsCollected: 0,
        resultCount: 0,
        attemptId: 'attempt-new',
        acceptedAt: NOW,
        updatedAt: NOW,
      });
      expect(reset.checkpoint).toBeUndefined();
      expect(reset.error).toBeUndefined();
      expect(reset.errorCode).toBeUndefined();
      expect(reset.failure).toBeUndefined();
      expect(await results.listByTask(taskId)).toEqual([]);
      expect(await checkpoints.get(taskId)).toBeUndefined();
    }
  });

  it('rerun while running invalidates the old runner so it cannot write into the reset pass', async () => {
    const results = await ResultStore.open('dispatcher-test');
    const checkpoints = await CheckpointStore.open('dispatcher-test');
    const taskId = 'rerun-running';
    let signalStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    let releaseExtract: (() => void) | undefined;
    const extract = vi.fn(async () => {
      signalStarted?.();
      await new Promise<void>((resolve) => {
        releaseExtract = resolve;
      });
      return {
        records: [{ platform: 'etsy', externalId: 'stale' }],
        warnings: [],
        nextCheckpoint: 'page:1',
      };
    });
    await store.put({
      ...taskDefaults(),
      taskId,
      status: 'accepted',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=art',
      checkpoint: 'page:1',
      recordsCollected: 1,
      resultCount: 1,
      attemptId: 'attempt-old',
      updatedAt: NOW,
    });
    await results.ingest({
      taskId,
      platform: 'etsy',
      pageUrl: 'https://www.etsy.com/search?q=art',
      records: [{ platform: 'etsy', externalId: 'old' }],
      extractedAt: NOW,
      pageIndex: 0,
      chunkIndex: 0,
      warnings: [],
    });
    await checkpoints.save({ taskId, updatedAt: NOW, pageIndex: 1, cursor: 'page:1' });
    const runner = new TaskDispatcher({
      store,
      results,
      checkpoints,
      now: () => NOW,
      extract,
    });

    const oldRun = runner.run(taskId);
    await started;
    expect((await store.get(taskId))?.status).toBe('running');

    const reset = await runner.accept({
      ...input(taskId),
      mode: 'rerun',
      attemptId: 'attempt-new',
    });
    expect(reset).toMatchObject({
      status: 'accepted',
      recordsCollected: 0,
      resultCount: 0,
      attemptId: 'attempt-new',
    });
    expect(reset.checkpoint).toBeUndefined();
    expect(await results.listByTask(taskId)).toEqual([]);
    expect(await checkpoints.get(taskId)).toBeUndefined();

    releaseExtract?.();
    const afterOldRun = await oldRun;
    expect(afterOldRun).toMatchObject({ status: 'accepted', recordsCollected: 0 });
    expect(await results.listByTask(taskId)).toEqual([]);
    expect(await checkpoints.get(taskId)).toBeUndefined();
    expect((await store.get(taskId))?.checkpoint).toBeUndefined();
  });

  it('stores a structured failure for extraction errors', async () => {
    await store.put({
      ...taskDefaults(),
      taskId: 'structured-fail',
      status: 'running',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=art',
      checkpoint: 'page:0',
      recordsCollected: 0,
      attemptId: 'attempt-fail',
      updatedAt: NOW,
    });
    const extract = vi.fn().mockRejectedValue(
      Object.assign(new Error('blocked'), {
        code: 'EXTRACTION_FAILED',
        retryable: true,
        context: { reason: 'captcha', platform: 'etsy', pageIndex: 0 },
      }),
    );
    const runner = new TaskDispatcher({ store, now: () => NOW, extract, maxAttempts: 1 });

    await runner.run('structured-fail');

    const failed = await store.get('structured-fail');
    expect(failed?.errorCode).toBe('CAPTCHA');
    expect(failed?.failure).toMatchObject({
      code: 'CAPTCHA',
      kind: 'needs_user',
      message: 'blocked',
      stage: 'extracting',
      retryable: false,
      attempt: 1,
      pageIndex: 0,
      platform: 'etsy',
    });
    expect(taskFailedEnvelope(failed!, 'blocked', NOW)).toMatchObject({
      type: 'task.failed',
      payload: {
        taskId: 'structured-fail',
        error: 'blocked',
        errorCode: 'CAPTCHA',
        attemptId: 'attempt-fail',
        checkpoint: 'page:0',
        failure: { code: 'CAPTCHA', kind: 'needs_user' },
      },
    });
  });

  it('records retryAfterMs and rate_limited kind for pacing failures', async () => {
    await store.put({
      ...taskDefaults(),
      taskId: 'rate-pacing',
      status: 'accepted',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=art',
      checkpoint: 'page:0',
      recordsCollected: 0,
      attemptId: 'attempt-rate',
      updatedAt: NOW,
    });
    const extract = vi.fn();
    const beforePage = vi.fn(async () => {
      throw new AppError('RATE_LIMITED', 'Platform cooldown until later', {
        retryable: true,
        context: { platform: 'etsy', retryAfterMs: 60_000 },
      });
    });
    const runner = new TaskDispatcher({ store, now: () => NOW, extract, beforePage });

    await runner.run('rate-pacing');

    expect(extract).not.toHaveBeenCalled();
    const failed = await store.get('rate-pacing');
    expect(failed?.errorCode).toBe('RATE_LIMITED');
    expect(failed?.failure).toMatchObject({
      code: 'RATE_LIMITED',
      kind: 'rate_limited',
      retryable: true,
      retryAfterMs: 60_000,
      stage: 'pacing',
      attempt: 1,
      pageIndex: 0,
      platform: 'etsy',
    });
    expect(taskFailedEnvelope(failed!, 'Platform cooldown until later', NOW)).toMatchObject({
      payload: {
        errorCode: 'RATE_LIMITED',
        attemptId: 'attempt-rate',
        checkpoint: 'page:0',
        retryAfterMs: 60_000,
        failure: { kind: 'rate_limited', retryAfterMs: 60_000 },
      },
    });
  });

  it('transitions pause → resume → cancel and ignores invalid transitions', async () => {
    await dispatcher.accept(input());

    expect((await dispatcher.pause('task-1'))?.status).toBe('paused');
    // Pausing again is a no-op, not an error.
    expect((await dispatcher.pause('task-1'))?.status).toBe('paused');
    expect((await dispatcher.resume('task-1'))?.status).toBe('accepted');
    expect((await dispatcher.cancel('task-1'))?.status).toBe('cancelled');
    expect((await dispatcher.cancel('task-1'))?.status).toBe('cancelled');
    expect((await dispatcher.pause('task-1'))?.status).toBe('cancelled');
    expect((await dispatcher.resume('task-1'))?.status).toBe('cancelled');
  });

  it('re-accepting a terminal task resets it for an explicit rerun', async () => {
    await dispatcher.accept(input('rerun-1'));
    await dispatcher.markRunning('rerun-1');
    await dispatcher.recordProgress('rerun-1', { recordsCollected: 9, resultCount: 3 });
    await dispatcher.completeOnce('rerun-1');

    const duplicate = await dispatcher.accept(input('rerun-1'));
    expect(duplicate).toMatchObject({ taskId: 'rerun-1', status: 'completed' });
    expect(await store.get('rerun-1')).toMatchObject({
      status: 'completed',
      recordsCollected: 9,
    });

    const rerun = await dispatcher.accept({ ...input('rerun-1'), rerun: true });
    expect(rerun).toMatchObject({
      taskId: 'rerun-1',
      status: 'accepted',
      recordsCollected: 0,
      resultCount: 0,
    });
    expect(await store.get('rerun-1')).toMatchObject({
      status: 'accepted',
      recordsCollected: 0,
    });
  });

  it('returns undefined for an unknown task', async () => {
    expect(await dispatcher.pause('missing')).toBeUndefined();
    expect(await dispatcher.cancel('missing')).toBeUndefined();
    expect(await dispatcher.recordProgress('missing', { recordsCollected: 1 })).toBeUndefined();
  });

  it('does not lose concurrent state transitions', async () => {
    await dispatcher.accept(input());
    await dispatcher.markRunning('task-1');

    // Both mutations run against the same task at once; IndexedDB must
    // serialize them instead of resurrecting the earlier status.
    await Promise.all([
      dispatcher.pause('task-1'),
      dispatcher.recordProgress('task-1', { recordsCollected: 5, resultCount: 1 }),
      dispatcher.cancel('task-1'),
    ]);

    const stored = await store.get('task-1');
    expect(stored?.status).toBe('cancelled');

    // A progress write after cancellation must not resurrect the task.
    await dispatcher.recordProgress('task-1', { recordsCollected: 99 });
    expect((await store.get('task-1'))?.status).toBe('cancelled');
    expect((await store.get('task-1'))?.recordsCollected).not.toBe(99);
  });

  it('only notifies after the state is readable from the store', async () => {
    let resolveSeen: (task: TaskRecord | undefined) => void = () => undefined;
    const seen = new Promise<TaskRecord | undefined>((resolve) => {
      resolveSeen = resolve;
    });
    dispatcher = new TaskDispatcher({
      store,
      now: () => NOW,
      onChange: (task) => {
        void store.get(task.taskId).then(resolveSeen);
      },
    });

    await dispatcher.accept(input());
    await expect(seen).resolves.toMatchObject({ status: 'accepted' });
  });

  it('builds a task.completed envelope after the terminal state is persisted', async () => {
    await dispatcher.accept(input());
    await dispatcher.markRunning('task-1');
    const task = await dispatcher.complete('task-1');

    expect(task).toMatchObject({ status: 'completed' });
    expect(await store.get('task-1')).toMatchObject({ status: 'completed' });
    expect(taskCompletedEnvelope(task!, NOW)).toMatchObject({
      version: '1',
      type: 'task.completed',
      timestamp: NOW,
      source: 'extension',
      target: 'desktop',
      correlationId: 'task-1',
      payload: { taskId: 'task-1' },
    });
  });

  it('persists a failure error code and carries it on task.failed', async () => {
    await dispatcher.accept(input());
    await dispatcher.markRunning('task-1');

    const outcome = await dispatcher.failOnce('task-1', 'page blocked', 'EXTRACTION_FAILED');
    expect(outcome).toMatchObject({
      changed: true,
      task: { status: 'failed', error: 'page blocked', errorCode: 'EXTRACTION_FAILED' },
    });

    expect(await store.get('task-1')).toMatchObject({
      status: 'failed',
      errorCode: 'EXTRACTION_FAILED',
    });
    expect(taskFailedEnvelope(outcome!.task, 'page blocked', NOW)).toMatchObject({
      type: 'task.failed',
      payload: { taskId: 'task-1', error: 'page blocked', errorCode: 'EXTRACTION_FAILED' },
    });
  });

  it('resumes from the stored checkpoint instead of restarting', async () => {
    await store.put({
      ...taskDefaults(),
      taskId: 'resume-1',
      status: 'paused',
      checkpoint: 'page:3',
      recordsCollected: 60,
      updatedAt: NOW,
    });

    const extract = vi.fn().mockResolvedValue({ records: [], warnings: [] });
    const runner = new TaskDispatcher({ store, now: () => NOW, extract });
    await runner.resume('resume-1');

    expect(extract).toHaveBeenCalledWith(
      expect.objectContaining({ checkpoint: 'page:3', pageIndex: 3 }),
    );
    const finished = await store.get('resume-1');
    expect(finished).toMatchObject({ status: 'completed' });
    expect(isDoneCheckpoint(finished?.checkpoint)).toBe(true);
  });

  it('stops on rate limit and persists the error code without retrying', async () => {
    await store.put({
      ...taskDefaults(),
      taskId: 'rate-1',
      status: 'running',
      recordsCollected: 0,
      updatedAt: NOW,
    });
    const extract = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error('429'), { code: 'RATE_LIMITED' }));
    const runner = new TaskDispatcher({ store, now: () => NOW, extract });

    await runner.run('rate-1');

    expect(extract).toHaveBeenCalledTimes(1);
    expect(await store.get('rate-1')).toMatchObject({
      status: 'failed',
      errorCode: 'RATE_LIMITED',
    });
  });

  it('persists every page, advances the checkpoint and dedupes by page index', async () => {
    const results = await ResultStore.open('dispatcher-test');
    const checkpoints = await CheckpointStore.open('dispatcher-test');
    await store.put({
      ...taskDefaults(),
      taskId: 'page-1',
      status: 'accepted',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=art',
      recordsCollected: 0,
      createdAt: NOW,
      updatedAt: NOW,
    });

    const extract = vi
      .fn()
      .mockResolvedValueOnce({
        records: [{ externalId: 'a' }],
        warnings: [],
        nextCheckpoint: 'page:1',
      })
      .mockResolvedValueOnce({
        records: [{ externalId: 'b' }],
        warnings: [],
        nextCheckpoint: 'page:0',
      });
    const runner = new TaskDispatcher({
      store,
      results,
      checkpoints,
      now: () => NOW,
      extract,
    });

    await runner.run('page-1');

    expect(extract).toHaveBeenNthCalledWith(1, expect.objectContaining({ pageIndex: 0 }));
    expect(extract).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ pageIndex: 1, checkpoint: 'page:1' }),
    );
    // A backwards checkpoint must never cause the same page to be collected twice.
    expect(extract).toHaveBeenCalledTimes(2);

    expect(await store.get('page-1')).toMatchObject({
      status: 'completed',
      recordsCollected: 2,
      resultCount: 2,
    });
    const checkpoint = await checkpoints.get('page-1');
    expect(checkpoint?.pageIndex).toBe(1);
    expect(checkpoint?.cursor).toBe('page:1:done');
    expect(isDoneCheckpoint((await store.get('page-1'))?.checkpoint)).toBe(true);
    const rows = await results.listByTask('page-1');
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.pageIndex === 0)?.nextCheckpoint).toBe('page:1');
    expect(rows.find((row) => row.pageIndex === 1)?.nextCheckpoint).toBeUndefined();
  });

  it('retries transient failures with exponential backoff', async () => {
    await store.put({
      ...taskDefaults(),
      taskId: 'retry-1',
      status: 'accepted',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=art',
      recordsCollected: 0,
      createdAt: NOW,
      updatedAt: NOW,
    });

    const extract = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error('temporary'), { code: 'BROWSER_DISCONNECTED', retryable: true }),
      )
      .mockRejectedValueOnce(
        Object.assign(new Error('temporary'), { code: 'BROWSER_DISCONNECTED', retryable: true }),
      )
      .mockResolvedValueOnce({ records: [], warnings: [] });
    const sleep = vi.fn(async () => undefined);
    const runner = new TaskDispatcher({
      store,
      now: () => NOW,
      extract,
      sleep,
      retryBaseDelayMs: 100,
    });

    await runner.run('retry-1');

    expect(extract).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenNthCalledWith(1, 100);
    expect(sleep).toHaveBeenNthCalledWith(2, 200);
    expect(await store.get('retry-1')).toMatchObject({ status: 'completed' });
  });

  it('finishes the current page before honouring a pause', async () => {
    const results = await ResultStore.open('dispatcher-test');
    await store.put({
      ...taskDefaults(),
      taskId: 'pause-1',
      status: 'accepted',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=art',
      recordsCollected: 0,
      createdAt: NOW,
      updatedAt: NOW,
    });

    let runner: TaskDispatcher | undefined;
    const extract = vi.fn(async () => {
      await runner?.pause('pause-1');
      return { records: [{ externalId: 'a' }], warnings: [], nextCheckpoint: 'page:1' };
    });
    runner = new TaskDispatcher({ store, results, now: () => NOW, extract });

    await runner.run('pause-1');

    expect(extract).toHaveBeenCalledTimes(1);
    expect(await store.get('pause-1')).toMatchObject({
      status: 'paused',
      recordsCollected: 1,
    });
    expect(await results.listByTask('pause-1')).toHaveLength(1);
  });

  it('completes on resume after a last-page pause without extracting an extra page', async () => {
    const results = await ResultStore.open('dispatcher-test');
    const checkpoints = await CheckpointStore.open('dispatcher-test');
    await store.put({
      ...taskDefaults(),
      taskId: 'last-pause',
      status: 'accepted',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=art',
      recordsCollected: 0,
      createdAt: NOW,
      updatedAt: NOW,
    });

    let runner: TaskDispatcher | undefined;
    const extract = vi.fn(async () => {
      await runner?.pause('last-pause');
      return { records: [{ externalId: 'a' }], warnings: [] };
    });
    runner = new TaskDispatcher({ store, results, checkpoints, now: () => NOW, extract });

    await runner.run('last-pause');

    expect(extract).toHaveBeenCalledTimes(1);
    expect(await store.get('last-pause')).toMatchObject({ status: 'paused' });
    expect((await checkpoints.get('last-pause'))?.cursor).toBe('page:0:done');

    await runner.resume('last-pause');

    // The done decision was committed with the page, so resume completes
    // without inventing page:1.
    expect(extract).toHaveBeenCalledTimes(1);
    expect(await store.get('last-pause')).toMatchObject({
      status: 'completed',
      recordsCollected: 1,
    });
  });

  it('continues from a persisted decision and preserves an opaque cursor', async () => {
    const results = await ResultStore.open('dispatcher-test');
    const checkpoints = await CheckpointStore.open('dispatcher-test');
    await store.put({
      ...taskDefaults(),
      taskId: 'opaque-1',
      status: 'accepted',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=art',
      checkpoint: 'page:0',
      recordsCollected: 0,
      createdAt: NOW,
      updatedAt: NOW,
    });

    const manager = new CheckpointManager(checkpoints, () => NOW);
    await manager.beginPage('opaque-1', 0, { cursor: 'page:0' });
    await manager.saveDecision(
      'opaque-1',
      0,
      { pageIndex: 0, done: false, nextCheckpoint: 'opaque-token-1' },
      { cursor: 'page:0' },
    );
    await results.ingest({
      taskId: 'opaque-1',
      platform: 'etsy',
      pageUrl: 'https://www.etsy.com/search?q=art',
      records: [{ externalId: 'a' }],
      extractedAt: NOW,
      pageIndex: 0,
      chunkIndex: 0,
      warnings: [],
      checkpoint: 'opaque-token-1',
    });

    const extract = vi.fn().mockResolvedValue({
      records: [{ externalId: 'b' }],
      warnings: [],
      nextCheckpoint: 'page:1',
    });
    const runner = new TaskDispatcher({
      store,
      results,
      checkpoints,
      now: () => NOW,
      extract,
    });

    await runner.run('opaque-1');

    expect(extract).toHaveBeenCalledTimes(1);
    expect(extract).toHaveBeenCalledWith(
      expect.objectContaining({ pageIndex: 1, checkpoint: 'opaque-token-1' }),
    );
    expect(await store.get('opaque-1')).toMatchObject({
      status: 'completed',
      recordsCollected: 2,
      resultCount: 2,
    });
    expect((await checkpoints.get('opaque-1'))?.cursor).toBe('page:1:done');
  });

  it('re-extracts an unresolved page but keeps one chunk row after a crash', async () => {
    const results = await ResultStore.open('dispatcher-test');
    const checkpoints = await CheckpointStore.open('dispatcher-test');
    await store.put({
      ...taskDefaults(),
      taskId: 'replay-1',
      status: 'accepted',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=art',
      checkpoint: 'page:0',
      recordsCollected: 1,
      resultCount: 1,
      createdAt: NOW,
      updatedAt: NOW,
    });
    const manager = new CheckpointManager(checkpoints, () => NOW);
    await manager.beginPage('replay-1', 0, { cursor: 'page:0' });
    await results.ingest({
      taskId: 'replay-1',
      platform: 'etsy',
      pageUrl: 'https://www.etsy.com/search?q=art',
      records: [{ externalId: 'a' }],
      extractedAt: NOW,
      pageIndex: 0,
      chunkIndex: 0,
      warnings: [],
    });

    const extract = vi.fn().mockResolvedValue({
      records: [{ externalId: 'a' }],
      warnings: [],
    });
    const runner = new TaskDispatcher({
      store,
      results,
      checkpoints,
      now: () => NOW,
      extract,
    });

    await runner.run('replay-1');

    // The chunk was written before the decision, so this is the crash window:
    // the same page is re-extracted and deduped by its deterministic chunk id.
    expect(extract).toHaveBeenCalledTimes(1);
    expect(extract).toHaveBeenCalledWith(expect.objectContaining({ pageIndex: 0 }));
    expect(await results.listByTask('replay-1')).toHaveLength(1);
    expect(await store.get('replay-1')).toMatchObject({
      status: 'completed',
      recordsCollected: 1,
      resultCount: 1,
    });
    expect(isDoneCheckpoint((await store.get('replay-1'))?.checkpoint)).toBe(true);
  });

  it('honours an explicit non-retryable flag', async () => {
    await store.put({
      ...taskDefaults(),
      taskId: 'flag-1',
      status: 'running',
      recordsCollected: 0,
      updatedAt: NOW,
    });
    const extract = vi
      .fn()
      .mockRejectedValue(
        Object.assign(new Error('internal exploded'), { code: 'INTERNAL_ERROR', retryable: false }),
      );
    const runner = new TaskDispatcher({ store, now: () => NOW, extract });

    await runner.run('flag-1');

    expect(extract).toHaveBeenCalledTimes(1);
    expect(await store.get('flag-1')).toMatchObject({
      status: 'failed',
      errorCode: 'INTERNAL_ERROR',
    });
  });

  it('rejects multi-chunk pages explicitly instead of dropping chunks', async () => {
    await store.put({
      ...taskDefaults(),
      taskId: 'multi-1',
      status: 'accepted',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=art',
      recordsCollected: 0,
      createdAt: NOW,
      updatedAt: NOW,
    });
    const extract = vi.fn().mockResolvedValue({
      records: [{ externalId: 'a' }],
      warnings: [],
      chunkIndex: 1,
      totalChunks: 2,
    });
    const runner = new TaskDispatcher({ store, now: () => NOW, extract });

    await runner.run('multi-1');

    expect(extract).toHaveBeenCalledTimes(1);
    expect(await store.get('multi-1')).toMatchObject({ status: 'failed' });
  });

  it('stops after cancel without deleting collected results', async () => {
    const results = await ResultStore.open('dispatcher-test');
    await store.put({
      ...taskDefaults(),
      taskId: 'cancel-1',
      status: 'accepted',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=art',
      recordsCollected: 0,
      createdAt: NOW,
      updatedAt: NOW,
    });

    let runner: TaskDispatcher | undefined;
    const extract = vi.fn(async () => {
      await runner?.cancel('cancel-1');
      return { records: [{ externalId: 'a' }], warnings: [], nextCheckpoint: 'page:1' };
    });
    runner = new TaskDispatcher({ store, results, now: () => NOW, extract });

    await runner.run('cancel-1');

    expect(extract).toHaveBeenCalledTimes(1);
    expect(await store.get('cancel-1')).toMatchObject({ status: 'cancelled' });
    expect(await results.listByTask('cancel-1')).toHaveLength(1);
  });

  it('stops paginating when maxItems is reached', async () => {
    await store.put({
      ...taskDefaults(),
      taskId: 'max-1',
      status: 'accepted',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=art',
      maxItems: 1,
      recordsCollected: 0,
      createdAt: NOW,
      updatedAt: NOW,
    });

    const extract = vi.fn().mockResolvedValue({
      records: [{ externalId: 'a' }],
      warnings: [],
      nextCheckpoint: 'page:1',
    });
    const runner = new TaskDispatcher({ store, now: () => NOW, extract });

    await runner.run('max-1');

    expect(extract).toHaveBeenCalledTimes(1);
    expect(await store.get('max-1')).toMatchObject({ status: 'completed', recordsCollected: 1 });
  });

  it('never runs beyond the configured per-task page cap', async () => {
    await store.put({
      ...taskDefaults(),
      taskId: 'cap-1',
      status: 'accepted',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=art',
      recordsCollected: 0,
      createdAt: NOW,
      updatedAt: NOW,
    });

    let page = 0;
    const extract = vi.fn(async () => {
      page += 1;
      return {
        records: [{ externalId: `a-${page}` }],
        warnings: [],
        nextCheckpoint: `page:${page}`,
      };
    });
    const runner = new TaskDispatcher({ store, now: () => NOW, extract, maxPages: 3 });

    await runner.run('cap-1');

    expect(extract).toHaveBeenCalledTimes(3);
    const finished = await store.get('cap-1');
    expect(parsePageCheckpoint(finished?.checkpoint)).toBeUndefined();
    expect(isDoneCheckpoint(finished?.checkpoint)).toBe(true);
    expect(finished?.checkpoint).toBe('page:2:done');
  });

  it('uses the per-task page cap instead of the dispatcher default', async () => {
    await store.put({
      ...taskDefaults(),
      taskId: 'task-cap',
      status: 'accepted',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=art',
      maxPages: 2,
      recordsCollected: 0,
      createdAt: NOW,
      updatedAt: NOW,
    });

    let page = 0;
    const extract = vi.fn(async () => {
      page += 1;
      return {
        records: [{ platform: 'etsy', externalId: `a-${page}` }],
        warnings: [],
        nextCheckpoint: `page:${page}`,
      };
    });
    const runner = new TaskDispatcher({ store, now: () => NOW, extract, maxPages: 5 });

    await runner.run('task-cap');

    expect(extract).toHaveBeenCalledTimes(2);
    expect((await store.get('task-cap'))?.status).toBe('completed');
  });

  it('does not call the extractor or retry when beforePage rejects', async () => {
    await dispatcher.accept(input('gate-1'));
    const extract = vi.fn();
    const beforePage = vi.fn(async () => {
      throw new AppError('RATE_LIMITED', 'budget exhausted', { retryable: true });
    });
    const runner = new TaskDispatcher({
      store,
      now: () => NOW,
      extract,
      beforePage,
      maxAttempts: 3,
    });

    const finished = await runner.run('gate-1');

    expect(extract).not.toHaveBeenCalled();
    expect(beforePage).toHaveBeenCalledTimes(1);
    expect(finished).toMatchObject({ status: 'failed', errorCode: 'RATE_LIMITED' });
  });

  it('yields a review task at a page boundary when a product task is waiting', async () => {
    await dispatcher.accept({
      ...input('review-yield'),
      action: 'reviews',
      url: 'https://www.etsy.com/listing/1',
      query: undefined,
    });
    await dispatcher.accept(input('product-waits'));
    let calls = 0;
    const shouldYield = vi.fn(async () => {
      calls += 1;
      return calls > 1;
    });
    const extract = vi.fn(async () => ({
      records: [{ listingId: '1', externalId: 'review-1', platform: 'etsy' }],
      warnings: [],
      nextCheckpoint: 'page:1',
    }));
    const runner = new TaskDispatcher({
      store,
      now: () => NOW,
      extract,
      shouldYield,
      maxPages: 5,
    });

    const finished = await runner.run('review-yield');

    // The first page is committed, then the task returns to the queue with its
    // checkpoint instead of holding the browser for the whole review run.
    expect(finished).toMatchObject({ status: 'accepted', recordsCollected: 1 });
    expect(extract).toHaveBeenCalledTimes(1);
    expect(shouldYield).toHaveBeenCalledTimes(2);
  });

  it('calls afterPageFailure after each failed attempt but never after success', async () => {
    await dispatcher.accept(input('fail-hook'));
    const extract = vi.fn().mockRejectedValue(new Error('boom'));
    const afterPageFailure = vi.fn(async () => undefined);
    const failing = new TaskDispatcher({
      store,
      now: () => NOW,
      extract,
      afterPageFailure,
      maxAttempts: 2,
      sleep: async () => undefined,
    });

    await failing.run('fail-hook');

    expect(extract).toHaveBeenCalledTimes(2);
    expect(afterPageFailure).toHaveBeenCalledTimes(2);
    expect((await store.get('fail-hook'))?.status).toBe('failed');

    await dispatcher.accept(input('ok-hook'));
    const successExtract = vi.fn().mockResolvedValue({ records: [], warnings: [], done: true });
    const onFailure = vi.fn(async () => undefined);
    const succeeding = new TaskDispatcher({
      store,
      now: () => NOW,
      extract: successExtract,
      afterPageFailure: onFailure,
    });

    await succeeding.run('ok-hook');

    expect(successExtract).toHaveBeenCalledTimes(1);
    expect(onFailure).not.toHaveBeenCalled();
  });

  it('passes the expected auth state to every page', async () => {
    await dispatcher.accept({ ...input('auth-task'), expectedAuthState: 'authenticated' });
    const extract = vi.fn().mockResolvedValue({ records: [], warnings: [], done: true });
    const runner = new TaskDispatcher({ store, now: () => NOW, extract });

    await runner.run('auth-task');

    expect(extract).toHaveBeenCalledWith(
      expect.objectContaining({ expectedAuthState: 'authenticated', pageIndex: 0 }),
    );
  });

  it('omits an action outside the contract from the ingested result', async () => {
    const results = await ResultStore.open('dispatcher-test');
    await store.put({
      ...taskDefaults(),
      taskId: 'legacy-action',
      status: 'accepted',
      platform: 'etsy',
      action: 'legacy_capture',
      url: 'https://www.etsy.com/search?q=art',
      recordsCollected: 0,
      createdAt: NOW,
      updatedAt: NOW,
    });
    const runner = new TaskDispatcher({
      store,
      results,
      now: () => NOW,
      extract: async () => ({ records: [{ externalId: 'a' }], warnings: [], done: true }),
    });

    await runner.run('legacy-action');

    const rows = await results.listByTask('legacy-action');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.action).toBeUndefined();
  });

  it('records the task action and page auth state on the result row', async () => {
    const results = await ResultStore.open('dispatcher-test');
    await store.put({
      ...taskDefaults(),
      taskId: 'reviews-action',
      status: 'accepted',
      platform: 'etsy',
      action: 'reviews',
      url: 'https://www.etsy.com/listing/1/reviews',
      recordsCollected: 0,
      createdAt: NOW,
      updatedAt: NOW,
    });
    const runner = new TaskDispatcher({
      store,
      results,
      now: () => NOW,
      extract: async () => ({
        records: [{ externalId: 'review-1' }],
        warnings: [],
        done: true,
        authState: 'authenticated',
      }),
    });

    await runner.run('reviews-action');

    const rows = await results.listByTask('reviews-action');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: 'reviews',
      authState: 'authenticated',
    });
  });

  it('does not retry an auth state mismatch', async () => {
    await store.put({
      ...taskDefaults(),
      taskId: 'auth-mismatch',
      status: 'running',
      recordsCollected: 0,
      updatedAt: NOW,
    });
    const extract = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error('mismatch'), { code: 'AUTH_STATE_MISMATCH' }));
    const runner = new TaskDispatcher({ store, now: () => NOW, extract });

    await runner.run('auth-mismatch');

    expect(extract).toHaveBeenCalledTimes(1);
    expect(await store.get('auth-mismatch')).toMatchObject({
      status: 'failed',
      errorCode: 'AUTH_STATE_MISMATCH',
    });
  });

  it('deduplicates records across pages by platform and external id', async () => {
    const results = await ResultStore.open('dispatcher-test');
    const checkpoints = await CheckpointStore.open('dispatcher-test');
    const pages = [
      {
        records: [
          { platform: 'etsy', externalId: 'a' },
          { platform: 'etsy', externalId: 'b' },
        ],
        warnings: [],
        nextCheckpoint: 'page:1',
      },
      {
        records: [
          { platform: 'etsy', externalId: 'b' },
          { platform: 'etsy', externalId: 'c' },
        ],
        warnings: [],
      },
    ];
    let index = 0;
    const dispatcherWithResults = new TaskDispatcher({
      store,
      results,
      checkpoints,
      now: () => NOW,
      extract: async () => pages[index++]!,
    });

    await dispatcherWithResults.accept({
      taskId: 'dedupe',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=mug',
    });
    await dispatcherWithResults.run('dedupe');

    expect((await results.listByTask('dedupe')).flatMap((row) => row.records)).toEqual([
      { platform: 'etsy', externalId: 'a' },
      { platform: 'etsy', externalId: 'b' },
      { platform: 'etsy', externalId: 'c' },
    ]);
    expect((await store.get('dedupe'))?.recordsCollected).toBe(3);
  });
  it('deduplicates review records across pages without a platform field', async () => {
    const results = await ResultStore.open('dispatcher-test');
    const pages = [
      {
        records: [
          { listingId: 'l1', externalId: 'r1' },
          { listingId: 'l1', externalId: 'r2' },
        ],
        warnings: [],
        nextCheckpoint: 'page:1',
      },
      {
        records: [
          { listingId: 'l1', externalId: 'r1' },
          { listingId: 'l1', externalId: 'r3' },
        ],
        warnings: [],
      },
    ];
    let index = 0;
    const runner = new TaskDispatcher({
      store,
      results,
      now: () => NOW,
      extract: async () => pages[index++]!,
    });

    await runner.accept({
      taskId: 'review-dedupe',
      platform: 'etsy',
      action: 'reviews',
      url: 'https://www.etsy.com/listing/1',
      maxItems: 3,
    });
    await runner.run('review-dedupe');

    expect((await results.listByTask('review-dedupe')).flatMap((row) => row.records)).toEqual([
      { listingId: 'l1', externalId: 'r1' },
      { listingId: 'l1', externalId: 'r2' },
      { listingId: 'l1', externalId: 'r3' },
    ]);
    expect((await store.get('review-dedupe'))?.recordsCollected).toBe(3);
  });

  it('caps cross-page records at the task maxItems budget', async () => {
    const results = await ResultStore.open('dispatcher-test');
    await store.put({
      ...taskDefaults(),
      taskId: 'max-pages',
      status: 'accepted',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=art',
      maxItems: 40,
      recordsCollected: 0,
      createdAt: NOW,
      updatedAt: NOW,
    });

    const first = Array.from({ length: 30 }, (_, index) => ({
      platform: 'etsy',
      externalId: `a-${index}`,
    }));
    const second = Array.from({ length: 40 }, (_, index) => ({
      platform: 'etsy',
      externalId: `b-${index}`,
    }));
    let page = 0;
    const extract = vi.fn(async () => {
      page += 1;
      return page === 1
        ? { records: first, warnings: [], nextCheckpoint: 'page:1' }
        : { records: second, warnings: [] };
    });
    const runner = new TaskDispatcher({ store, results, now: () => NOW, extract });

    await runner.run('max-pages');

    const rows = await results.listByTask('max-pages');
    expect(rows.flatMap((row) => row.records)).toHaveLength(40);
    expect((await store.get('max-pages'))?.recordsCollected).toBe(40);
    expect((await store.get('max-pages'))?.status).toBe('completed');
  });

  it('de-duplicates replayed records after resuming from stored results', async () => {
    const results = await ResultStore.open('dispatcher-test');
    const checkpoints = await CheckpointStore.open('dispatcher-test');
    await store.put({
      ...taskDefaults(),
      taskId: 'resume-dedupe',
      status: 'accepted',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=art',
      checkpoint: 'page:1',
      recordsCollected: 1,
      createdAt: NOW,
      updatedAt: NOW,
    });
    await results.ingest({
      taskId: 'resume-dedupe',
      platform: 'etsy',
      pageUrl: 'https://www.etsy.com/search?q=art',
      records: [{ platform: 'etsy', externalId: 'a' }],
      extractedAt: NOW,
      pageIndex: 0,
      chunkIndex: 0,
      warnings: [],
    });

    const extract = vi.fn().mockResolvedValue({
      records: [
        { platform: 'etsy', externalId: 'a' },
        { platform: 'etsy', externalId: 'b' },
      ],
      warnings: [],
      done: true,
    });
    const runner = new TaskDispatcher({ store, results, checkpoints, now: () => NOW, extract });

    await runner.run('resume-dedupe');

    expect(extract).toHaveBeenCalledTimes(1);
    expect(await store.get('resume-dedupe')).toMatchObject({
      status: 'completed',
      recordsCollected: 2,
    });
    expect((await results.listByTask('resume-dedupe')).flatMap((row) => row.records)).toEqual([
      { platform: 'etsy', externalId: 'a' },
      { platform: 'etsy', externalId: 'b' },
    ]);
  });

  it('resumes a nextUrl-only decision without re-extracting the committed page', async () => {
    const results = await ResultStore.open('dispatcher-test');
    const checkpoints = await CheckpointStore.open('dispatcher-test');
    const manager = new CheckpointManager(checkpoints, () => NOW);
    await store.put({
      ...taskDefaults(),
      taskId: 'resume-url',
      status: 'accepted',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=art',
      recordsCollected: 1,
      createdAt: NOW,
      updatedAt: NOW,
    });
    await results.ingest({
      taskId: 'resume-url',
      platform: 'etsy',
      pageUrl: 'https://www.etsy.com/search?q=art',
      records: [{ platform: 'etsy', externalId: 'a' }],
      extractedAt: NOW,
      pageIndex: 0,
      chunkIndex: 0,
      warnings: [],
    });
    await manager.saveDecision(
      'resume-url',
      0,
      {
        pageIndex: 0,
        done: false,
        nextUrl: 'https://www.etsy.com/search?q=art&page=2',
        pageUrl: 'https://www.etsy.com/search?q=art',
      },
      { cursor: 'page:0', url: 'https://www.etsy.com/search?q=art' },
    );

    const extract = vi.fn().mockResolvedValue({
      records: [{ platform: 'etsy', externalId: 'b' }],
      warnings: [],
      done: true,
    });
    const runner = new TaskDispatcher({ store, results, checkpoints, now: () => NOW, extract });

    await runner.run('resume-url');

    expect(extract).toHaveBeenCalledWith(
      expect.objectContaining({
        pageIndex: 1,
        url: 'https://www.etsy.com/search?q=art&page=2',
        checkpoint: 'page:1',
      }),
    );
    expect((await results.listByTask('resume-url')).flatMap((row) => row.records)).toEqual([
      { platform: 'etsy', externalId: 'a' },
      { platform: 'etsy', externalId: 'b' },
    ]);
    expect(await store.get('resume-url')).toMatchObject({
      status: 'completed',
      recordsCollected: 2,
    });
  });
  it('lets only one concurrent terminal transition win', async () => {
    await dispatcher.accept(input());
    await dispatcher.markRunning('task-1');

    const outcomes = await Promise.all([
      dispatcher.completeOnce('task-1'),
      dispatcher.completeOnce('task-1'),
    ]);

    expect(outcomes.filter((outcome) => outcome?.changed === true)).toHaveLength(1);
    expect((await store.get('task-1'))?.status).toBe('completed');

    const failed = await dispatcher.failOnce('task-1', 'too late');
    expect(failed?.changed).toBe(false);
    expect((await store.get('task-1'))?.status).toBe('completed');

    const task = await store.get('task-1');
    expect(taskFailedEnvelope(task!, 'captcha', NOW)).toMatchObject({
      type: 'task.failed',
      correlationId: 'task-1',
      payload: { taskId: 'task-1', error: 'captcha' },
    });
  });
});
