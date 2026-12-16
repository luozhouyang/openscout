import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { taskDefaults } from '../../runtime/task/model.ts';

import { TaskStore } from './task-store';

let store: TaskStore;

beforeEach(async () => {
  store = await TaskStore.open('test');
});

describe('TaskStore', () => {
  it('persists a task across store instances', async () => {
    await store.put({
      ...taskDefaults(),
      taskId: 'task-1',
      status: 'accepted',
      checkpoint: undefined,
      recordsCollected: 0,
      updatedAt: '2026-12-07T00:00:00.000Z',
    });

    const reopened = await TaskStore.open('test');
    expect(await reopened.get('task-1')).toMatchObject({ status: 'accepted' });
  });

  it('does not rely on memory for task state', async () => {
    await store.put({
      ...taskDefaults(),
      taskId: 'task-2',
      status: 'running',
      recordsCollected: 3,
      updatedAt: '2026-12-07T00:00:00.000Z',
    });
    const all = await store.list();
    expect(all).toHaveLength(1);
  });
});
