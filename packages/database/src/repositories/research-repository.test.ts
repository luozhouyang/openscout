import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDatabase } from '../client.ts';
import { ResearchRepository } from './research-repository.ts';

let handle: ReturnType<typeof createDatabase>;
let repo: ResearchRepository;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  repo = new ResearchRepository(handle.db);
});
afterEach(() => handle.close());

describe('ResearchRepository report documents', () => {
  it('round-trips a stored document snapshot', () => {
    repo.saveReport({
      id: 'r-doc',
      taskId: 'task-1',
      opportunityIds: [],
      format: 'markdown',
      filePath: '/tmp/r-doc.md',
      generatedAt: '2026-12-15T00:00:00.000Z',
      evidenceIds: [],
      document: { title: 'saved', customers: 'kept' },
    });
    expect(repo.findReportDocument('r-doc')).toEqual({ title: 'saved', customers: 'kept' });
  });

  it('returns undefined for legacy reports saved without a document', () => {
    repo.saveReport({
      id: 'r-legacy',
      taskId: 'task-1',
      opportunityIds: [],
      format: 'markdown',
      filePath: '/tmp/r-legacy.md',
      generatedAt: '2026-12-15T00:00:00.000Z',
      evidenceIds: [],
    });
    expect(repo.findReportDocument('r-legacy')).toBeUndefined();
    expect(repo.findReportDocument('missing')).toBeUndefined();
  });
});

describe('ResearchRepository task job projection', () => {
  it('stores research tasks as typed task_jobs rows with payload_json', () => {
    const created = repo.createTask({
      id: 'task-payload',
      name: 'Payload projection',
      input: { goal: 'Wall art', platforms: ['etsy'], mode: 'search' },
      platforms: ['etsy', 'amazon'],
      createdAt: '2026-12-16T00:00:00.000Z',
    });

    expect(created.input).toEqual({ goal: 'Wall art', platforms: ['etsy'], mode: 'search' });
    expect(created.platforms).toEqual(['etsy', 'amazon']);

    const row = handle.sqlite
      .prepare('SELECT kind, payload_json FROM task_jobs WHERE id = ?')
      .get('task-payload') as { kind: string; payload_json: string };
    expect(row.kind).toBe('research.collection');
    expect(JSON.parse(row.payload_json)).toEqual({
      input: { goal: 'Wall art', platforms: ['etsy'], mode: 'search' },
      platforms: ['etsy', 'amazon'],
    });

    // Generic jobs of another kind stay invisible to the research projection.
    handle.sqlite
      .prepare(
        `INSERT INTO task_jobs (id, kind, name, status, payload_json, created_at)
         VALUES ('other-job', 'review.analysis', 'Other', 'pending', '{}', '2026-12-16T00:00:00.000Z')`,
      )
      .run();
    expect(repo.findTask('other-job')).toBeUndefined();
    expect(repo.listTasks().map((task) => task.id)).toEqual(['task-payload']);
    repo.updateTask('other-job', { status: 'running' });
    expect(
      (
        handle.sqlite.prepare('SELECT status FROM task_jobs WHERE id = ?').get('other-job') as {
          status: string;
        }
      ).status,
    ).toBe('pending');
  });

  it('updates payload input and platforms while preserving runId', () => {
    repo.createTask({
      id: 'task-update',
      name: 'Update payload',
      input: { goal: 'Old goal', platforms: ['etsy'] },
      createdAt: '2026-12-16T00:00:00.000Z',
    });
    handle.sqlite
      .prepare(
        `UPDATE task_jobs SET payload_json = json_set(payload_json, '$.runId', 'run-1') WHERE id = ?`,
      )
      .run('task-update');

    repo.updateTask('task-update', {
      input: { goal: 'New goal', platforms: ['amazon'], mode: 'search' },
      platforms: ['amazon'],
      status: 'running',
      progress: 0.4,
    });

    const task = repo.findTask('task-update');
    expect(task?.status).toBe('running');
    expect(task?.progress).toBe(0.4);
    expect(task?.input.goal).toBe('New goal');
    expect(task?.platforms).toEqual(['amazon']);
    const row = handle.sqlite
      .prepare('SELECT payload_json FROM task_jobs WHERE id = ?')
      .get('task-update') as { payload_json: string };
    expect(JSON.parse(row.payload_json).runId).toBe('run-1');

    repo.updateTask('task-update', { platforms: ['etsy'] });
    const updated = handle.sqlite
      .prepare('SELECT payload_json FROM task_jobs WHERE id = ?')
      .get('task-update') as { payload_json: string };
    expect(JSON.parse(updated.payload_json).input.goal).toBe('New goal');
    expect(JSON.parse(updated.payload_json).platforms).toEqual(['etsy']);
  });

  it('filters listSearchTasks by kind and payload input mode', () => {
    repo.createTask({
      id: 'task-search',
      name: 'Search task',
      input: { goal: 'Search', platforms: ['etsy'], mode: 'search' },
      createdAt: '2026-12-16T00:00:01.000Z',
    });
    repo.createTask({
      id: 'task-link',
      name: 'Link task',
      input: { goal: 'Link', platforms: ['etsy'], mode: 'link', url: 'https://etsy.com/1' },
      createdAt: '2026-12-16T00:00:02.000Z',
    });
    handle.sqlite
      .prepare(
        `INSERT INTO task_jobs (id, kind, name, status, payload_json, created_at)
         VALUES ('other-search', 'review.analysis', 'Other', 'pending',
           '{"input":{"goal":"x","platforms":[],"mode":"search"},"platforms":[]}',
           '2026-12-16T00:00:03.000Z')`,
      )
      .run();

    expect(repo.listSearchTasks().map((task) => task.id)).toEqual(['task-search']);
  });

  it('deletes task steps and events but preserves reports for other tasks', () => {
    repo.createTask({
      id: 'task-delete',
      name: 'Delete me',
      input: { goal: 'Delete', platforms: ['etsy'] },
      createdAt: '2026-12-16T00:00:00.000Z',
    });
    repo.createStep({ id: 'step-delete', taskId: 'task-delete', name: 'collect' });
    handle.sqlite
      .prepare(
        `INSERT INTO task_job_events (id, job_id, at, level, type, data_json)
         VALUES ('event-delete', 'task-delete', '2026-12-16T00:00:00.000Z', 'info', 'progress', '{}')`,
      )
      .run();

    expect(repo.deleteTask('task-delete')).toBe(true);
    expect(repo.findTask('task-delete')).toBeUndefined();
    expect(repo.findStep('step-delete')).toBeUndefined();
    expect(handle.sqlite.prepare('SELECT count(*) AS count FROM task_job_events').get()).toEqual({
      count: 0,
    });
  });
});
