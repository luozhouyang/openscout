import { createDatabase } from '@product-scout/database';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { SqliteResearchTaskStore } from './research-task-store.ts';

let handle: ReturnType<typeof createDatabase>;
let store: SqliteResearchTaskStore;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  store = new SqliteResearchTaskStore(handle.db);
});

afterEach(() => {
  handle.close();
});

describe('SqliteResearchTaskStore', () => {
  it('round-trips task and step JSON through the contracts boundary', () => {
    const task = store.createTask({
      id: 'task-1',
      name: 'Wall art research',
      input: {
        goal: 'find wall art opportunities',
        platforms: ['etsy', 'temu'],
        targetProfitMargin: 0.35,
        competitionPreference: 'low',
        timeRange: { from: '2026-01-01T00:00:00.000Z' },
      },
    });

    expect(task.status).toBe('pending');
    expect(task.input).toMatchObject({
      goal: 'find wall art opportunities',
      platforms: ['etsy', 'temu'],
      targetProfitMargin: 0.35,
      competitionPreference: 'low',
    });
    expect(task.platforms).toEqual(['etsy', 'temu']);

    const step = store.createStep({
      id: 'step-1',
      taskId: 'task-1',
      name: 'collect',
      input: { query: 'wall art', page: 2 },
    });

    store.updateStep('step-1', {
      status: 'running',
      startedAt: '2026-12-07T00:30:00.000Z',
    });
    store.updateStep('step-1', {
      status: 'completed',
      output: { listings: [{ id: 'l1' }], nested: { ok: true } },
      completedAt: '2026-12-07T01:00:00.000Z',
    });

    const reloaded = store.listSteps('task-1')[0];
    expect(step.input).toEqual({ query: 'wall art', page: 2 });
    expect(reloaded?.output).toEqual({ listings: [{ id: 'l1' }], nested: { ok: true } });
    expect(reloaded?.status).toBe('completed');
  });

  it('updates task fields and reads them back', () => {
    store.createTask({
      id: 'task-1',
      name: 'Research',
      input: { goal: 'goal', platforms: ['etsy'] },
    });

    store.updateTask('task-1', {
      status: 'running',
      progress: 0.5,
      startedAt: '2026-12-07T00:00:00.000Z',
    });

    expect(store.getTask('task-1')).toMatchObject({
      id: 'task-1',
      status: 'running',
      progress: 0.5,
      startedAt: '2026-12-07T00:00:00.000Z',
    });
    expect(store.getTask('missing')).toBeUndefined();
  });

  it('stores research.task payloads under kind research.collection and merges updates', () => {
    store.createTask({
      id: 'task-1',
      name: 'Research',
      input: { goal: 'goal', platforms: ['etsy'] },
    });
    handle.sqlite
      .prepare(
        "UPDATE task_jobs SET payload_json = json_set(payload_json, '$.runId', ?) WHERE id = ?",
      )
      .run('run-1', 'task-1');

    store.updateTask('task-1', {
      input: { goal: 'new goal', platforms: ['etsy', 'temu'] },
      platforms: ['etsy', 'temu'],
    });

    const row = handle.sqlite
      .prepare('SELECT kind, payload_json FROM task_jobs WHERE id = ?')
      .get('task-1') as { kind: string; payload_json: string };
    expect(row.kind).toBe('research.collection');
    expect(JSON.parse(row.payload_json)).toEqual({
      input: { goal: 'new goal', platforms: ['etsy', 'temu'] },
      platforms: ['etsy', 'temu'],
      runId: 'run-1',
    });
  });

  it('does not leak other task kinds through listRunnableTasks', () => {
    store.createTask({
      id: 'research-1',
      name: 'Research',
      input: { goal: 'goal', platforms: ['etsy'] },
      createdAt: '2026-12-07T00:00:01.000Z',
    });
    handle.sqlite
      .prepare(
        'INSERT INTO task_jobs (id, kind, name, status, payload_json, progress, created_at, attempt_count) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run('other-1', 'social.capture', 'Other', 'pending', '{}', 0, '2026-12-07T00:00:00.000Z', 0);

    expect(store.listRunnableTasks().map((task) => task.id)).toEqual(['research-1']);
  });

  it('claims pending steps exactly once, oldest first', () => {
    store.createTask({
      id: 'task-1',
      name: 'Research',
      input: { goal: 'goal', platforms: ['etsy'] },
    });
    store.createStep({ id: 'step-1', taskId: 'task-1', name: 'first' });
    store.createStep({ id: 'step-2', taskId: 'task-1', name: 'second' });

    const first = store.claimNextStep('task-1');
    const second = store.claimNextStep('task-1');
    const third = store.claimNextStep('task-1');

    expect(first?.id).toBe('step-1');
    expect(first?.status).toBe('running');
    expect(second?.id).toBe('step-2');
    expect(third).toBeUndefined();
    expect(store.listSteps('task-1').map((step) => step.status)).toEqual(['running', 'running']);
  });

  it('lists non-terminal tasks as runnable in creation order', () => {
    const statuses = [
      ['pending-1', 'pending'],
      ['running-1', 'running'],
      ['waiting-1', 'waiting_for_browser'],
      ['paused-1', 'paused'],
      ['completed-1', 'completed'],
      ['failed-1', 'failed'],
    ] as const;

    statuses.forEach(([id, status], index) => {
      store.createTask({
        id,
        name: id,
        status,
        input: { goal: 'goal', platforms: ['etsy'] },
        createdAt: `2026-12-07T00:00:0${index}.000Z`,
      });
    });

    expect(store.listRunnableTasks().map((task) => task.id)).toEqual([
      'pending-1',
      'running-1',
      'waiting-1',
      'paused-1',
    ]);
  });

  it('enforces XState transitions when statuses are written', () => {
    store.createTask({
      id: 'task-1',
      name: 'Research',
      status: 'completed',
      input: { goal: 'goal', platforms: ['etsy'] },
    });
    store.createStep({
      id: 'step-1',
      taskId: 'task-1',
      name: 'collect',
      status: 'completed',
    });

    expect(() => store.updateTask('task-1', { status: 'running' })).toThrow(
      'Invalid task transition',
    );
    expect(() => store.updateStep('step-1', { status: 'running' })).toThrow(
      'Invalid task transition',
    );
    expect(store.getTask('task-1')?.status).toBe('completed');
    expect(store.listSteps('task-1')[0]?.status).toBe('completed');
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
        input: { goal: 'goal', platforms: ['etsy'] },
      });
      store.createStep({ id: `${id}-step`, taskId: id, name: 'collect' });
    }

    expect(store.claimNextStep()).toBeUndefined();
  });

  it('creates a task and its steps in one transaction', () => {
    const task = store.createTaskWithSteps(
      {
        id: 'quick-1',
        name: 'Quick collect',
        status: 'running',
        input: { goal: 'Quick collect', platforms: ['etsy'] },
        platforms: ['etsy'],
      },
      [
        { id: 'step-collect', taskId: 'quick-1', name: 'collect_marketplace:etsy' },
        { id: 'step-normalize', taskId: 'quick-1', name: 'normalize' },
        { id: 'step-persist', taskId: 'quick-1', name: 'persist' },
      ],
    );

    expect(task.id).toBe('quick-1');
    expect(store.listSteps('quick-1')).toHaveLength(3);
  });

  it('rolls back the task when a step insert fails', () => {
    expect(() =>
      store.createTaskWithSteps(
        {
          id: 'quick-2',
          name: 'Quick collect',
          input: { goal: 'Quick collect', platforms: ['etsy'] },
          platforms: ['etsy'],
        },
        [
          { id: 'duplicate-step', taskId: 'quick-2', name: 'collect' },
          { id: 'duplicate-step', taskId: 'quick-2', name: 'normalize' },
        ],
      ),
    ).toThrow();

    expect(store.getTask('quick-2')).toBeUndefined();
  });

  it('pages runnable tasks with limit and offset', () => {
    for (let index = 0; index < 5; index += 1) {
      store.createTask({
        id: `task-${index}`,
        name: `task-${index}`,
        input: { goal: 'goal', platforms: ['etsy'] },
        createdAt: `2026-12-07T00:00:0${index}.000Z`,
      });
    }

    expect(store.listRunnableTasks(2, 0).map((task) => task.id)).toEqual(['task-0', 'task-1']);
    expect(store.listRunnableTasks(2, 2).map((task) => task.id)).toEqual(['task-2', 'task-3']);
    expect(store.listRunnableTasks(Number.NaN, Number.NaN)).toHaveLength(5);
  });

  it('passes through runtime summary, lease and structured step failure fields', () => {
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
      id: 'task-runtime',
      name: 'Runtime',
      status: 'running',
      input: { goal: 'goal', platforms: ['etsy'] },
      lastFailure: failure,
      lastStage: 'collecting',
      lastProgressMessage: 'page 3',
      lastActivityAt: '2026-12-16T00:00:00.000Z',
      nextAttemptAt: '2026-12-16T00:01:00.000Z',
      attemptCount: 2,
      leaseOwner: 'attempt-1',
      leaseExpiresAt: '2026-12-16T00:02:00.000Z',
      heartbeatAt: '2026-12-16T00:00:30.000Z',
    });

    expect(store.getTask('task-runtime')).toMatchObject({
      lastFailure: failure,
      lastStage: 'collecting',
      lastProgressMessage: 'page 3',
      lastActivityAt: '2026-12-16T00:00:00.000Z',
      nextAttemptAt: '2026-12-16T00:01:00.000Z',
      attemptCount: 2,
    });

    store.updateTask('task-runtime', {
      status: 'retry_scheduled',
      lastFailure: null,
      nextAttemptAt: null,
    });
    expect(store.getTask('task-runtime')).toMatchObject({
      status: 'retry_scheduled',
      nextAttemptAt: undefined,
    });
    expect(store.getTask('task-runtime')?.lastFailure).toBeUndefined();

    store.createStep({
      id: 'step-runtime',
      taskId: 'task-runtime',
      name: 'collect',
    });
    store.updateStep('step-runtime', {
      status: 'running',
      errorCode: null,
      failure: null,
    });
    store.updateStep('step-runtime', {
      status: 'failed',
      error: 'slow down',
      errorCode: 'RATE_LIMITED',
      failure,
    });

    expect(store.listSteps('task-runtime')[0]).toMatchObject({
      status: 'failed',
      errorCode: 'RATE_LIMITED',
      failure,
    });
  });

  it('allows the blocked and retry_scheduled lifecycle through the state machine', () => {
    store.createTask({
      id: 'task-lifecycle',
      name: 'Lifecycle',
      status: 'running',
      input: { goal: 'goal', platforms: ['etsy'] },
    });

    store.updateTask('task-lifecycle', { status: 'blocked' });
    expect(store.getTask('task-lifecycle')?.status).toBe('blocked');
    expect(() => store.updateTask('task-lifecycle', { status: 'failed' })).toThrow(
      'Invalid task transition',
    );

    store.updateTask('task-lifecycle', { status: 'running' });
    store.updateTask('task-lifecycle', {
      status: 'retry_scheduled',
      nextAttemptAt: '2026-12-16T00:01:00.000Z',
    });
    expect(store.getTask('task-lifecycle')?.status).toBe('retry_scheduled');
    store.updateTask('task-lifecycle', { status: 'failed' });
    expect(store.getTask('task-lifecycle')?.status).toBe('failed');
  });

  it('skips blocked tasks and not-yet-due retry_scheduled tasks when claiming steps', () => {
    store.createTask({
      id: 'blocked-1',
      name: 'Blocked',
      status: 'blocked',
      input: { goal: 'goal', platforms: ['etsy'] },
    });
    store.createStep({ id: 'blocked-step', taskId: 'blocked-1', name: 'collect' });

    store.createTask({
      id: 'retry-future',
      name: 'Future retry',
      status: 'retry_scheduled',
      nextAttemptAt: '2026-12-16T02:00:00.000Z',
      input: { goal: 'goal', platforms: ['etsy'] },
    });
    store.createStep({ id: 'retry-future-step', taskId: 'retry-future', name: 'collect' });

    store.createTask({
      id: 'retry-undated',
      name: 'Undated retry',
      status: 'retry_scheduled',
      input: { goal: 'goal', platforms: ['etsy'] },
    });
    store.createStep({ id: 'retry-undated-step', taskId: 'retry-undated', name: 'collect' });

    store.createTask({
      id: 'retry-due',
      name: 'Due retry',
      status: 'retry_scheduled',
      nextAttemptAt: '2026-12-16T00:30:00.000Z',
      input: { goal: 'goal', platforms: ['etsy'] },
    });
    store.createStep({ id: 'retry-due-step', taskId: 'retry-due', name: 'collect' });

    const timedStore = new SqliteResearchTaskStore(handle.db, {
      now: () => new Date('2026-12-16T01:00:00.000Z'),
    });

    expect(timedStore.claimNextStep('blocked-1')).toBeUndefined();
    expect(timedStore.claimNextStep('retry-future')).toBeUndefined();
    expect(timedStore.claimNextStep('retry-undated')).toBeUndefined();
    expect(timedStore.claimNextStep('retry-due')?.id).toBe('retry-due-step');
    expect(timedStore.claimNextStep('retry-due')).toBeUndefined();
  });

  it('recovers an interrupted rate-limited task using retryAfterMs', () => {
    store.createTask({
      id: 'task-rate-limited',
      name: 'Rate limited',
      status: 'running',
      input: { goal: 'goal', platforms: ['etsy'] },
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
      taskId: 'task-rate-limited',
      name: 'collect',
      status: 'running',
    });

    const result = store.recoverTask('task-rate-limited', {
      now: new Date('2026-12-16T00:00:00.000Z'),
    });

    expect(result).toEqual({ paused: false, requeuedStepIds: ['step-rate-limited'] });
    expect(store.getTask('task-rate-limited')).toMatchObject({
      status: 'retry_scheduled',
      nextAttemptAt: '2026-12-16T00:01:00.000Z',
    });
    expect(store.listSteps('task-rate-limited')[0]?.status).toBe('pending');
  });

  it('does not schedule a retry when interrupted attempts are exhausted', () => {
    store.createTask({
      id: 'task-exhausted',
      name: 'Exhausted',
      status: 'running',
      input: { goal: 'goal', platforms: ['etsy'] },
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
      taskId: 'task-exhausted',
      name: 'collect',
      status: 'running',
    });

    const result = store.recoverTask('task-exhausted', {
      scheduleRetry: true,
      now: new Date('2026-12-16T00:00:00.000Z'),
      random: () => 0,
    });

    expect(result).toEqual({ paused: true, requeuedStepIds: ['step-exhausted'] });
    expect(store.getTask('task-exhausted')?.status).toBe('paused');
    expect(store.listSteps('task-exhausted')[0]?.status).toBe('pending');
  });

  it('honors a higher persisted attemptCount when deciding recovered retries', () => {
    store.createTask({
      id: 'task-attempt-count',
      name: 'Attempt count exhausted',
      status: 'running',
      input: { goal: 'goal', platforms: ['etsy'] },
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

    const result = store.recoverTask('task-attempt-count', {
      now: new Date('2026-12-16T00:00:00.000Z'),
    });

    expect(result.paused).toBe(true);
    expect(store.getTask('task-attempt-count')?.status).toBe('paused');
  });

  it('schedules an interrupted retryable failure with backoff from the recorded attempt', () => {
    store.createTask({
      id: 'task-transient',
      name: 'Transient',
      status: 'running',
      input: { goal: 'goal', platforms: ['etsy'] },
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

    const result = store.recoverTask('task-transient', {
      now: new Date('2026-12-16T00:00:00.000Z'),
      random: () => 0,
    });

    expect(result.paused).toBe(false);
    expect(store.getTask('task-transient')).toMatchObject({
      status: 'retry_scheduled',
      nextAttemptAt: '2026-12-16T00:00:02.000Z',
    });
  });
  it('lists only research collection jobs and deletes them with their steps', () => {
    store.createTask({
      id: 'research-search',
      name: 'Search',
      input: { goal: 'search', platforms: ['etsy'], mode: 'search' },
      createdAt: '2026-12-16T00:00:00.000Z',
    });
    store.createTask({
      id: 'research-link',
      name: 'Link',
      input: { goal: 'link', platforms: ['etsy'], mode: 'link' },
      createdAt: '2026-12-16T00:00:01.000Z',
    });
    store.createStep({
      id: 'research-step',
      taskId: 'research-search',
      name: 'collect',
    });
    handle.sqlite
      .prepare(
        `INSERT INTO task_jobs (id, kind, name, status, payload_json, created_at)
         VALUES ('other-job', 'review.analysis', 'Other', 'pending',
           '{"input":{"goal":"x","platforms":[],"mode":"search"},"platforms":[]}',
           '2026-12-16T00:00:00.000Z')`,
      )
      .run();

    expect(store.listTasks().map((task) => task.id)).toEqual(['research-link', 'research-search']);
    expect(store.listSearchTasks().map((task) => task.id)).toEqual(['research-search']);
    expect(store.deleteTask('other-job')).toBe(false);
    expect(store.deleteTask('research-search')).toBe(true);
    expect(store.getTask('research-search')).toBeUndefined();
    expect(store.listSteps('research-search')).toEqual([]);
    expect(store.getTask('research-link')).toBeDefined();
  });
});
