import { createDatabase } from '../client.ts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { TaskRepository } from './task-repository.ts';

let handle: ReturnType<typeof createDatabase>;
let store: TaskRepository;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  store = new TaskRepository(handle.db);
});

afterEach(() => {
  handle.close();
});

describe('TaskRepository', () => {
  it('round-trips generic task kind, name and JSON input', () => {
    const task = store.createTask({
      id: 'job-1',
      kind: 'demo',
      name: 'Demo job',
      input: { goal: 'find things', nested: { count: 2 }, list: [1, 'two', null] },
    });

    expect(task).toMatchObject({
      id: 'job-1',
      kind: 'demo',
      name: 'Demo job',
      status: 'pending',
      input: { goal: 'find things', nested: { count: 2 }, list: [1, 'two', null] },
      progress: 0,
      attemptCount: 0,
    });
    expect(task.createdAt).toBeTypeOf('string');

    const generic = store.createTask({
      id: 'job-2',
      name: 'Default kind',
      input: { any: 'payload' },
    });
    expect(generic.kind).toBe('generic');

    store.updateTask('job-1', { kind: 'demo-v2', name: 'Renamed', input: { next: true } });
    expect(store.getTask('job-1')).toMatchObject({
      kind: 'demo-v2',
      name: 'Renamed',
      input: { next: true },
    });
    expect(store.getTask('missing')).toBeUndefined();
  });

  it('round-trips step JSON and lifecycle fields', () => {
    store.createTask({
      id: 'job-1',
      name: 'Job',
      input: { goal: 'goal' },
    });

    const step = store.createStep({
      id: 'step-1',
      taskId: 'job-1',
      name: 'collect',
      input: { query: 'wall art', page: 2 },
    });
    expect(step).toMatchObject({
      id: 'step-1',
      taskId: 'job-1',
      name: 'collect',
      status: 'pending',
      input: { query: 'wall art', page: 2 },
      retryCount: 0,
    });

    store.updateStep('step-1', {
      status: 'running',
      startedAt: '2026-12-07T00:30:00.000Z',
    });
    store.updateStep('step-1', {
      status: 'completed',
      output: { listings: [{ id: 'l1' }], nested: { ok: true } },
      completedAt: '2026-12-07T01:00:00.000Z',
      retryCount: 2,
    });

    const reloaded = store.listSteps('job-1')[0];
    expect(reloaded).toMatchObject({
      status: 'completed',
      input: { query: 'wall art', page: 2 },
      output: { listings: [{ id: 'l1' }], nested: { ok: true } },
      startedAt: '2026-12-07T00:30:00.000Z',
      completedAt: '2026-12-07T01:00:00.000Z',
      retryCount: 2,
    });
  });

  it('updates task runtime, lease and timestamp fields with null clearing', () => {
    const failure = {
      code: 'RATE_LIMITED',
      kind: 'rate_limited' as const,
      message: 'slow down',
      stage: 'collecting',
      retryable: true,
      retryAfterMs: 60_000,
      attempt: 2,
      pageIndex: 3,
      platform: 'etsy',
    };

    store.createTask({
      id: 'job-runtime',
      name: 'Runtime',
      status: 'running',
      input: { goal: 'goal' },
      progress: 0.25,
      startedAt: '2026-12-16T00:00:00.000Z',
      lastFailure: failure,
      lastStage: 'collecting',
      lastProgressMessage: 'page 3',
      lastActivityAt: '2026-12-16T00:00:10.000Z',
      nextAttemptAt: '2026-12-16T00:01:00.000Z',
      attemptCount: 2,
      leaseOwner: 'attempt-1',
      leaseExpiresAt: '2026-12-16T00:02:00.000Z',
      heartbeatAt: '2026-12-16T00:00:30.000Z',
    });

    expect(store.getTask('job-runtime')).toMatchObject({
      status: 'running',
      progress: 0.25,
      lastFailure: failure,
      lastStage: 'collecting',
      lastProgressMessage: 'page 3',
      lastActivityAt: '2026-12-16T00:00:10.000Z',
      nextAttemptAt: '2026-12-16T00:01:00.000Z',
      attemptCount: 2,
      leaseOwner: 'attempt-1',
      leaseExpiresAt: '2026-12-16T00:02:00.000Z',
      heartbeatAt: '2026-12-16T00:00:30.000Z',
    });

    store.updateTask('job-runtime', {
      status: 'retry_scheduled',
      progress: 0.75,
      lastFailure: null,
      lastStage: null,
      lastProgressMessage: null,
      lastActivityAt: null,
      nextAttemptAt: null,
      leaseOwner: null,
      leaseExpiresAt: null,
      heartbeatAt: null,
    });

    const updated = store.getTask('job-runtime');
    expect(updated).toMatchObject({ status: 'retry_scheduled', progress: 0.75, attemptCount: 2 });
    expect(updated?.lastFailure).toBeUndefined();
    expect(updated?.lastStage).toBeUndefined();
    expect(updated?.lastProgressMessage).toBeUndefined();
    expect(updated?.lastActivityAt).toBeUndefined();
    expect(updated?.nextAttemptAt).toBeUndefined();
    expect(updated?.leaseOwner).toBeUndefined();
    expect(updated?.leaseExpiresAt).toBeUndefined();
    expect(updated?.heartbeatAt).toBeUndefined();
  });

  it('round-trips step failure fields and clears null values', () => {
    const failure = {
      code: 'RATE_LIMITED',
      kind: 'rate_limited' as const,
      message: 'slow down',
      stage: 'collecting',
      retryable: true,
      retryAfterMs: 60_000,
      attempt: 2,
    };
    store.createTask({ id: 'job-1', name: 'Job', input: {} });
    store.createStep({
      id: 'step-1',
      taskId: 'job-1',
      name: 'collect',
      errorCode: 'STALE',
      error: 'stale error',
      failure,
      retryCount: 3,
    });

    expect(store.listSteps('job-1')[0]).toMatchObject({
      errorCode: 'STALE',
      error: 'stale error',
      failure,
      retryCount: 3,
    });

    store.updateStep('step-1', {
      status: 'running',
      errorCode: null,
      failure: null,
    });
    expect(store.listSteps('job-1')[0]?.errorCode).toBeUndefined();
    expect(store.listSteps('job-1')[0]?.failure).toBeUndefined();

    store.updateStep('step-1', {
      status: 'failed',
      error: 'slow down',
      errorCode: 'RATE_LIMITED',
      failure,
    });
    expect(store.listSteps('job-1')[0]).toMatchObject({
      status: 'failed',
      error: 'slow down',
      errorCode: 'RATE_LIMITED',
      failure,
    });
  });

  it('claims pending steps exactly once, oldest first, using the injected clock', () => {
    store.createTask({
      id: 'job-1',
      name: 'Job',
      input: {},
      createdAt: '2026-12-16T00:00:00.000Z',
    });
    store.createStep({
      id: 'step-1',
      taskId: 'job-1',
      name: 'first',
      createdAt: '2026-12-16T00:00:01.000Z',
    });
    store.createStep({
      id: 'step-2',
      taskId: 'job-1',
      name: 'second',
      createdAt: '2026-12-16T00:00:02.000Z',
    });

    const first = store.claimNextStep('job-1');
    const second = store.claimNextStep('job-1');
    const third = store.claimNextStep('job-1');

    expect(first?.id).toBe('step-1');
    expect(first?.status).toBe('running');
    expect(first?.startedAt).toBeTypeOf('string');
    expect(second?.id).toBe('step-2');
    expect(third).toBeUndefined();
    expect(store.listSteps('job-1').map((step) => step.status)).toEqual(['running', 'running']);
  });

  it('lists non-terminal tasks as runnable in creation order and pages them', () => {
    const statuses = [
      ['pending-1', 'pending'],
      ['running-1', 'running'],
      ['waiting-1', 'waiting_for_browser'],
      ['paused-1', 'paused'],
      ['retry-1', 'retry_scheduled'],
      ['blocked-1', 'blocked'],
      ['completed-1', 'completed'],
      ['failed-1', 'failed'],
    ] as const;

    statuses.forEach(([id, status], index) => {
      store.createTask({
        id,
        name: id,
        status,
        input: {},
        createdAt: `2026-12-07T00:00:0${index}.000Z`,
      });
    });

    expect(store.listRunnableTasks().map((task) => task.id)).toEqual([
      'pending-1',
      'running-1',
      'waiting-1',
      'paused-1',
      'retry-1',
      'blocked-1',
    ]);
    expect(store.listRunnableTasks(2, 0).map((task) => task.id)).toEqual([
      'pending-1',
      'running-1',
    ]);
    expect(store.listRunnableTasks(2, 2).map((task) => task.id)).toEqual(['waiting-1', 'paused-1']);
    expect(store.listRunnableTasks(Number.NaN, Number.NaN)).toHaveLength(6);
  });

  it('enforces state machine transitions for task and step status writes', () => {
    store.createTask({
      id: 'job-1',
      name: 'Job',
      status: 'completed',
      input: {},
    });
    store.createStep({
      id: 'step-1',
      taskId: 'job-1',
      name: 'collect',
      status: 'completed',
    });

    expect(() => store.updateTask('job-1', { status: 'running' })).toThrow(
      'Invalid task transition',
    );
    expect(() => store.updateStep('step-1', { status: 'running' })).toThrow(
      'Invalid task transition',
    );
    expect(store.getTask('job-1')?.status).toBe('completed');
    expect(store.listSteps('job-1')[0]?.status).toBe('completed');
  });

  it('allows the blocked and retry_scheduled lifecycle through the state machine', () => {
    store.createTask({
      id: 'job-lifecycle',
      name: 'Lifecycle',
      status: 'running',
      input: {},
    });

    store.updateTask('job-lifecycle', { status: 'blocked' });
    expect(store.getTask('job-lifecycle')?.status).toBe('blocked');
    expect(() => store.updateTask('job-lifecycle', { status: 'failed' })).toThrow(
      'Invalid task transition',
    );

    store.updateTask('job-lifecycle', { status: 'running' });
    store.updateTask('job-lifecycle', {
      status: 'retry_scheduled',
      nextAttemptAt: '2026-12-16T00:01:00.000Z',
    });
    expect(store.getTask('job-lifecycle')?.status).toBe('retry_scheduled');
    store.updateTask('job-lifecycle', { status: 'failed' });
    expect(store.getTask('job-lifecycle')?.status).toBe('failed');
  });

  it('creates a task and its steps in one transaction and rolls back on failure', () => {
    const task = store.createTaskWithSteps(
      {
        id: 'job-quick',
        kind: 'quick',
        name: 'Quick job',
        status: 'running',
        input: { goal: 'Quick' },
      },
      [
        { id: 'step-a', taskId: 'job-quick', name: 'a' },
        { id: 'step-b', taskId: 'job-quick', name: 'b' },
      ],
    );

    expect(task.id).toBe('job-quick');
    expect(task.kind).toBe('quick');
    expect(store.listSteps('job-quick')).toHaveLength(2);

    expect(() =>
      store.createTaskWithSteps(
        {
          id: 'job-rollback',
          name: 'Rollback job',
          input: {},
        },
        [
          { id: 'duplicate-step', taskId: 'job-rollback', name: 'a' },
          { id: 'duplicate-step', taskId: 'job-rollback', name: 'b' },
        ],
      ),
    ).toThrow();

    expect(store.getTask('job-rollback')).toBeUndefined();
  });

  it('does not claim steps belonging to terminal tasks', () => {
    for (const [id, status] of [
      ['completed-1', 'completed'],
      ['cancelled-1', 'cancelled'],
      ['failed-1', 'failed'],
      ['partial-1', 'partial'],
    ] as const) {
      store.createTask({
        id,
        name: id,
        status,
        input: {},
      });
      store.createStep({ id: `${id}-step`, taskId: id, name: 'collect' });
    }

    expect(store.claimNextStep()).toBeUndefined();
  });

  it('skips blocked tasks and not-yet-due retry_scheduled tasks when claiming steps', () => {
    store.createTask({
      id: 'blocked-1',
      name: 'Blocked',
      status: 'blocked',
      input: {},
    });
    store.createStep({ id: 'blocked-step', taskId: 'blocked-1', name: 'collect' });

    store.createTask({
      id: 'retry-future',
      name: 'Future retry',
      status: 'retry_scheduled',
      nextAttemptAt: '2026-12-16T02:00:00.000Z',
      input: {},
    });
    store.createStep({ id: 'retry-future-step', taskId: 'retry-future', name: 'collect' });

    store.createTask({
      id: 'retry-undated',
      name: 'Undated retry',
      status: 'retry_scheduled',
      input: {},
    });
    store.createStep({ id: 'retry-undated-step', taskId: 'retry-undated', name: 'collect' });

    store.createTask({
      id: 'retry-due',
      name: 'Due retry',
      status: 'retry_scheduled',
      nextAttemptAt: '2026-12-16T00:30:00.000Z',
      input: {},
    });
    store.createStep({ id: 'retry-due-step', taskId: 'retry-due', name: 'collect' });

    const timedStore = new TaskRepository(handle.db, {
      now: () => new Date('2026-12-16T01:00:00.000Z'),
    });

    expect(timedStore.claimNextStep('blocked-1')).toBeUndefined();
    expect(timedStore.claimNextStep('retry-future')).toBeUndefined();
    expect(timedStore.claimNextStep('retry-undated')).toBeUndefined();
    expect(timedStore.claimNextStep('retry-due')?.id).toBe('retry-due-step');
    expect(timedStore.claimNextStep('retry-due')?.id).toBeUndefined();
  });

  it('recovers an interrupted rate-limited task using retryAfterMs', () => {
    store.createTask({
      id: 'job-rate-limited',
      name: 'Rate limited',
      status: 'running',
      input: {},
      attemptCount: 2,
      lastFailure: {
        code: 'RATE_LIMITED',
        kind: 'rate_limited',
        message: 'slow down',
        stage: 'collection',
        retryable: true,
        retryAfterMs: 60_000,
        attempt: 2,
      },
    });
    store.createStep({
      id: 'step-rate-limited',
      taskId: 'job-rate-limited',
      name: 'collect',
      status: 'running',
    });

    const result = store.recoverTask('job-rate-limited', {
      now: new Date('2026-12-16T00:00:00.000Z'),
    });

    expect(result).toEqual({ paused: false, requeuedStepIds: ['step-rate-limited'] });
    expect(store.getTask('job-rate-limited')).toMatchObject({
      status: 'retry_scheduled',
      nextAttemptAt: '2026-12-16T00:01:00.000Z',
    });
    expect(store.listSteps('job-rate-limited')[0]?.status).toBe('pending');
  });

  it('does not schedule a retry when interrupted attempts are exhausted', () => {
    store.createTask({
      id: 'job-exhausted',
      name: 'Exhausted',
      status: 'running',
      input: {},
      attemptCount: 5,
      lastFailure: {
        code: 'BROWSER_DISCONNECTED',
        kind: 'transient',
        message: 'gone',
        stage: 'collection',
        retryable: true,
        attempt: 5,
      },
    });
    store.createStep({
      id: 'step-exhausted',
      taskId: 'job-exhausted',
      name: 'collect',
      status: 'running',
    });

    const result = store.recoverTask('job-exhausted', {
      scheduleRetry: true,
      now: new Date('2026-12-16T00:00:00.000Z'),
      random: () => 0,
    });

    expect(result).toEqual({ paused: true, requeuedStepIds: ['step-exhausted'] });
    expect(store.getTask('job-exhausted')?.status).toBe('paused');
    expect(store.listSteps('job-exhausted')[0]?.status).toBe('pending');
  });

  it('honors a higher persisted attemptCount when deciding recovered retries', () => {
    store.createTask({
      id: 'job-attempt-count',
      name: 'Attempt count exhausted',
      status: 'running',
      input: {},
      attemptCount: 5,
      lastFailure: {
        code: 'NAVIGATION_TIMEOUT',
        kind: 'transient',
        message: 'timeout',
        stage: 'collection',
        retryable: true,
        attempt: 1,
      },
    });

    const result = store.recoverTask('job-attempt-count', {
      now: new Date('2026-12-16T00:00:00.000Z'),
    });

    expect(result).toEqual({ paused: true, requeuedStepIds: [] });
    expect(store.getTask('job-attempt-count')?.status).toBe('paused');
  });

  it('schedules an interrupted retryable failure with backoff from the recorded attempt', () => {
    store.createTask({
      id: 'job-transient',
      name: 'Transient',
      status: 'running',
      input: {},
      attemptCount: 2,
      lastFailure: {
        code: 'BROWSER_DISCONNECTED',
        kind: 'transient',
        message: 'gone',
        stage: 'collection',
        retryable: true,
        attempt: 2,
      },
    });

    const result = store.recoverTask('job-transient', {
      now: new Date('2026-12-16T00:00:00.000Z'),
      random: () => 0,
    });

    expect(result).toEqual({ paused: false, requeuedStepIds: [] });
    expect(store.getTask('job-transient')).toMatchObject({
      status: 'retry_scheduled',
      nextAttemptAt: '2026-12-16T00:00:02.000Z',
    });
  });

  it('can schedule a retry for an interrupted running task with an explicit due time', () => {
    store.createTask({
      id: 'job-schedule-retry',
      name: 'Running',
      status: 'running',
      input: {},
    });
    store.createStep({
      id: 'step-schedule-retry',
      taskId: 'job-schedule-retry',
      name: 'collect',
      status: 'running',
      retryCount: 1,
    });

    const result = store.recoverTask('job-schedule-retry', {
      scheduleRetry: true,
      nextAttemptAt: '2026-12-07T02:05:00.000Z',
    });

    expect(result).toEqual({ paused: false, requeuedStepIds: ['step-schedule-retry'] });
    expect(store.getTask('job-schedule-retry')).toMatchObject({
      status: 'retry_scheduled',
      nextAttemptAt: '2026-12-07T02:05:00.000Z',
    });
    expect(store.listSteps('job-schedule-retry')[0]).toMatchObject({
      status: 'pending',
      retryCount: 1,
    });
  });

  it('requeues steps on blocked, retry_scheduled and terminal tasks without changing task status', () => {
    for (const [id, status] of [
      ['blocked-1', 'blocked'],
      ['retry-1', 'retry_scheduled'],
      ['completed-1', 'completed'],
    ] as const) {
      store.createTask({
        id,
        name: id,
        status,
        input: {},
      });
      store.createStep({
        id: `${id}-step`,
        taskId: id,
        name: 'collect',
        status: 'running',
      });
    }

    const blocked = store.recoverTask('blocked-1');
    const retry = store.recoverTask('retry-1');
    const completed = store.recoverTask('completed-1');

    expect(blocked).toEqual({ paused: false, requeuedStepIds: ['blocked-1-step'] });
    expect(retry).toEqual({ paused: false, requeuedStepIds: ['retry-1-step'] });
    expect(completed).toEqual({ paused: false, requeuedStepIds: ['completed-1-step'] });
    expect(store.getTask('blocked-1')?.status).toBe('blocked');
    expect(store.getTask('retry-1')?.status).toBe('retry_scheduled');
    expect(store.getTask('completed-1')?.status).toBe('completed');
    expect(store.listSteps('completed-1')[0]?.status).toBe('pending');
  });

  it('returns no changes for a missing task and rejects invalid recovery timestamps', () => {
    expect(store.recoverTask('missing')).toEqual({ paused: false, requeuedStepIds: [] });

    store.createTask({
      id: 'job-invalid-now',
      name: 'Invalid clock',
      status: 'running',
      input: {},
    });
    expect(() => store.recoverTask('job-invalid-now', { now: 'not-a-date' })).toThrow(
      'invalid timestamp',
    );
  });
  it('queries jobs by kind with paging and deletes them with steps/events', () => {
    store.createTask({
      id: 'q-1',
      kind: 'demo',
      name: 'One',
      input: { x: 1 },
      createdAt: '2026-12-16T00:00:00.000Z',
    });
    store.createTask({
      id: 'q-2',
      kind: 'other',
      name: 'Two',
      input: { x: 2 },
      createdAt: '2026-12-16T00:00:01.000Z',
    });
    store.createStep({ id: 'q-step', taskId: 'q-1', name: 'collect' });

    expect(store.findJob('q-1')).toMatchObject({ id: 'q-1', kind: 'demo', input: { x: 1 } });
    expect(store.findJob('q-1', { kind: 'other' })).toBeUndefined();
    expect(store.listJobs().map((job) => job.id)).toEqual(['q-2', 'q-1']);
    expect(store.listJobs({ kind: 'demo' }).map((job) => job.id)).toEqual(['q-1']);
    expect(store.listJobs({ kind: 'demo', limit: 1, offset: 1 })).toEqual([]);
    expect(store.findStep('q-step')).toMatchObject({ id: 'q-step', taskId: 'q-1' });

    expect(store.deleteJob('q-1')).toBe(true);
    expect(store.findJob('q-1')).toBeUndefined();
    expect(store.findStep('q-step')).toBeUndefined();
    expect(store.deleteJob('q-1')).toBe(false);
  });
});
