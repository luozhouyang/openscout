import {
  SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE,
  SOCIAL_CAPTURE_STATUS_ENVELOPE_TYPE,
  type MessageEnvelope,
  type SocialCaptureBatchPayload,
  type SocialCaptureRecord,
  type SocialCaptureStatus,
  type SocialCaptureTask,
} from '@product-scout/contracts';
import { describe, expect, it, vi } from 'vitest';

import { CONTENT_PING_MESSAGE, TabManager } from '../task-engine/tab-manager.ts';
import { createSocialAdapterRegistry } from './adapters/registry.ts';
import { createUnsupportedAdapter, type SocialPlatformAdapter } from './adapters/types.ts';
import { SOCIAL_CAPTURE_ARM_MESSAGE } from './bridge.ts';
import {
  SOCIAL_CAPTURE_DETAIL_COMPLETE_MESSAGE,
  SOCIAL_CAPTURE_SEARCH_COMPLETE_MESSAGE,
  SOCIAL_TASK_DEFAULT_CAPS,
  createSocialTaskDispatcher,
  type SocialTaskDispatcher,
} from './task-dispatcher.ts';

const NOW = '2026-12-12T00:00:00.000Z';
const SEARCH_URL = 'https://www.reddit.com/search/?q=mug';

function redditAdapter(
  buildSearchUrl: (query: string) => string | undefined = () => SEARCH_URL,
): SocialPlatformAdapter {
  return {
    platform: 'reddit',
    version: 'test',
    capabilities: { search: true, detail: true, comments: true },
    matchesPage: () => 'search',
    buildSearchUrl,
    matchesResponse: () => true,
    normalize: () => ({ posts: [], comments: [], warnings: [] }),
  };
}

function task(overrides: Partial<SocialCaptureTask> = {}): SocialCaptureTask {
  return {
    taskId: 'task-1',
    platform: 'reddit',
    target: { kind: 'search', query: 'mug' },
    depth: 'posts_metrics_comments',
    maxDetailPosts: 2,
    ...overrides,
  };
}

function record(index: number, url?: string): SocialCaptureRecord {
  return {
    schemaVersion: 1,
    captureId: `capture-${index}`,
    platform: 'reddit',
    externalId: `post-${index}`,
    kind: 'post',
    url: url ?? `https://www.reddit.com/r/mugs/comments/${index}`,
    provenance: {
      accessMethod: 'user-assisted',
      provider: 'chrome-extension',
      sourceUrl: `https://www.reddit.com/r/mugs/comments/${index}`,
      capturedAt: NOW,
    },
  };
}

function batch(overrides: Partial<SocialCaptureBatchPayload> = {}): SocialCaptureBatchPayload {
  const records = overrides.records ?? [record(0)];
  return {
    batchId: 'batch-1',
    taskId: 'task-1',
    platform: 'reddit',
    mode: 'task',
    batchIndex: 0,
    records,
    comments: [],
    done: false,
    warnings: [],
    capturedAt: NOW,
    ...overrides,
  };
}

interface Harness {
  dispatcher: SocialTaskDispatcher;
  manager: TabManager;
  created: string[];
  closed: number[];
  arms: { tabId: number; message: Record<string, unknown> }[];
  sent: MessageEnvelope[];
  sleeps: number[];
}

interface HarnessOptions {
  now?: () => string;
  random?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
  ackTimeoutMs?: number;
  maxAckAttempts?: number;
  ackRetryDelayMs?: number;
  detailTimeoutMs?: number;
  maxPendingAcks?: number;
  maxPendingAcksPerTask?: number;
  sendToTab?: (tabId: number, message: unknown) => Promise<unknown>;
  adapter?: SocialPlatformAdapter;
  onArm?: (tabId: number, message: Record<string, unknown>) => void;
}

