import type { SocialCaptureTask } from '@product-scout/contracts';
import { describe, expect, it } from 'vitest';

import type { TaskRecord } from '../../runtime/task/model.ts';
import { SocialTaskStore, type SocialTaskPersistence } from './social-task-store.ts';
import { TaskCapacityError, isTaskTerminal } from '../../runtime/task/ports.ts';

const NOW = '2026-12-12T00:00:00.000Z';

function task(overrides: Partial<SocialCaptureTask> = {}): SocialCaptureTask {
  return {
    taskId: 'task-1',
    platform: 'reddit',
    target: { kind: 'search', query: 'mug' },
    depth: 'posts',
    ...overrides,
  };
}

class MemoryPersistence implements SocialTaskPersistence {
  saved: TaskRecord[] = [];

  async load(): Promise<TaskRecord[]> {
    return this.saved.map((state) => structuredClone(state));
  }

  async save(tasks: readonly TaskRecord[]): Promise<void> {
    this.saved = tasks.map((state) => structuredClone(state));
  }
}

describe('SocialTaskStore lifecycle', () => {
  it('creates an accepted task once and never resets a duplicate id', () => {
    const store = new SocialTaskStore({ now: () => NOW });
    const created = store.create(task());

    expect(created).toMatchObject({
      taskId: 'task-1',
      platform: 'reddit',
      status: 'accepted',
      searchComplete: false,
      doneReceived: false,
      batchIds: [],
      detailUrls: [],
      progress: { posts: 0, comments: 0, pages: 0, batches: 0, details: 0 },
    });

    const duplicate = store.create(task({ depth: 'posts_metrics_comments' }));
    expect(duplicate).toBe(created);
    expect(store.get('task-1')?.socialTask?.depth).toBe('posts');
    expect(store.count()).toBe(1);
  });

  it('allows accepted → running → completed and ignores later transitions', () => {
    const store = new SocialTaskStore({ now: () => NOW });
    store.create(task());

    expect(store.transition('task-1', 'running').state?.status).toBe('running');
    expect(store.transition('missing', 'running').changed).toBe(false);

    // running → accepted is not an allowed transition.
    expect(store.transition('task-1', 'accepted').changed).toBe(false);

    const completed = store.finish('task-1', 'completed');
    expect(completed.changed).toBe(true);
    expect(completed.state).toMatchObject({
      status: 'completed',
      completedAt: NOW,
    });

    const afterTerminal = store.finish('task-1', 'failed', { errorCode: 'LATE' });
    expect(afterTerminal.changed).toBe(false);
    expect(store.get('task-1')).toMatchObject({ status: 'completed' });
  });

  it('can fail or cancel an accepted task before it starts', () => {
    const store = new SocialTaskStore({ now: () => NOW });
    store.create(task({ taskId: 'fail-early' }));

    const failed = store.finish('fail-early', 'failed', {
      errorCode: 'NAVIGATION_FAILED',
      message: 'could not open the target',
    });
    expect(failed.changed).toBe(true);
    expect(isTaskTerminal(failed.state!.status)).toBe(true);
    expect(store.get('fail-early')).toMatchObject({
      status: 'failed',
      errorCode: 'NAVIGATION_FAILED',
      message: 'could not open the target',
    });
  });

  it('enforces a hard capacity bound and prunes only terminal tasks', () => {
    const store = new SocialTaskStore({ now: () => NOW, maxTasks: 1 });
    store.create(task({ taskId: 'running-1' }));
    store.transition('running-1', 'running');

    expect(() => store.create(task({ taskId: 'running-2' }))).toThrow(TaskCapacityError);
    expect(store.list().map((state) => state.taskId)).toEqual(['running-1']);

    store.finish('running-1', 'completed');
    expect(store.create(task({ taskId: 'running-2' })).taskId).toBe('running-2');
    expect(store.list().map((state) => state.taskId)).toEqual(['running-2']);
  });

  it('mutates only through replacement and reports whether anything changed', () => {
    const store = new SocialTaskStore({ now: () => NOW });
    store.create(task());

    const unchanged = store.mutate('task-1', () => null);
    expect(unchanged.changed).toBe(false);

    const changed = store.mutate('task-1', (current) => ({
      ...current,
      warnings: [...current.warnings, 'hello'],
    }));
    expect(changed.changed).toBe(true);
    expect(changed.state?.warnings).toEqual(['hello']);
    expect(store.mutate('missing', (current) => current)).toEqual({
      state: undefined,
      changed: false,
    });
  });
});

