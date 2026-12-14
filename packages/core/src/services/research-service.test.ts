import type { ResearchRepository } from '@product-scout/database';
import type { ResearchTask } from '@product-scout/contracts';
import type { TaskStore } from '@product-scout/task-engine';
import { describe, expect, it, vi } from 'vitest';

import type { CollectionService } from './collection-service.ts';
import { ResearchService } from './research-service.ts';

const TASK: ResearchTask = {
  id: 'task-1',
  name: 'wall art',
  status: 'pending',
  input: { goal: 'wall art', platforms: ['etsy'] },
  platforms: ['etsy'],
  progress: 0,
  createdAt: '2026-12-07T00:00:00.000Z',
};

function createService(
  overrides: {
    getTask?: TaskStore['getTask'];
    updateTask?: TaskStore['updateTask'];
    deleteTask?: ResearchRepository['deleteTask'];
    listReports?: ResearchRepository['listReports'];
    listTasks?: ResearchRepository['listTasks'];
    cancel?: CollectionService['cancel'];
    calls?: string[];
  } = {},
) {
  let current: ResearchTask | undefined = TASK;
  const calls = overrides.calls ?? [];
  const getTask = vi.fn(
    overrides.getTask ?? ((id: string) => (current?.id === id ? current : undefined)),
  );
  const updateTask = vi.fn(
    overrides.updateTask ??
      ((id: string, patch: { name?: string }) => {
        if (current !== undefined && current.id === id && patch.name !== undefined) {
          current = { ...current, name: patch.name };
        }
      }),
  );
  const deleteTask = vi.fn(
    overrides.deleteTask ??
      ((id: string) => {
        calls.push('deleteTask');
        const existed = current?.id === id;
        if (existed) {
          current = undefined;
        }
        return existed;
      }),
  );
  const listReports = vi.fn(
    overrides.listReports ??
      ((id: string) => {
        calls.push('listReports');
        return id === 'task-1'
          ? [
              {
                id: 'report-1',
                taskId: 'task-1',
                opportunityIds: [],
                format: 'markdown' as const,
                filePath: '/reports/report-1.md',
                generatedAt: '2026-12-07T00:00:00.000Z',
                evidenceIds: [],
              },
            ]
          : [];
      }),
  );
  const cancel = vi.fn(
    overrides.cancel ??
      (async (id: string) => {
        calls.push('cancel');
        return { ...TASK, id, status: 'cancelled' as const };
      }),
  );

  const listTasks = vi.fn(overrides.listTasks ?? (() => [TASK]));

  const service = new ResearchService({
    tasks: { getTask, updateTask } as unknown as TaskStore,
    research: { deleteTask, listReports, listTasks } as unknown as ResearchRepository,
    collection: { cancel } as unknown as CollectionService,
  });

  return { service, getTask, updateTask, deleteTask, listReports, cancel, calls };
}

