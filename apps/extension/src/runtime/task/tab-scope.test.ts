import { describe, expect, it } from 'vitest';
import { taskDefaults } from './model.ts';

import type { TaskRecord } from '../../host/storage/db.ts';
import { shouldCloseTaskTab } from './tab-scope.ts';
import { terminalEnvelopeTasks } from './terminal-replay.ts';

function task(taskId: string, status: TaskRecord['status']): TaskRecord {
  return {
    ...taskDefaults(),
    taskId,
    status,
    recordsCollected: 0,
    updatedAt: '2026-12-07T00:00:00.000Z',
  };
}

describe('shouldCloseTaskTab', () => {
  it('closes only the tab owned by the cancelled task', () => {
    expect(shouldCloseTaskTab('running-task', 'cancel-task')).toBe(false);
    expect(shouldCloseTaskTab('running-task', 'running-task')).toBe(true);
    expect(shouldCloseTaskTab('running-task', undefined)).toBe(true);
    expect(shouldCloseTaskTab(null, 'any-task')).toBe(false);
  });
});

describe('terminalEnvelopeTasks', () => {
  it('selects completed/failed tasks and excludes cancelled/running ones', () => {
    const tasks = [
      task('completed', 'completed'),
      task('failed', 'failed'),
      task('cancelled', 'cancelled'),
      task('running', 'running'),
    ];

    expect(terminalEnvelopeTasks(tasks).map((entry) => entry.taskId)).toEqual([
      'completed',
      'failed',
    ]);
  });
});