describe('SocialTaskStore batches and bounds', () => {
  it('counts one batch once and dedupes a resent batch id', () => {
    const store = new SocialTaskStore({ now: () => NOW });
    store.create(task());

    const first = store.recordBatch('task-1', {
      batchId: 'batch-1',
      batchIndex: 0,
      records: 3,
      comments: 2,
      warnings: ['one warning'],
      postUrls: ['https://www.reddit.com/r/mugs/1', 'https://www.reddit.com/r/mugs/1'],
    });
    expect(first.added).toBe(true);
    expect(first.state?.progress).toEqual({
      posts: 3,
      comments: 2,
      pages: 1,
      batches: 1,
      details: 0,
    });
    expect(first.state?.batchIds).toEqual(['batch-1']);
    expect(first.state?.warnings).toEqual(['one warning']);
    // Duplicate URLs are recorded once, in capture order.
    expect(first.state?.detailUrls).toEqual(['https://www.reddit.com/r/mugs/1']);

    const duplicate = store.recordBatch('task-1', {
      batchId: 'batch-1',
      batchIndex: 1,
      records: 9,
      comments: 9,
      done: true,
    });
    expect(duplicate.added).toBe(false);
    expect(duplicate.state?.progress.posts).toBe(3);
    expect(duplicate.state?.doneReceived).toBe(false);
  });

  it('bounds batch ids, warnings and errors', () => {
    const store = new SocialTaskStore({
      now: () => NOW,
      maxBatchIds: 2,
      maxWarnings: 2,
      maxErrors: 2,
    });
    store.create(task());

    for (let index = 0; index < 4; index += 1) {
      store.recordBatch('task-1', {
        batchId: `batch-${index}`,
        batchIndex: index,
        records: 1,
        comments: 0,
        warnings: [`warning-${index}`],
      });
    }
    for (let index = 0; index < 4; index += 1) {
      store.addError('task-1', { code: `CODE_${index}`, message: `error-${index}` });
    }

    const state = store.get('task-1');
    expect(state?.batchIds).toEqual(['batch-2', 'batch-3']);
    expect(state?.warnings).toEqual(['warning-2', 'warning-3']);
    expect(state?.errors.map((error) => error.code)).toEqual(['CODE_2', 'CODE_3']);
    expect(state?.progress.batches).toBe(4);
    expect(state?.progress.pages).toBe(4);
  });

  it('records detail planning and finished detail pages', () => {
    const store = new SocialTaskStore({ now: () => NOW });
    store.create(task({ depth: 'posts_metrics' }));

    store.markSearchComplete('task-1');
    store.planDetails('task-1', 2);
    store.recordDetail('task-1');
    store.recordDetail('task-1');
    store.recordDetail('task-1');

    expect(store.get('task-1')).toMatchObject({
      searchComplete: true,
      detailsPlanned: 2,
      progress: { details: 2 },
    });
  });

  it('does not inflate batch-derived row counts from content progress', () => {
    const store = new SocialTaskStore({ now: () => NOW });
    store.create(task());
    store.recordBatch('task-1', {
      batchId: 'batch-1',
      batchIndex: 0,
      records: 5,
      comments: 1,
    });

    // Content progress may report whatever it likes; row counts stay the sum
    // of accepted batches, and pages never decrease.
    store.mergeProgress('task-1', { posts: 2, comments: 5, pages: 3 });
    store.mergeProgress('task-1', { posts: 99, comments: 100, pages: 1 });

    expect(store.get('task-1')?.progress).toEqual({
      posts: 5,
      comments: 1,
      pages: 3,
      batches: 1,
      details: 0,
    });
  });
});

describe('SocialTaskStore persistence', () => {
  it('snapshots state and restores it without trusting invalid entries', async () => {
    const persistence = new MemoryPersistence();
    const store = new SocialTaskStore({ now: () => NOW, persistence });
    store.create(task());
    store.transition('task-1', 'running');
    store.recordBatch('task-1', {
      batchId: 'batch-1',
      batchIndex: 0,
      records: 1,
      comments: 0,
    });
    await store.flush();

    const restored = new SocialTaskStore({ now: () => NOW, persistence });
    await restored.restore();

    expect(restored.get('task-1')).toMatchObject({
      status: 'running',
      batchIds: ['batch-1'],
      progress: { posts: 1, batches: 1 },
    });

    const invalid = new SocialTaskStore({
      now: () => NOW,
      persistence: {
        async load() {
          return [
            { taskId: 'broken' } as unknown as TaskRecord,
            {
              ...structuredClone(store.get('task-1')!),
              taskId: 'mismatch',
            },
          ];
        },
        async save() {
          // not used
        },
      },
    });
    await invalid.restore();
    expect(invalid.list()).toEqual([]);
  });

  it('deletes tasks and flushes a replacement snapshot', async () => {
    const persistence = new MemoryPersistence();
    const store = new SocialTaskStore({ now: () => NOW, persistence });
    store.create(task());
    await store.flush();

    expect(store.delete('task-1')).toBe(true);
    expect(store.delete('task-1')).toBe(false);
    await store.flush();
    expect(persistence.saved).toEqual([]);
  });
});
