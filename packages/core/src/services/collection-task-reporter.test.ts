import type { CollectionFailure, ResearchTaskInput } from '@product-scout/contracts';
import { ResearchTaskEventRepository, type DatabaseHandle } from '@product-scout/database';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createTestDatabase } from '../../../../tests/fixtures/database/seed.ts';
import { EventBus } from '../events/event-bus.ts';
import {
  CollectionTaskReporter,
  redactTaskMessage,
  redactTaskUrl,
  sanitizeCollectionFailure,
} from './collection-task-reporter.ts';
import { SqliteResearchTaskStore } from './research-task-store.ts';

const NOW = '2026-12-07T00:00:00.000Z';

const INPUT: ResearchTaskInput = { goal: 'wall art', platforms: ['etsy'] };

function failure(overrides: Partial<CollectionFailure> = {}): CollectionFailure {
  return {
    code: 'CAPTCHA',
    kind: 'needs_user',
    message: 'Solve the captcha on Etsy',
    stage: 'collect',
    retryable: false,
    attempt: 1,
    ...overrides,
  };
}

let handle: DatabaseHandle;
let tasks: SqliteResearchTaskStore;
let taskEvents: ResearchTaskEventRepository;
let events: EventBus;
let reporter: CollectionTaskReporter;

beforeEach(() => {
  handle = createTestDatabase();
  tasks = new SqliteResearchTaskStore(handle.db);
  taskEvents = new ResearchTaskEventRepository(handle.db);
  events = new EventBus();
  reporter = new CollectionTaskReporter({
    tasks,
    taskEvents,
    events,
    now: () => new Date(NOW),
  });
});

afterEach(() => {
  events.clear();
  handle.close();
});

function createTask(id: string): string {
  tasks.createTask({ id, name: 'wall art', input: INPUT, status: 'pending' });
  return id;
}

