import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { CollectionFailure } from '@product-scout/contracts';

import { createDatabase } from '../client.ts';
import { CollectionChunkRepository } from './collection-chunk-repository.ts';
import { RESEARCH_COLLECTION_KIND } from './research-report-repository.ts';
import { TaskJobRepository } from './task-job-repository.ts';
import { TaskJobStepRepository } from './task-job-step-repository.ts';
import { TaskJobEventRepository } from './task-job-event-repository.ts';

let handle: ReturnType<typeof createDatabase>;
let jobs: TaskJobRepository;
let steps: TaskJobStepRepository;
let events: TaskJobEventRepository;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  jobs = new TaskJobRepository(handle.db);
  steps = new TaskJobStepRepository(handle.db);
  events = new TaskJobEventRepository(handle.db);
});

afterEach(() => {
  handle.close();
});

const failure: CollectionFailure = {
  code: 'CAPTCHA',
  kind: 'needs_user',
  message: 'Solve the captcha on Etsy',
  stage: 'collect',
  retryable: false,
  attempt: 2,
  pageIndex: 1,
  platform: 'etsy',
};

describe('TaskJobEventRepository', () => {
  it('keeps the latest 200 events in chronological order', () => {
    jobs.createJob({
      kind: RESEARCH_COLLECTION_KIND,
      id: 'task-1',
      name: 'Collect Etsy listings',
      payload: { input: { goal: 'Wall art', platforms: ['etsy'] }, platforms: ['etsy'] },
    });

    const base = Date.parse('2026-12-16T00:00:00.000Z');
    for (let index = 0; index < 205; index += 1) {
      events.append({
        id: `event-${String(index).padStart(3, '0')}`,
        taskId: 'task-1',
        at: new Date(base + index * 1000).toISOString(),
        level: 'info',
        type: 'progress',
        message: `step ${index}`,
        data: { index },
      });
    }

    const list = events.listByTask('task-1');
    expect(list).toHaveLength(200);
    expect(list[0]?.id).toBe('event-005');
    expect(list.at(-1)?.id).toBe('event-204');
    expect(list.map((event) => event.at)).toEqual(
      [...list].map((event) => event.at).sort((a, b) => a.localeCompare(b)),
    );
    expect(events.countByTask('task-1')).toBe(200);
  });

  it('prunes older events explicitly while preserving the newest rows', () => {
    jobs.createJob({
      kind: RESEARCH_COLLECTION_KIND,
      id: 'task-prune',
      name: 'Prune test',
      payload: { input: { goal: 'Wall art', platforms: ['etsy'] }, platforms: ['etsy'] },
    });
    for (let index = 0; index < 5; index += 1) {
      events.append({
        id: `prune-${index}`,
        taskId: 'task-prune',
        at: `2026-12-16T00:00:0${index}.000Z`,
        level: 'info',
        type: 'progress',
      });
    }

    expect(events.prune('task-prune', 2)).toBe(3);
    expect(events.listByTask('task-prune').map((event) => event.id)).toEqual([
      'prune-3',
      'prune-4',
    ]);
  });

  it('maps task and step runtime failure fields through generic task repositories', () => {
    const created = jobs.createJob({
      kind: RESEARCH_COLLECTION_KIND,
      id: 'task-runtime',
      name: 'Runtime fields',
      payload: { input: { goal: 'Wall art', platforms: ['etsy'] }, platforms: ['etsy'] },
    });
    expect(created.attemptCount).toBe(0);

    jobs.updateJob('task-runtime', {
      status: 'blocked',
      lastFailure: failure,
      lastStage: 'collect',
      lastProgressMessage: 'Waiting for captcha',
      lastActivityAt: '2026-12-16T00:00:00.000Z',
      nextAttemptAt: '2026-12-16T00:05:00.000Z',
      attemptCount: 2,
      leaseOwner: 'worker-1',
      leaseExpiresAt: '2026-12-16T00:01:00.000Z',
      heartbeatAt: '2026-12-16T00:00:30.000Z',
    });

    const task = jobs.findJob('task-runtime');
    expect(task?.status).toBe('blocked');
    expect(task?.lastFailure).toEqual(failure);
    expect(task?.lastStage).toBe('collect');
    expect(task?.lastProgressMessage).toBe('Waiting for captcha');
    expect(task?.lastActivityAt).toBe('2026-12-16T00:00:00.000Z');
    expect(task?.nextAttemptAt).toBe('2026-12-16T00:05:00.000Z');
    expect(task?.attemptCount).toBe(2);

    const runtimeColumns = handle.sqlite
      .prepare('SELECT lease_owner, lease_expires_at, heartbeat_at FROM task_jobs WHERE id = ?')
      .get('task-runtime') as {
      lease_owner: string | null;
      lease_expires_at: string | null;
      heartbeat_at: string | null;
    };
    expect(runtimeColumns).toEqual({
      lease_owner: 'worker-1',
      lease_expires_at: '2026-12-16T00:01:00.000Z',
      heartbeat_at: '2026-12-16T00:00:30.000Z',
    });

    steps.createStep({
      id: 'step-runtime',
      jobId: 'task-runtime',
      name: 'etsy',
      errorCode: 'CAPTCHA',
      failure,
    });
    const createdStep = steps.findStep('step-runtime');
    expect(createdStep?.errorCode).toBe('CAPTCHA');
    expect(createdStep?.failure).toEqual(failure);

    steps.updateStep('step-runtime', {
      status: 'failed',
      error: 'blocked',
      errorCode: 'FORBIDDEN',
      failure: { ...failure, code: 'FORBIDDEN', message: 'Access denied' },
      retryCount: 3,
    });
    const updatedStep = steps.findStep('step-runtime');
    expect(updatedStep?.errorCode).toBe('FORBIDDEN');
    expect((updatedStep?.failure as { message?: string } | undefined)?.message).toBe(
      'Access denied',
    );
    expect(updatedStep?.retryCount).toBe(3);
  });

  it('tracks chunk ingestion failures and resets attempts on success', () => {
    const chunks = new CollectionChunkRepository(handle.db);
    for (const [taskId, payload] of [
      ['task-a', { records: [{ externalId: 'a' }] }],
      ['task-b', { records: [{ externalId: 'b' }] }],
    ] as const) {
      chunks.save({
        id: `chunk-${taskId}`,
        taskId,
        pageIndex: 0,
        chunkIndex: 0,
        payload,
      });
    }

    expect(chunks.recordFailure('task-a', 0, 0, 'ingestion exploded')).toBe(true);
    expect(chunks.recordFailure('task-a', 0, 0, 'ingestion exploded again')).toBe(true);
    const failed = chunks.find('task-a', 0, 0);
    expect(failed?.attemptCount).toBe(2);
    expect(failed?.lastError).toBe('ingestion exploded again');
    expect(failed?.processedAt).toBeUndefined();

    const unprocessed = chunks.listUnprocessed(10);
    expect(unprocessed).toHaveLength(2);
    expect(unprocessed.every((chunk) => chunk.processedAt === undefined)).toBe(true);

    expect(chunks.markProcessed('task-a', 0, 0, '2026-12-16T00:00:00.000Z')).toBe(true);
    const processed = chunks.find('task-a', 0, 0);
    expect(processed?.attemptCount).toBe(0);
    expect(processed?.lastError).toBeUndefined();
    expect(processed?.processedAt).toBe('2026-12-16T00:00:00.000Z');

    const remaining = chunks.listUnprocessed(10);
    expect(remaining.map((chunk) => chunk.taskId)).toEqual(['task-b']);

    expect(chunks.recordFailure('missing', 0, 0, 'nope')).toBe(false);
  });

  it('normalizes appended event timestamps to UTC ISO and rejects invalid timestamps', () => {
    jobs.createJob({
      kind: RESEARCH_COLLECTION_KIND,
      id: 'task-offset',
      name: 'Offset timestamps',
      payload: { input: { goal: 'Wall art', platforms: ['etsy'] }, platforms: ['etsy'] },
    });

    const first = events.append({
      id: 'offset-1',
      taskId: 'task-offset',
      at: '2026-12-16T08:00:00+08:00',
      level: 'info',
      type: 'progress',
    });
    expect(first.at).toBe('2026-12-16T00:00:00.000Z');

    const second = events.append({
      id: 'offset-2',
      taskId: 'task-offset',
      at: '2026-12-16T00:30:00.000Z',
      level: 'info',
      type: 'progress',
    });
    expect(second.at).toBe('2026-12-16T00:30:00.000Z');
    expect(events.listByTask('task-offset').map((event) => event.id)).toEqual([
      'offset-1',
      'offset-2',
    ]);

    events.append({
      id: 'offset-3',
      taskId: 'task-offset',
      at: '2026-12-16T09:00:00+08:00',
      level: 'info',
      type: 'progress',
    });
    expect(events.prune('task-offset', 2)).toBe(1);
    expect(events.listByTask('task-offset').map((event) => event.id)).toEqual([
      'offset-2',
      'offset-3',
    ]);

    expect(() =>
      events.append({
        id: 'offset-invalid',
        taskId: 'task-offset',
        at: 'not-a-date',
        level: 'info',
        type: 'progress',
      }),
    ).toThrow('invalid timestamp');
  });
});