function harness(options: HarnessOptions = {}): Harness {
  const created: string[] = [];
  const closed: number[] = [];
  const arms: { tabId: number; message: Record<string, unknown> }[] = [];
  const sent: MessageEnvelope[] = [];
  const sleeps: number[] = [];
  let nextTabId = 1;
  let dispatcher: SocialTaskDispatcher;

  const manager = new TabManager({
    readyTimeoutMs: 1_000,
    pollIntervalMs: 1,
    createTab: async (url) => {
      created.push(url);
      return nextTabId++;
    },
    closeTab: async (tabId) => {
      closed.push(tabId);
    },
    sendMessage: async (tabId, message) => {
      const typed = message as Record<string, unknown>;
      if (typed['type'] === CONTENT_PING_MESSAGE) {
        return { ready: true, url: `https://www.reddit.com/page/${tabId}` };
      }
      arms.push({ tabId, message: typed });
      options.onArm?.(tabId, typed);
      return undefined;
    },
    sleep: async () => undefined,
  });

  dispatcher = createSocialTaskDispatcher({
    tabs: manager,
    sendEnvelope: (envelope) => sent.push(envelope),
    registry: createSocialAdapterRegistry([options.adapter ?? redditAdapter()]),
    now: options.now ?? (() => NOW),
    random: options.random ?? (() => 0),
    sleep:
      options.sleep ??
      (async (milliseconds) => {
        sleeps.push(milliseconds);
      }),
    ...(options.ackTimeoutMs === undefined ? {} : { ackTimeoutMs: options.ackTimeoutMs }),
    ...(options.maxAckAttempts === undefined ? {} : { maxAckAttempts: options.maxAckAttempts }),
    ...(options.ackRetryDelayMs === undefined ? {} : { ackRetryDelayMs: options.ackRetryDelayMs }),
    ...(options.detailTimeoutMs === undefined ? {} : { detailTimeoutMs: options.detailTimeoutMs }),
    ...(options.maxPendingAcks === undefined ? {} : { maxPendingAcks: options.maxPendingAcks }),
    ...(options.maxPendingAcksPerTask === undefined
      ? {}
      : { maxPendingAcksPerTask: options.maxPendingAcksPerTask }),
    ...(options.sendToTab === undefined ? {} : { sendToTab: options.sendToTab }),
  });

  return { dispatcher, manager, created, closed, arms, sent, sleeps };
}

function statuses(sent: MessageEnvelope[]): SocialCaptureStatus[] {
  return sent
    .filter((envelope) => envelope.type === SOCIAL_CAPTURE_STATUS_ENVELOPE_TYPE)
    .map((envelope) => envelope.payload as SocialCaptureStatus);
}

function batches(sent: MessageEnvelope[]): SocialCaptureBatchPayload[] {
  return sent
    .filter((envelope) => envelope.type === SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE)
    .map((envelope) => envelope.payload as SocialCaptureBatchPayload);
}

function contentMessage(type: string, payload: unknown): unknown {
  return { type, payload };
}

