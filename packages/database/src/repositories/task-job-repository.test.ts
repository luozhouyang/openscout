import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDatabase } from '../client.ts';
import { TaskJobRepository } from './task-job-repository.ts';
import { TaskJobStepRepository } from './task-job-step-repository.ts';

let handle: ReturnType<typeof createDatabase>;
let jobs: TaskJobRepository;
let steps: TaskJobStepRepository;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  jobs = new TaskJobRepository(handle.db);
  steps = new TaskJobStepRepository(handle.db);
});
afterEach(() => handle.close());

describe('TaskJobRepository', () => {
  it('stores arbitrary payloads with kind isolation and runtime fields', () => {
    const created = jobs.createJob({
      id: 'job-1',
      kind: 'research.collection',
      name: 'Payload job',
      payload: { input: { goal: 'Wall art' }, platforms: ['etsy'] },
      leaseOwner: 'desktop-1',
      leaseExpiresAt: '2026-12-16T01:00:00.000Z',
      attemptCount: 2,
      createdAt: '2026-12-16T00:00:00.000Z',
    });

    expect(created.payload).toEqual({ input: { goal: 'Wall art' }, platforms: ['etsy'] });
    expect(created.leaseOwner).toBe('desktop-1');
    expect(created.attemptCount).toBe(2);

    handle.sqlite
      .prepare(
        `INSERT INTO task_jobs (id, kind, name, status, payload_json, created_at)
         VALUES ('other-job', 'other.kind', 'Other', 'pending', '{"x":1}', '2026-12-16T00:00:01.000Z')`,
      )
      .run();

    expect(jobs.findJob('other-job')).toMatchObject({ kind: 'other.kind', payload: { x: 1 } });
    expect(jobs.listJobs({ kind: 'research.collection' }).map((job) => job.id)).toEqual(['job-1']);
    expect(jobs.listJobs().map((job) => job.id)).toEqual(['other-job', 'job-1']);
    expect(jobs.listJobs({ kind: 'research.collection', limit: 1 })[0]?.id).toBe('job-1');
  });

  it('updates payload and runtime fields in place', () => {
    jobs.createJob({ id: 'job-update', kind: 'demo', name: 'Before', payload: { step: 1 } });
    jobs.updateJob('job-update', {
      name: 'After',
      status: 'running',
      payload: { step: 2 },
      progress: 0.5,
      lastFailure: { code: 'TRANSIENT', kind: 'transient' },
      lastActivityAt: '2026-12-16T00:00:01.000Z',
      nextAttemptAt: '2026-12-16T00:00:02.000Z',
      leaseOwner: 'desktop-1',
    });

    expect(jobs.findJob('job-update')).toMatchObject({
      name: 'After',
      status: 'running',
      payload: { step: 2 },
      progress: 0.5,
      lastFailure: { code: 'TRANSIENT', kind: 'transient' },
      lastActivityAt: '2026-12-16T00:00:01.000Z',
      nextAttemptAt: '2026-12-16T00:00:02.000Z',
      leaseOwner: 'desktop-1',
    });

    jobs.updateJob('job-update', { lastFailure: null, leaseOwner: null, lastStage: null });
    const cleared = jobs.findJob('job-update');
    expect(cleared?.lastFailure).toBeUndefined();
    expect(cleared?.leaseOwner).toBeUndefined();
    expect(cleared?.lastStage).toBeUndefined();
  });

  it('deletes a job with its steps and events but no domain rows', () => {
    jobs.createJob({ id: 'job-delete', kind: 'demo', name: 'Delete me' });
    steps.createStep({ id: 'step-delete', jobId: 'job-delete', name: 'collect' });
    handle.sqlite
      .prepare(
        `INSERT INTO task_job_events (id, job_id, at, level, type, data_json)
         VALUES ('event-delete', 'job-delete', '2026-12-16T00:00:00.000Z', 'info', 'progress', '{}')`,
      )
      .run();

    expect(jobs.deleteJob('job-delete')).toBe(true);
    expect(jobs.findJob('job-delete')).toBeUndefined();
    expect(steps.findStep('step-delete')).toBeUndefined();
    expect(handle.sqlite.prepare('SELECT count(*) AS count FROM task_job_events').get()).toEqual({
      count: 0,
    });
    expect(jobs.deleteJob('job-delete')).toBe(false);
  });
});

describe('TaskJobStepRepository', () => {
  it('creates, updates and lists steps for a job', () => {
    jobs.createJob({ id: 'job-steps', kind: 'demo', name: 'Steps' });
    steps.createStep({
      id: 'step-1',
      jobId: 'job-steps',
      name: 'collect',
      input: { url: 'https://example.test' },
      createdAt: '2026-12-16T00:00:00.000Z',
    });
    steps.updateStep('step-1', {
      status: 'failed',
      output: { partial: true },
      error: 'boom',
      errorCode: 'TRANSIENT',
      failure: { code: 'TRANSIENT', kind: 'transient' },
      retryCount: 1,
    });

    expect(steps.findStep('step-1')).toMatchObject({
      id: 'step-1',
      jobId: 'job-steps',
      status: 'failed',
      input: { url: 'https://example.test' },
      output: { partial: true },
      error: 'boom',
      errorCode: 'TRANSIENT',
      failure: { code: 'TRANSIENT', kind: 'transient' },
      retryCount: 1,
    });
    const second = steps.createStep({
      id: 'step-2',
      jobId: 'job-steps',
      name: 'normalize',
      createdAt: '2026-12-16T00:00:01.000Z',
    });
    expect(steps.listSteps('job-steps').map((step) => step.id)).toEqual(['step-1', second.id]);
  });
});