describe('CollectionTaskReporter', () => {
  it('persists blocked status, failure summary, event and bus notification', () => {
    const taskId = createTask('task-blocked');
    const updates: unknown[] = [];
    const progress: unknown[] = [];
    events.on('research.task.updated', (event) => updates.push(event));
    events.on('research.task.progress', (event) => progress.push(event));

    reporter.markBlocked(taskId, failure());

    expect(tasks.getTask(taskId)).toMatchObject({
      status: 'blocked',
      lastFailure: failure(),
      lastStage: 'collect',
      attemptCount: 1,
    });
    const stored = taskEvents.listByTask(taskId);
    expect(stored.at(-1)).toMatchObject({
      type: 'blocked',
      level: 'warning',
      code: 'CAPTCHA',
      message: 'Solve the captcha on Etsy',
    });
    expect(updates.at(-1)).toMatchObject({ id: taskId, status: 'blocked' });
    expect(progress.at(-1)).toMatchObject({ taskId, status: 'blocked' });
  });

  it('schedules retry with nextAttemptAt and appends a retry event', () => {
    const taskId = createTask('task-retry');
    const nextAttemptAt = '2026-12-07T00:15:00.000Z';
    reporter.markRetryScheduled(
      taskId,
      failure({
        code: 'RATE_LIMITED',
        kind: 'rate_limited',
        message: 'Slow down',
        retryable: true,
        retryAfterMs: 900_000,
      }),
      nextAttemptAt,
    );

    expect(tasks.getTask(taskId)).toMatchObject({
      status: 'retry_scheduled',
      nextAttemptAt,
      lastFailure: { code: 'RATE_LIMITED' },
    });
    expect(taskEvents.listByTask(taskId).at(-1)).toMatchObject({
      type: 'retry_scheduled',
      code: 'RATE_LIMITED',
      data: { nextAttemptAt },
    });
  });

  it('clears failure fields when cancelling or resuming', () => {
    const cancelledId = createTask('task-cancel');
    reporter.markBlocked(cancelledId, failure());
    reporter.clearFailure(cancelledId, 'cancelled');

    expect(tasks.getTask(cancelledId)).toMatchObject({
      status: 'cancelled',
      completedAt: NOW,
    });
    expect(tasks.getTask(cancelledId)?.lastFailure).toBeUndefined();
    expect(tasks.getTask(cancelledId)?.lastStage).toBeUndefined();
    expect(taskEvents.listByTask(cancelledId).at(-1)).toMatchObject({
      type: 'cancelled',
    });

    const resumedId = createTask('task-resume');
    reporter.markRetryScheduled(
      resumedId,
      failure({ code: 'BROWSER_DISCONNECTED', kind: 'transient', retryable: true }),
      NOW,
    );
    reporter.clearFailure(resumedId, 'running');
    expect(tasks.getTask(resumedId)).toMatchObject({ status: 'running' });
    expect(tasks.getTask(resumedId)?.nextAttemptAt).toBeUndefined();
    expect(tasks.getTask(resumedId)?.lastFailure).toBeUndefined();
    expect(taskEvents.listByTask(resumedId).at(-1)).toMatchObject({ type: 'resumed' });
  });

  it('records accepted and progress events with existing payload shapes', () => {
    const taskId = createTask('task-progress');
    const progress: unknown[] = [];
    events.on('research.task.progress', (event) => progress.push(event));

    reporter.accepted(taskId, 'attempt-1', NOW);
    reporter.progress(taskId, 'Collected 12 records', 'etsy');

    const stored = taskEvents.listByTask(taskId);
    expect(stored.map((entry) => entry.type)).toEqual(['accepted', 'progress']);
    expect(stored[0]).toMatchObject({ attemptId: 'attempt-1' });
    expect(tasks.getTask(taskId)).toMatchObject({
      lastProgressMessage: 'Collected 12 records',
      lastStage: 'etsy',
    });
    expect(progress).toEqual([
      expect.objectContaining({ taskId, status: 'pending', message: 'Task accepted' }),
      expect.objectContaining({ taskId, status: 'pending', message: 'Collected 12 records' }),
    ]);
  });

  it('redacts credentials, cookies and HTML and caps persisted messages', () => {
    const long = 'x'.repeat(700);
    const raw = `Bearer secret-token-value <div>raw html</div> api sk-abcdefgh12345678 cookie=session-secret ${long}`;
    const redacted = redactTaskMessage(raw);
    expect(redacted).not.toContain('secret-token-value');
    expect(redacted).not.toContain('sk-abcdefgh12345678');
    expect(redacted).not.toContain('session-secret');
    expect(redacted).not.toContain('<div>');
    expect(redacted.length).toBeLessThanOrEqual(500);

    const taskId = createTask('task-redact');
    reporter.markFailed(
      taskId,
      failure({
        code: 'INTERNAL_ERROR',
        kind: 'permanent',
        message: raw,
        retryable: false,
      }),
    );
    const storedFailure = tasks.getTask(taskId)?.lastFailure;
    expect(storedFailure?.message.length).toBeLessThanOrEqual(500);
    expect(storedFailure?.message).not.toContain('secret-token-value');
    expect(storedFailure?.message).not.toContain('<div>');
    expect(taskEvents.listByTask(taskId).at(-1)?.message).not.toContain('sk-abcdefgh12345678');

    const sanitized = sanitizeCollectionFailure(
      failure({ context: { authorization: 'Bearer context-secret' } }),
    );
    expect(JSON.stringify(sanitized.context)).not.toContain('context-secret');
  });

  it('redacts JSON-style secrets and sensitive event URL query params', () => {
    const raw =
      '{"access_token":"json-secret-token","token": "second-secret-token","ok":"visible"}';
    const redacted = redactTaskMessage(raw);
    expect(redacted).not.toContain('json-secret-token');
    expect(redacted).not.toContain('second-secret-token');
    expect(redacted).toContain('visible');

    const taskId = createTask('task-url-redact');
    const event = reporter.append(taskId, {
      level: 'info',
      type: 'page_committed',
      message: 'Committed page',
      url: 'https://www.etsy.com/search?q=wall+art&access_token=url-secret-token&session_id=session-secret',
    });
    expect(event.url).not.toContain('url-secret-token');
    expect(event.url).not.toContain('session-secret');
    expect(event.url).toContain('q=wall+art');
    const objectEvent = reporter.append(taskId, {
      level: 'info',
      type: 'progress',
      message: 'Object secret',
      data: { token: 'object-secret-token', visible: 'kept' },
    });
    expect(JSON.stringify(objectEvent.data)).not.toContain('object-secret-token');
    expect(JSON.stringify(objectEvent.data)).toContain('kept');

    const redactedUrl = redactTaskUrl('https://x.test/page?token=url-token-secret&q=ok');
    expect(redactedUrl).not.toContain('url-token-secret');
    expect(redactedUrl).toContain('q=ok');
  });

  it('falls back to a non-empty progress message when redaction strips the input', () => {
    const taskId = createTask('task-progress-fallback');
    const progress: unknown[] = [];
    events.on('research.task.progress', (event) => progress.push(event));

    reporter.progress(taskId, '<div></div>', 'etsy');

    const stored = tasks.getTask(taskId);
    expect(stored?.lastProgressMessage).toBeTruthy();
    expect(stored?.lastProgressMessage).not.toBe('');
    const timeline = taskEvents.listByTask(taskId);
    expect(timeline.at(-1)?.type).toBe('progress');
    expect(timeline.at(-1)?.message).toBeTruthy();
    expect(progress.at(-1)).toMatchObject({
      taskId,
      message: stored?.lastProgressMessage,
    });
  });
});