describe('createSocialTaskDispatcher accept flow', () => {
  it('opens the search URL, arms the content script and forwards a batch', async () => {
    const fake = harness();
    await fake.dispatcher.accept(task({ depth: 'posts' }));

    expect(fake.created).toEqual([SEARCH_URL]);
    expect(fake.arms).toHaveLength(1);
    expect(fake.arms[0]?.message).toMatchObject({
      type: SOCIAL_CAPTURE_ARM_MESSAGE,
      taskId: 'task-1',
      depth: 'posts',
      caps: { ...SOCIAL_TASK_DEFAULT_CAPS, maxDetailPosts: 2 },
    });
    expect(statuses(fake.sent).map((status) => status.status)).toEqual(['accepted', 'running']);

    const payload = batch();
    await fake.dispatcher.handleContentMessage(
      'task-1',
      contentMessage(SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE, payload),
    );

    expect(batches(fake.sent)).toEqual([payload]);
    expect(fake.dispatcher.status('task-1')).toMatchObject({
      status: 'running',
      progress: { posts: 1, comments: 0, batches: 1 },
      doneReceived: false,
    });

    fake.dispatcher.handleAck({
      batchId: payload.batchId,
      status: 'accepted',
      retryable: false,
    });
    // A duplicate ack is idempotent and never creates an error.
    fake.dispatcher.handleAck({
      batchId: payload.batchId,
      status: 'accepted',
      retryable: false,
    });

    const done = batch({
      batchId: 'batch-2',
      batchIndex: 1,
      records: [],
      done: true,
    });
    await fake.dispatcher.handleContentMessage(
      'task-1',
      contentMessage(SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE, done),
    );

    // The final done batch still needs a successful ack before completion.
    expect(fake.dispatcher.status('task-1')?.status).toBe('running');
    fake.dispatcher.handleAck({
      batchId: done.batchId,
      status: 'accepted',
      retryable: false,
    });
    await vi.waitFor(() => {
      expect(fake.dispatcher.status('task-1')?.status).toBe('completed');
    });
    await vi.waitFor(() => {
      expect(fake.closed).toEqual([1]);
    });
    expect(statuses(fake.sent).at(-1)).toMatchObject({
      taskId: 'task-1',
      status: 'completed',
      progress: { posts: 1, comments: 0, pages: 2 },
    });
  });

  it('forwards a batch once when content resends the same batchId', async () => {
    const fake = harness();
    await fake.dispatcher.accept(task({ depth: 'posts' }));
    const payload = batch();

    await fake.dispatcher.handleContentMessage(
      'task-1',
      contentMessage(SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE, payload),
    );
    await fake.dispatcher.handleContentMessage(
      'task-1',
      contentMessage(SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE, payload),
    );

    expect(batches(fake.sent)).toHaveLength(1);
    expect(fake.dispatcher.status('task-1')?.progress.posts).toBe(1);
    expect(fake.dispatcher.status('task-1')?.errors).toEqual([]);
  });

  it('rejects an invalid task before creating any state', async () => {
    const fake = harness();
    await expect(fake.dispatcher.accept({} as SocialCaptureTask)).rejects.toThrow(
      /invalid social capture task/,
    );
    expect(fake.created).toEqual([]);
    expect(fake.sent).toEqual([]);
  });

  it('rejects an explicit URL when the adapter is the unsupported stub', async () => {
    const fake = harness({
      adapter: createUnsupportedAdapter('reddit', 'no captured fixture yet'),
    });
    await fake.dispatcher.accept(
      task({
        target: { kind: 'url', url: 'https://www.reddit.com/r/mugs/comments/1' },
        depth: 'posts',
      }),
    );

    expect(fake.created).toEqual([]);
    expect(fake.dispatcher.status('task-1')).toMatchObject({
      status: 'failed',
      errorCode: 'UNSUPPORTED_PLATFORM',
    });
    expect(fake.dispatcher.status('task-1')?.message).toContain('not supported yet');
  });

  it('rejects an explicit URL when the adapter lacks the required capability', async () => {
    const adapter: SocialPlatformAdapter = {
      ...redditAdapter(),
      matchesPage: () => 'detail',
      capabilities: { search: true, detail: false, comments: false },
    };
    const fake = harness({ adapter });
    await fake.dispatcher.accept(
      task({
        target: { kind: 'url', url: 'https://www.reddit.com/r/mugs/comments/1' },
        depth: 'posts',
      }),
    );

    expect(fake.created).toEqual([]);
    expect(fake.dispatcher.status('task-1')).toMatchObject({
      status: 'failed',
      errorCode: 'UNSUPPORTED_PLATFORM',
    });
    expect(fake.dispatcher.status('task-1')?.message).toContain('does not support detail capture');
  });

  it('accepts an explicit search URL when the adapter reports search', async () => {
    const adapter: SocialPlatformAdapter = {
      ...redditAdapter(),
      matchesPage: () => 'search',
      capabilities: { search: true, detail: false, comments: false },
    };
    const fake = harness({ adapter });
    const searchUrl = 'https://www.reddit.com/search/?q=mug';
    await fake.dispatcher.accept(
      task({
        target: { kind: 'url', url: searchUrl },
        depth: 'posts',
      }),
    );

    expect(fake.created).toEqual([searchUrl]);
    expect(fake.dispatcher.status('task-1')?.status).toBe('running');
  });

  it('fails a search task when the adapter cannot build a URL', async () => {
    const fake = harness({ adapter: redditAdapter(() => undefined) });
    await fake.dispatcher.accept(task({ depth: 'posts' }));

    expect(fake.created).toEqual([]);
    expect(fake.dispatcher.status('task-1')).toMatchObject({
      status: 'failed',
      errorCode: 'UNSUPPORTED_PLATFORM',
    });
    expect(statuses(fake.sent).at(-1)).toMatchObject({
      status: 'failed',
      errorCode: 'UNSUPPORTED_PLATFORM',
    });
  });
});

