import { beforeEach, describe, expect, it, vi } from 'vitest';
import { taskDefaults } from './model.ts';

import type { TaskRecord } from '../../host/storage/db.ts';
import { TaskStore } from '../../host/storage/task-store.ts';
import { Scheduler } from './scheduler.ts';

const NOW = '2026-12-07T00:00:00.000Z';

function task(taskId: string, updatedAt: string): TaskRecord {
  return {
    ...taskDefaults(),
    taskId,
    status: 'accepted',
    platform: 'etsy',
    action: 'search',
    url: 'https://www.etsy.com/search?q=art',
    recordsCollected: 0,
    createdAt: updatedAt,
    updatedAt,
  };
}

let store: TaskStore;

const alarms = {
  create: () => undefined,
  clear: () => undefined,
  onAlarm: {
    addListener: () => undefined,
    removeListener: () => undefined,
  },
};

beforeEach(async () => {
  store = await TaskStore.open('scheduler-test');
});

describe('Scheduler', () => {
  it('never claims a quick add task', async () => {
    await store.put({
      ...taskDefaults(),
      taskId: 'quick:1',
      kind: 'quick',
      status: 'accepted',
      recordsCollected: 0,
      updatedAt: NOW,
    });

    const started: string[] = [];
    const scheduler = new Scheduler({
      store,
      alarms,
      startTask: (task) => {
        started.push(task.taskId);
      },
    });

    await scheduler.kick();
    expect(started).toEqual([]);
  });

  it('runs one task at a time and starts the next after release', async () => {
    await store.put(task('first', '2026-12-07T00:00:00.000Z'));
    await store.put(task('second', '2026-12-07T00:00:01.000Z'));

    const started: string[] = [];
    const scheduler = new Scheduler({
      store,
      alarms,
      startTask: async (next) => {
        started.push(next.taskId);
        await store.update(next.taskId, { status: 'running' });
      },
    });

    await scheduler.kick();
    await scheduler.kick();

    expect(started).toEqual(['first']);
    expect(scheduler.activeTask).toBe('first');

    await scheduler.release('first');
    expect(started).toEqual(['first', 'second']);
    expect(scheduler.activeTask).toBe('second');
  });

  it('starts a queued product task before an older review task', async () => {
    await store.put({
      ...taskDefaults(),
      ...task('review', '2026-12-07T00:00:00.000Z'),
      action: 'reviews',
    });
    await store.put(task('product', '2026-12-07T00:00:01.000Z'));

    const started: string[] = [];
    const scheduler = new Scheduler({
      store,
      alarms,
      startTask: async (next) => {
        started.push(next.taskId);
        await store.update(next.taskId, { status: 'running' });
      },
    });

    await scheduler.kick();
    expect(started).toEqual(['product']);
  });

  it('reports a waiting product task as higher priority than a running review', async () => {
    const review = {
      ...task('review-running', '2026-12-07T00:00:00.000Z'),
      action: 'reviews',
      status: 'running' as const,
    };
    await store.put(review);
    await store.put(task('product-waiting', '2026-12-07T00:00:01.000Z'));

    expect(await store.hasHigherPriorityAccepted(review)).toBe(true);
    expect(await store.hasHigherPriorityAccepted(task('product-only', NOW))).toBe(false);
  });

  it('serializes concurrent kicks so only one task starts', async () => {
    await store.put(task('first', '2026-12-07T00:00:00.000Z'));
    await store.put(task('second', '2026-12-07T00:00:01.000Z'));

    const started: string[] = [];
    const scheduler = new Scheduler({
      store,
      alarms,
      startTask: async (next) => {
        started.push(next.taskId);
        await store.update(next.taskId, { status: 'running' });
      },
    });

    await Promise.all([scheduler.kick(), scheduler.kick()]);

    expect(started).toEqual(['first']);
    expect(scheduler.activeTask).toBe('first');

    await scheduler.release('first');
    expect(started).toEqual(['first', 'second']);
  });

  it('enforces a conservative tab budget', () => {
    const scheduler = new Scheduler({ store, alarms, maxTabs: 1 });

    expect(scheduler.tabLimit).toBe(1);
    expect(scheduler.reserveTab()).toBe(true);
    expect(scheduler.reserveTab()).toBe(false);
    expect(scheduler.tabsInUse).toBe(1);

    scheduler.releaseTab();
    expect(scheduler.reserveTab()).toBe(true);
  });

  it('reports a start failure without keeping the slot forever', async () => {
    await store.put(task('broken', NOW));
    const onTaskError = vi.fn();
    const scheduler = new Scheduler({
      store,
      alarms,
      startTask: () => {
        throw new Error('tab refused');
      },
      onTaskError,
    });

    await scheduler.kick();

    expect(onTaskError).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: 'broken' }),
      expect.any(Error),
    );
    expect(scheduler.idle).toBe(true);
  });
});
