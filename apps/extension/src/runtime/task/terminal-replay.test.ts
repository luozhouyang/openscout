import { describe, expect, it } from 'vitest';
import { taskDefaults } from './model.ts';

import type { TaskRecord } from '../../host/storage/db.ts';
import { terminalEnvelopeTasks } from './terminal-replay.ts';

const NOW = '2026-12-09T00:00:00.000Z';

function task(overrides: Partial<TaskRecord>): TaskRecord {
  return {
    ...taskDefaults(),
    taskId: 'task-1',
    status: 'completed',
    recordsCollected: 1,
    updatedAt: NOW,
    ...overrides,
  };
}

describe('terminalEnvelopeTasks', () => {
  it('includes completed and failed collection tasks', () => {
    expect(
      terminalEnvelopeTasks([
        task({ taskId: 'done' }),
        task({ taskId: 'failed', status: 'failed' }),
      ]).map((entry) => entry.taskId),
    ).toEqual(['done', 'failed']);
  });

  it('excludes cancelled, quick add and session tasks', () => {
    expect(
      terminalEnvelopeTasks([
        task({ taskId: 'cancelled', status: 'cancelled' }),
        task({ taskId: 'quick:1', kind: 'quick' }),
        task({ taskId: 'session:1', kind: 'session' }),
      ]),
    ).toEqual([]);
  });
});