describe('ResearchService crud', () => {
  it('renames an existing task and returns the stored row', () => {
    const { service, updateTask } = createService();

    expect(service.update('task-1', '  renamed  ')).toEqual({ ...TASK, name: 'renamed' });
    expect(updateTask).toHaveBeenCalledWith('task-1', { name: 'renamed' });
  });

  it('returns undefined for a missing task or a blank name', () => {
    const { service, updateTask } = createService();

    expect(service.update('missing', 'renamed')).toBeUndefined();
    expect(service.update('task-1', '   ')).toBeUndefined();
    expect(updateTask).not.toHaveBeenCalled();
  });

  it('cancels a non-terminal task before deleting its rows and reports', async () => {
    const { service, deleteTask, listReports, cancel, calls } = createService();

    await expect(service.delete('task-1')).resolves.toEqual({
      deleted: true,
      reportFilePaths: ['/reports/report-1.md'],
    });
    expect(cancel).toHaveBeenCalledWith('task-1');
    expect(listReports).toHaveBeenCalledWith('task-1');
    expect(deleteTask).toHaveBeenCalledWith('task-1');
    // Cancellation and report capture must happen before the rows disappear.
    expect(calls).toEqual(['cancel', 'listReports', 'deleteTask']);
  });

  it('does not cancel an already terminal task', async () => {
    const completed: ResearchTask = { ...TASK, status: 'completed' };
    const { service, cancel, deleteTask } = createService({
      getTask: (id) => (id === completed.id ? completed : undefined),
    });

    await expect(service.delete('task-1')).resolves.toMatchObject({ deleted: true });
    expect(cancel).not.toHaveBeenCalled();
    expect(deleteTask).toHaveBeenCalledWith('task-1');
  });

  it('is idempotent for a missing task', async () => {
    const { service, cancel, listReports, deleteTask } = createService({
      getTask: () => undefined,
    });

    await expect(service.delete('missing')).resolves.toEqual({
      deleted: false,
      reportFilePaths: [],
    });
    expect(cancel).not.toHaveBeenCalled();
    expect(listReports).not.toHaveBeenCalled();
    expect(deleteTask).not.toHaveBeenCalled();
  });

  it('removes report files after capturing them and before deleting rows', async () => {
    const calls: string[] = [];
    const { service, deleteTask } = createService({ calls });
    const removeReportFiles = vi.fn(async (filePaths: readonly string[]) => {
      calls.push(`removeReportFiles:${String(filePaths.length)}`);
    });

    await expect(service.delete('task-1', { removeReportFiles })).resolves.toEqual({
      deleted: true,
      reportFilePaths: ['/reports/report-1.md'],
    });
    expect(removeReportFiles).toHaveBeenCalledWith(['/reports/report-1.md']);
    expect(calls).toEqual(['cancel', 'listReports', 'removeReportFiles:1', 'deleteTask']);
    expect(deleteTask).toHaveBeenCalledTimes(1);
  });

  it('keeps the task and its rows when report file removal rejects', async () => {
    const calls: string[] = [];
    const { service, deleteTask } = createService({ calls });

    await expect(
      service.delete('task-1', {
        removeReportFiles: async () => {
          throw new Error('EACCES: permission denied');
        },
      }),
    ).rejects.toThrow('EACCES: permission denied');
    expect(calls).toEqual(['cancel', 'listReports']);
    expect(deleteTask).not.toHaveBeenCalled();
  });
});

function taskAt(index: number, mode?: 'search' | 'link'): ResearchTask {
  return {
    ...TASK,
    id: `task-${String(index)}`,
    input:
      mode === undefined
        ? { goal: 'research history', platforms: ['etsy'] }
        : mode === 'search'
          ? { goal: 'ceramic mug', platforms: ['etsy'], mode }
          : {
              goal: 'https://www.etsy.com/listing/1',
              platforms: ['etsy'],
              mode,
              url: 'https://www.etsy.com/listing/1',
            },
  };
}

describe('ResearchService.list', () => {
  it('filters collection tasks before paginating so newer history cannot hide them', () => {
    // 50 newer ordinary research tasks would fill a default page if the
    // filter ran after slicing.
    const rows = [
      ...Array.from({ length: 50 }, (_, index) => taskAt(index)),
      taskAt(50, 'search'),
      taskAt(51, 'link'),
    ];
    const { service } = createService({ listTasks: () => rows });

    const page = service.list({ collectionOnly: true });

    expect(page.map((task) => task.id)).toEqual(['task-50', 'task-51']);
    expect(service.list({}).map((task) => task.id)).toHaveLength(50);
    expect(service.list({}).map((task) => task.id)).not.toContain('task-50');
  });

  it('combines the status filter with collectionOnly', () => {
    const rows = [
      { ...taskAt(1, 'search'), status: 'completed' as const },
      { ...taskAt(2, 'link'), status: 'running' as const },
      taskAt(3),
    ];
    const { service } = createService({ listTasks: () => rows });

    expect(
      service.list({ collectionOnly: true, status: 'running' }).map((task) => task.id),
    ).toEqual(['task-2']);
  });
});