describe('createSocialTaskDispatcher detail navigation', () => {
  it('opens search-result URLs sequentially, arms each and closes it', async () => {
    let dispatcher: SocialTaskDispatcher;
    const fake = harness({
      onArm: (tabId) => {
        if (tabId === 1) {
          return;
        }
        queueMicrotask(() => {
          void dispatcher.handleContentMessage('task-1', {
            type: SOCIAL_CAPTURE_DETAIL_COMPLETE_MESSAGE,
            taskId: 'task-1',
          });
        });
      },
    });
    dispatcher = fake.dispatcher;

    await fake.dispatcher.accept(task({ depth: 'posts_metrics_comments', maxDetailPosts: 2 }));
    const searchBatch = batch({
      records: [record(0), record(1), record(2)],
      done: false,
    });
    await fake.dispatcher.handleContentMessage(
      'task-1',
      contentMessage(SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE, searchBatch),
    );
    fake.dispatcher.handleAck({
      batchId: searchBatch.batchId,
      status: 'accepted',
      retryable: false,
    });

    await fake.dispatcher.handleContentMessage('task-1', {
      type: SOCIAL_CAPTURE_SEARCH_COMPLETE_MESSAGE,
      taskId: 'task-1',
    });

    expect(fake.created).toEqual([
      SEARCH_URL,
      'https://www.reddit.com/r/mugs/comments/0',
      'https://www.reddit.com/r/mugs/comments/1',
    ]);
    // The search tab stays intact while details run.
    expect(fake.closed).toEqual([2, 3]);
    expect(fake.sleeps).toEqual([2000, 2000]);
    expect(fake.arms.slice(1).map((arm) => arm.message['depth'])).toEqual([
      'posts_metrics_comments',
      'posts_metrics_comments',
    ]);
    expect(fake.dispatcher.status('task-1')).toMatchObject({
      status: 'running',
      searchComplete: true,
      detailsPlanned: 2,
      progress: { details: 2 },
    });

    const done = batch({ batchId: 'batch-2', batchIndex: 1, records: [], done: true });
    await fake.dispatcher.handleContentMessage('task-1', {
      type: SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE,
      payload: done,
    });
    fake.dispatcher.handleAck({
      batchId: done.batchId,
      status: 'accepted',
      retryable: false,
    });

    await vi.waitFor(() => {
      expect(fake.dispatcher.status('task-1')?.status).toBe('completed');
    });
    await vi.waitFor(() => {
      expect(fake.closed).toEqual([2, 3, 1]);
    });
  });

  it('uses normalized detail URLs supplied by search-complete', async () => {
    let dispatcher: SocialTaskDispatcher;
    const fake = harness({
      onArm: (tabId) => {
        if (tabId === 1) {
          return;
        }
        queueMicrotask(() => {
          void dispatcher.handleContentMessage('task-1', {
            type: SOCIAL_CAPTURE_DETAIL_COMPLETE_MESSAGE,
          });
        });
      },
    });
    dispatcher = fake.dispatcher;

    await fake.dispatcher.accept(task({ depth: 'posts_metrics', maxDetailPosts: 5 }));
    await fake.dispatcher.handleContentMessage('task-1', {
      type: SOCIAL_CAPTURE_SEARCH_COMPLETE_MESSAGE,
      taskId: 'task-1',
      postUrls: [
        'https://www.reddit.com/r/mugs/comments/url-only',
        'https://evil.test/r/mugs/comments/not-reddit',
      ],
    });

    expect(fake.created).toEqual([SEARCH_URL, 'https://www.reddit.com/r/mugs/comments/url-only']);
    expect(fake.dispatcher.status('task-1')?.detailUrls).toEqual([
      'https://www.reddit.com/r/mugs/comments/url-only',
    ]);
  });

  it('times out a silent detail page, closes its tab and finalizes partial', async () => {
    vi.useFakeTimers();
    try {
      const fake = harness({ detailTimeoutMs: 60_000 });
      await fake.dispatcher.accept(task({ depth: 'posts_metrics', maxDetailPosts: 1 }));
      const search = batch();
      await fake.dispatcher.handleContentMessage(
        'task-1',
        contentMessage(SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE, search),
      );
      fake.dispatcher.handleAck({
        batchId: search.batchId,
        status: 'accepted',
        retryable: false,
      });

      const pending = fake.dispatcher.handleContentMessage('task-1', {
        type: SOCIAL_CAPTURE_SEARCH_COMPLETE_MESSAGE,
        taskId: 'task-1',
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(fake.arms).toHaveLength(2);
      expect(fake.created).toHaveLength(2);

      await vi.advanceTimersByTimeAsync(60_000);
      await pending;

      expect(fake.closed).toContain(2);
      const timedOut = fake.dispatcher.status('task-1');
      expect(timedOut).toMatchObject({
        status: 'running',
        progress: { details: 1 },
      });
      expect(timedOut?.warnings).toMatchObject([
        expect.stringContaining('timed out after 60000ms'),
      ]);
      expect(timedOut?.errors).toMatchObject([{ code: 'DETAIL_TIMEOUT' }]);

      const done = batch({ batchId: 'done-after-timeout', records: [], done: true });
      await fake.dispatcher.handleContentMessage(
        'task-1',
        contentMessage(SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE, done),
      );
      fake.dispatcher.handleAck({
        batchId: done.batchId,
        status: 'accepted',
        retryable: false,
      });
      await vi.advanceTimersByTimeAsync(0);

      expect(fake.dispatcher.status('task-1')).toMatchObject({
        status: 'partial',
        progress: { posts: 1, details: 1 },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('times out a hung detail arm send and closes its tab', async () => {
    vi.useFakeTimers();
    try {
      const fake = harness({
        detailTimeoutMs: 60_000,
        sendToTab: async (tabId) => {
          if (tabId === 1) {
            return undefined;
          }
          // Never resolves: the loop must not await the arm send.
          return new Promise<never>(() => undefined);
        },
      });
      await fake.dispatcher.accept(task({ depth: 'posts_metrics', maxDetailPosts: 1 }));
      const search = batch();
      await fake.dispatcher.handleContentMessage(
        'task-1',
        contentMessage(SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE, search),
      );
      fake.dispatcher.handleAck({
        batchId: search.batchId,
        status: 'accepted',
        retryable: false,
      });

      const pending = fake.dispatcher.handleContentMessage('task-1', {
        type: SOCIAL_CAPTURE_SEARCH_COMPLETE_MESSAGE,
        taskId: 'task-1',
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(fake.created).toHaveLength(2);

      await vi.advanceTimersByTimeAsync(60_000);
      await pending;

      expect(fake.closed).toContain(2);
      expect(fake.dispatcher.status('task-1')?.warnings).toMatchObject([
        expect.stringContaining('timed out after 60000ms'),
      ]);
      expect(fake.dispatcher.status('task-1')?.errors).toMatchObject([{ code: 'DETAIL_TIMEOUT' }]);

      const done = batch({ batchId: 'done-after-hung-send', records: [], done: true });
      await fake.dispatcher.handleContentMessage(
        'task-1',
        contentMessage(SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE, done),
      );
      fake.dispatcher.handleAck({
        batchId: done.batchId,
        status: 'accepted',
        retryable: false,
      });
      await vi.advanceTimersByTimeAsync(0);

      expect(fake.dispatcher.status('task-1')).toMatchObject({ status: 'partial' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancelling while a detail page waits closes it and stops the loop', async () => {
    const fake = harness();

    await fake.dispatcher.accept(task({ depth: 'posts_metrics', maxDetailPosts: 2 }));
    await fake.dispatcher.handleContentMessage(
      'task-1',
      contentMessage(SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE, batch()),
    );

    const pending = fake.dispatcher.handleContentMessage('task-1', {
      type: SOCIAL_CAPTURE_SEARCH_COMPLETE_MESSAGE,
      taskId: 'task-1',
    });
    await vi.waitFor(() => {
      expect(fake.arms).toHaveLength(2);
    });

    await fake.dispatcher.cancel('task-1');
    await pending;

    expect(fake.dispatcher.status('task-1')).toMatchObject({ status: 'cancelled' });
    expect(fake.closed).toEqual(expect.arrayContaining([1, 2]));
    expect(statuses(fake.sent).at(-1)).toMatchObject({
      taskId: 'task-1',
      status: 'cancelled',
    });
  });
});

describe('createSocialTaskDispatcher fatal stops', () => {
  it('stops immediately on a 403 and keeps already forwarded batches', async () => {
    const fake = harness();
    await fake.dispatcher.accept(task({ depth: 'posts' }));

    await fake.dispatcher.handleContentMessage(
      'task-1',
      contentMessage(SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE, batch()),
    );
    await fake.dispatcher.handleContentMessage(
      'task-1',
      contentMessage(SOCIAL_CAPTURE_STATUS_ENVELOPE_TYPE, {
        taskId: 'task-1',
        status: 'failed',
        errorCode: 'HTTP 403',
        message: 'the platform refused the request',
      }),
    );

    expect(fake.dispatcher.status('task-1')).toMatchObject({
      status: 'failed',
      errorCode: 'FORBIDDEN',
      progress: { posts: 1 },
    });
    expect(statuses(fake.sent).at(-1)).toMatchObject({
      status: 'failed',
      errorCode: 'FORBIDDEN',
    });
    expect(fake.closed).toEqual([1]);
    // No retry: exactly the initial arm was attempted.
    expect(fake.arms).toHaveLength(1);

    await fake.dispatcher.cancel('task-1');
    expect(fake.dispatcher.status('task-1')?.status).toBe('failed');
  });

  it('reports a capture with no rows as failed even after a done marker', async () => {
    const fake = harness();
    await fake.dispatcher.accept(task({ depth: 'posts' }));
    await fake.dispatcher.handleContentMessage('task-1', {
      type: SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE,
      payload: batch({ batchId: 'empty-done', records: [], done: true }),
    });
    fake.dispatcher.handleAck({
      batchId: 'empty-done',
      status: 'accepted',
      retryable: false,
    });

    await vi.waitFor(() => {
      expect(fake.dispatcher.status('task-1')).toMatchObject({
        status: 'failed',
        errorCode: 'NO_DATA_CAPTURED',
      });
    });
  });
});

describe('createSocialTaskDispatcher acknowledgements', () => {
  it('times out a lost final ack, releases the gate and finalizes partial', async () => {
    vi.useFakeTimers();
    try {
      const fake = harness({ ackTimeoutMs: 5_000 });
      await fake.dispatcher.accept(task({ depth: 'posts' }));
      const done = batch({ batchId: 'lost-done', records: [record(0)], done: true });
      await fake.dispatcher.handleContentMessage(
        'task-1',
        contentMessage(SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE, done),
      );

      expect(fake.dispatcher.status('task-1')?.status).toBe('running');
      await vi.advanceTimersByTimeAsync(5_000);
      await vi.advanceTimersByTimeAsync(0);

      expect(fake.dispatcher.status('task-1')).toMatchObject({
        status: 'partial',
        errorCode: 'PARTIAL_CAPTURE',
        progress: { posts: 1 },
      });
      expect(fake.dispatcher.status('task-1')?.warnings).toMatchObject([
        expect.stringContaining('was not acknowledged within 5000ms'),
      ]);
      expect(fake.dispatcher.status('task-1')?.errors).toMatchObject([{ code: 'ACK_TIMEOUT' }]);
      expect(fake.closed).toContain(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports an unacknowledged batch in status warnings without spinning', async () => {
    let timestamp = Date.parse(NOW);
    const fake = harness({
      now: () => new Date(timestamp).toISOString(),
      ackTimeoutMs: 1_000,
    });
    await fake.dispatcher.accept(task({ depth: 'posts' }));
    const payload = batch();
    await fake.dispatcher.handleContentMessage(
      'task-1',
      contentMessage(SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE, payload),
    );

    expect(fake.dispatcher.status('task-1')?.warnings).toEqual([]);
    timestamp += 1_001;
    expect(fake.dispatcher.status('task-1')?.warnings).toEqual([
      `batch ${payload.batchId} was not acknowledged within 1000ms`,
    ]);

    // A late ack is ignored after the timeout, without another warning.
    fake.dispatcher.handleAck({
      batchId: payload.batchId,
      status: 'accepted',
      retryable: false,
    });
    expect(fake.dispatcher.status('task-1')?.warnings).toHaveLength(1);
    expect(fake.dispatcher.status('task-1')?.errors).toMatchObject([{ code: 'ACK_TIMEOUT' }]);
  });

  it('rejects a multi-task pending-ack overflow without evicting another task', async () => {
    const fake = harness({ maxPendingAcks: 1 });

    await fake.dispatcher.accept(task({ taskId: 'task-1', depth: 'posts' }));
    const first = batch({ batchId: 'batch-task-1' });
    await fake.dispatcher.handleContentMessage(
      'task-1',
      contentMessage(SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE, first),
    );

    await fake.dispatcher.accept(task({ taskId: 'task-2', depth: 'posts' }));
    const second = batch({
      taskId: 'task-2',
      batchId: 'batch-task-2',
      records: [record(0)],
      done: true,
    });
    await fake.dispatcher.handleContentMessage(
      'task-2',
      contentMessage(SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE, second),
    );

    // The incoming task is rejected; the already-gated task keeps its ack.
    expect(fake.dispatcher.status('task-2')).toMatchObject({
      status: 'failed',
      errorCode: 'ACK_QUEUE_FULL',
    });
    expect(batches(fake.sent).map((payload) => payload.taskId)).toEqual(['task-1']);
    expect(fake.dispatcher.status('task-1')?.status).toBe('running');

    fake.dispatcher.handleAck({
      batchId: first.batchId,
      status: 'accepted',
      retryable: false,
    });
    const done = batch({ batchId: 'done-task-1', records: [], done: true });
    await fake.dispatcher.handleContentMessage(
      'task-1',
      contentMessage(SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE, done),
    );
    fake.dispatcher.handleAck({
      batchId: done.batchId,
      status: 'accepted',
      retryable: false,
    });
    await vi.waitFor(() => {
      expect(fake.dispatcher.status('task-1')?.status).toBe('completed');
    });
  });

  it('waits for the final done-batch ack and completes after a retryable rejection', async () => {
    const fake = harness({
      maxAckAttempts: 2,
      ackRetryDelayMs: 10,
    });
    await fake.dispatcher.accept(task({ depth: 'posts' }));
    const done = batch({ batchId: 'done-batch', records: [record(0)], done: true });
    await fake.dispatcher.handleContentMessage(
      'task-1',
      contentMessage(SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE, done),
    );

    // The done batch is forwarded but the task may not complete until its ack.
    expect(batches(fake.sent)).toHaveLength(1);
    expect(fake.dispatcher.status('task-1')?.status).toBe('running');

    fake.dispatcher.handleAck({
      batchId: done.batchId,
      status: 'rejected',
      retryable: true,
      errorCode: 'BUSY',
    });
    await vi.waitFor(() => {
      expect(batches(fake.sent)).toHaveLength(2);
    });
    expect(fake.dispatcher.status('task-1')?.status).toBe('running');

    fake.dispatcher.handleAck({
      batchId: done.batchId,
      status: 'accepted',
      retryable: false,
    });
    await vi.waitFor(() => {
      expect(fake.dispatcher.status('task-1')?.status).toBe('completed');
    });
    expect(fake.dispatcher.status('task-1')?.progress.posts).toBe(1);
    await vi.waitFor(() => {
      expect(fake.closed).toEqual([1]);
    });
  });

  it('fails a done task on a permanent final-batch rejection without losing counts', async () => {
    const fake = harness();
    await fake.dispatcher.accept(task({ depth: 'posts' }));
    const done = batch({ batchId: 'done-batch', records: [record(0)], done: true });
    await fake.dispatcher.handleContentMessage(
      'task-1',
      contentMessage(SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE, done),
    );

    fake.dispatcher.handleAck({
      batchId: done.batchId,
      status: 'rejected',
      retryable: false,
      errorCode: 'INVALID_BATCH',
      message: 'the desktop could not ingest the batch',
    });

    await vi.waitFor(() => {
      expect(fake.dispatcher.status('task-1')).toMatchObject({
        status: 'failed',
        errorCode: 'INVALID_BATCH',
        progress: { posts: 1 },
      });
    });
    expect(fake.dispatcher.status('task-1')?.status).not.toBe('completed');
    await vi.waitFor(() => {
      expect(fake.closed).toEqual([1]);
    });
  });

  it('fails after the bounded retry budget is exhausted', async () => {
    const fake = harness({
      maxAckAttempts: 2,
      ackRetryDelayMs: 10,
    });
    await fake.dispatcher.accept(task({ depth: 'posts' }));
    const payload = batch();
    await fake.dispatcher.handleContentMessage(
      'task-1',
      contentMessage(SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE, payload),
    );

    fake.dispatcher.handleAck({
      batchId: payload.batchId,
      status: 'rejected',
      retryable: true,
      errorCode: 'BUSY',
    });
    await vi.waitFor(() => {
      expect(batches(fake.sent)).toHaveLength(2);
    });

    fake.dispatcher.handleAck({
      batchId: payload.batchId,
      status: 'rejected',
      retryable: true,
      errorCode: 'STILL_BUSY',
    });
    await vi.waitFor(() => {
      expect(fake.dispatcher.status('task-1')).toMatchObject({
        status: 'failed',
        errorCode: 'STILL_BUSY',
      });
    });
  });
});
