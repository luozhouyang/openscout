import { beforeEach, describe, expect, it } from 'vitest';
import { taskDefaults } from './model.ts';

import { CheckpointStore } from '../../host/storage/checkpoint-store.ts';
import { TaskStore } from '../../host/storage/task-store.ts';
import { CheckpointManager } from './checkpoints.ts';
import { recoverInterruptedTasks } from './recovery.ts';

const NOW = '2026-12-07T00:00:00.000Z';

let store: TaskStore;
let checkpoints: CheckpointStore;

beforeEach(async () => {
  store = await TaskStore.open('recovery-test');
  checkpoints = await CheckpointStore.open('recovery-test');
});

describe('recoverInterruptedTasks', () => {
  it('requeues running tasks and materializes the checkpoint cursor', async () => {
    await store.put({
      ...taskDefaults(),
      taskId: 'task-1',
      status: 'running',
      recordsCollected: 4,
      updatedAt: NOW,
    });
    await checkpoints.save({
      taskId: 'task-1',
      updatedAt: NOW,
      cursor: 'page-3',
      pageIndex: 3,
    });

    const summary = await recoverInterruptedTasks({
      store,
      checkpoints,
      now: () => NOW,
    });

    expect(summary.recovered).toHaveLength(1);
    expect(summary.withCheckpoint).toEqual(['task-1']);
    const recovered = await store.get('task-1');
    expect(recovered).toMatchObject({
      status: 'accepted',
      checkpoint: 'page-3',
      recordsCollected: 4,
    });
  });

  it('leaves running user-assisted sessions for the session reconciler', async () => {
    await store.put({
      ...taskDefaults(),
      taskId: 'session:00000000-0000-4000-8000-000000000000',
      kind: 'session',
      status: 'running',
      sourceTabId: 7,
      recordsCollected: 2,
      updatedAt: NOW,
    });

    const summary = await recoverInterruptedTasks({ store, now: () => NOW });

    expect(summary.recovered).toEqual([]);
    expect(await store.get('session:00000000-0000-4000-8000-000000000000')).toMatchObject({
      status: 'running',
      kind: 'session',
    });
    expect(await store.nextAccepted()).toBeUndefined();
  });

  it('is idempotent and leaves paused/completed tasks alone', async () => {
    await store.put({
      ...taskDefaults(),
      taskId: 'running',
      status: 'running',
      recordsCollected: 0,
      updatedAt: NOW,
    });
    await store.put({
      ...taskDefaults(),
      taskId: 'paused',
      status: 'paused',
      recordsCollected: 0,
      updatedAt: NOW,
    });
    await store.put({
      ...taskDefaults(),
      taskId: 'completed',
      status: 'completed',
      recordsCollected: 0,
      updatedAt: NOW,
    });

    const first = await recoverInterruptedTasks({ store, now: () => NOW });
    const second = await recoverInterruptedTasks({ store, now: () => NOW });

    expect(first.recovered.map((task) => task.taskId)).toEqual(['running']);
    expect(second.recovered).toEqual([]);
    expect((await store.get('paused'))?.status).toBe('paused');
    expect((await store.get('completed'))?.status).toBe('completed');
  });

  it('resumes at the furthest committed page, never a stale cursor', async () => {
    await store.put({
      ...taskDefaults(),
      taskId: 'behind',
      status: 'running',
      checkpoint: 'page:2',
      recordsCollected: 10,
      updatedAt: NOW,
    });
    await checkpoints.save({ taskId: 'behind', updatedAt: NOW, cursor: 'page:5', pageIndex: 5 });

    await store.put({
      ...taskDefaults(),
      taskId: 'ahead',
      status: 'running',
      checkpoint: 'page:7',
      recordsCollected: 20,
      updatedAt: NOW,
    });
    await checkpoints.save({ taskId: 'ahead', updatedAt: NOW, cursor: 'page:3', pageIndex: 3 });

    const summary = await recoverInterruptedTasks({ store, checkpoints, now: () => NOW });

    expect(summary.resumePages).toEqual({ behind: 5, ahead: 7 });
    expect(await store.get('behind')).toMatchObject({ status: 'accepted', checkpoint: 'page:5' });
    expect(await store.get('ahead')).toMatchObject({ status: 'accepted', checkpoint: 'page:7' });
  });

  it('keeps a done checkpoint so a last-page crash completes instead of restarting', async () => {
    await store.put({
      ...taskDefaults(),
      taskId: 'done',
      status: 'running',
      recordsCollected: 12,
      updatedAt: NOW,
    });
    await checkpoints.save({
      taskId: 'done',
      updatedAt: NOW,
      cursor: 'page:4:done',
      pageIndex: 4,
      data: { done: true, pageIndex: 4 },
    });

    const summary = await recoverInterruptedTasks({ store, checkpoints, now: () => NOW });

    expect(summary.resumePages).toEqual({ done: 4 });
    expect(await store.get('done')).toMatchObject({
      status: 'accepted',
      checkpoint: 'page:4:done',
      recordsCollected: 12,
    });
    expect((await checkpoints.get('done'))?.cursor).toBe('page:4:done');
  });

  it('commits checkpoints monotonically so a replay cannot move backwards', async () => {
    const manager = new CheckpointManager(checkpoints, () => NOW);

    await manager.commitPage('task-1', 3, { url: 'https://www.etsy.com/search?q=art&page=3' });
    await manager.commitPage('task-1', 1, { url: 'https://www.etsy.com/search?q=art&page=1' });

    expect(await manager.latestPage('task-1')).toBe(3);
    expect((await checkpoints.get('task-1'))?.cursor).toBe('page:3');
  });
});
