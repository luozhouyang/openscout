import { createDatabase } from '@product-scout/database';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TaskExecutor } from './executor.ts';
import { SqliteTaskStore } from './persistence/sqlite-task-store.ts';
import { TaskScheduler } from './scheduler.ts';

let handle: ReturnType<typeof createDatabase>;
let store: SqliteTaskStore;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  store = new SqliteTaskStore(handle.db);
});

afterEach(() => {
  handle.close();
});

function seed(taskId = 'task-1', stepId = 'step-1'): void {
  store.createTask({
    id: taskId,
    name: 'Research',
    input: { goal: 'goal', platforms: ['etsy'] },
  });
  store.createStep({ id: stepId, taskId, name: 'collect' });
}

function requireTask(taskId: string) {
  const task = store.getTask(taskId);
  if (task === undefined) {
    throw new Error(`missing task ${taskId}`);
  }
  return task;
}

function requireStep(taskId: string) {
  const step = store.listSteps(taskId)[0];
  if (step === undefined) {
    throw new Error(`missing step for ${taskId}`);
  }
  return step;
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('TaskExecutor', () => {
  it('persists a successful step and moves the task to running', async () => {
    seed();
    const executor = new TaskExecutor(store, new TaskScheduler());

    const result = await executor.execute(
      requireTask('task-1'),
      requireStep('task-1'),
      async () => ({ listings: 3 }),
      {
        maxRetries: 2,
        retryDelayMs: 0,
        resource: 'sqlite_write',
      },
    );

    expect(result).toMatchObject({ ok: true, attempts: 1 });
    expect(store.getTask('task-1')?.status).toBe('running');
    expect(store.listSteps('task-1')[0]).toMatchObject({
      status: 'completed',
      output: { listings: 3 },
      retryCount: 0,
    });
  });

  it('persists a failed step after retry exhaustion', async () => {
    seed();
    const executor = new TaskExecutor(store, new TaskScheduler());

    const handler = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error('rate limited'), { retryable: true }));

    const result = await executor.execute(requireTask('task-1'), requireStep('task-1'), handler, {
      maxRetries: 2,
      retryDelayMs: 0,
      resource: 'external_api',
    });

    expect(result).toMatchObject({ ok: false, attempts: 3 });
    expect(handler).toHaveBeenCalledTimes(3);
    expect(store.listSteps('task-1')[0]).toMatchObject({
      status: 'failed',
      error: 'rate limited',
      retryCount: 2,
    });
  });

  it('executes a step that was already claimed without re-transitioning running -> running', async () => {
    seed();
    const executor = new TaskExecutor(store, new TaskScheduler());

    const claimed = store.claimNextStep('task-1');
    expect(claimed?.status).toBe('running');
    expect(store.claimNextStep('task-1')).toBeUndefined();
    if (claimed === undefined) {
      throw new Error('claim failed');
    }

    const result = await executor.execute(requireTask('task-1'), claimed, async () => 'collected', {
      maxRetries: 0,
      retryDelayMs: 0,
      resource: 'browser_collection',
    });

    expect(result).toMatchObject({ ok: true, attempts: 1, value: 'collected' });
    expect(store.getTask('task-1')?.status).toBe('running');
    expect(store.listSteps('task-1')[0]?.status).toBe('completed');
  });

  it('rejects terminal tasks without running the handler', async () => {
    const executor = new TaskExecutor(store, new TaskScheduler());
    const handler = vi.fn().mockResolvedValue('should not run');

    for (const [taskId, status] of [
      ['completed-1', 'completed'],
      ['cancelled-1', 'cancelled'],
      ['failed-1', 'failed'],
      ['partial-1', 'partial'],
    ] as const) {
      store.createTask({
        id: taskId,
        name: taskId,
        status,
        input: { goal: 'goal', platforms: ['etsy'] },
      });
      store.createStep({ id: `${taskId}-step`, taskId, name: 'collect' });

      await expect(
        executor.execute(requireTask(taskId), requireStep(taskId), handler, {
          maxRetries: 0,
          retryDelayMs: 0,
          resource: 'sqlite_write',
        }),
      ).rejects.toThrow('terminal status');
    }

    expect(handler).not.toHaveBeenCalled();
  });

  it('does not start a queued step whose task was cancelled while waiting', async () => {
    seed('task-1', 'step-1');
    seed('task-2', 'step-2');
    const executor = new TaskExecutor(store, new TaskScheduler({ external_api: 1 }));
    const started = deferred();
    const release = deferred();
    const cancelledHandler = vi.fn().mockResolvedValue('should not run');

    const first = executor.execute(
      requireTask('task-1'),
      requireStep('task-1'),
      async () => {
        started.resolve();
        await release.promise;
        return 'first';
      },
      { maxRetries: 0, retryDelayMs: 0, resource: 'external_api' },
    );

    await started.promise;

    const second = executor.execute(
      requireTask('task-2'),
      requireStep('task-2'),
      cancelledHandler,
      { maxRetries: 0, retryDelayMs: 0, resource: 'external_api' },
    );

    store.updateTask('task-2', { status: 'cancelled' });
    release.resolve();

    const [firstResult, secondResult] = await Promise.all([first, second]);

    expect(firstResult).toMatchObject({ ok: true, value: 'first' });
    expect(secondResult).toMatchObject({ ok: false, attempts: 0 });
    if (!secondResult.ok) {
      expect(secondResult.error.message).toContain('task is cancelled');
    }
    expect(cancelledHandler).not.toHaveBeenCalled();
    expect(store.listSteps('task-2')[0]?.status).toBe('cancelled');
  });

  it('shares the default scheduler across executor instances', async () => {
    seed('task-1', 'step-1');
    seed('task-2', 'step-2');
    const executorA = new TaskExecutor(store);
    const executorB = new TaskExecutor(store);
    let active = 0;
    let peak = 0;

    const handler = async (value: string) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return value;
    };

    const [first, second] = await Promise.all([
      executorA.execute(requireTask('task-1'), requireStep('task-1'), () => handler('a'), {
        maxRetries: 0,
        retryDelayMs: 0,
        resource: 'browser_collection',
      }),
      executorB.execute(requireTask('task-2'), requireStep('task-2'), () => handler('b'), {
        maxRetries: 0,
        retryDelayMs: 0,
        resource: 'browser_collection',
      }),
    ]);

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(peak).toBe(1);
  });

  it('refuses to auto-resume blocked and retry_scheduled tasks', async () => {
    const executor = new TaskExecutor(store, new TaskScheduler());
    const handler = vi.fn().mockResolvedValue('should not run');

    for (const [taskId, status, nextAttemptAt] of [
      ['blocked-1', 'blocked', undefined],
      ['retry-1', 'retry_scheduled', '2026-12-16T00:00:00.000Z'],
    ] as const) {
      store.createTask({
        id: taskId,
        name: taskId,
        status,
        input: { goal: 'goal', platforms: ['etsy'] },
        ...(nextAttemptAt === undefined ? {} : { nextAttemptAt }),
      });
      store.createStep({ id: `${taskId}-step`, taskId, name: 'collect' });

      const result = await executor.execute(
        requireTask(taskId),
        requireStep(taskId),
        handler,
        { maxRetries: 0, retryDelayMs: 0, resource: 'sqlite_write' },
      );

      expect(result).toMatchObject({ ok: false, attempts: 0 });
      if (!result.ok) {
        expect(result.error.message).toContain('cannot be resumed automatically');
      }
      expect(handler).not.toHaveBeenCalled();
      expect(store.getTask(taskId)?.status).toBe(status);
      expect(store.listSteps(taskId)[0]?.status).toBe('pending');
    }
  });
});
