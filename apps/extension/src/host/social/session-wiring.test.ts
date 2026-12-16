import type {
  SocialCaptureBatchPayload,
  SocialCaptureComment,
  SocialCaptureRecord,
} from '@product-scout/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
  InMemorySocialCaptureStore,
  SocialCaptureQueue,
} from '../../../messaging/social-capture.ts';
import { CONTENT_PING_MESSAGE } from '../execution/tab-manager.ts';
import { SOCIAL_CAPTURE_ARM_MESSAGE } from './bridge.ts';
import {
  buildPhaseCompleteMessage,
  createPageBookkeeping,
  createResetGate,
  createResetSequencer,
  createSocialBatchSender,
  createTaskSeenTracker,
  DEFAULT_SOCIAL_ARM_CAPS,
  isTrustedUserInput,
  parseSocialArmConfig,
  parseSocialCaptureAckMessage,
  resetCaptureQueue,
  resolveDetailPhase,
  resolveSessionScrollSteps,
  respondToContentPing,
  SOCIAL_CAPTURE_CONTENT_ACK_MESSAGE,
  SOCIAL_CAPTURE_CONTENT_BATCH_MESSAGE,
} from './session-wiring.ts';

const NOW = '2026-12-12T00:00:00.000Z';
const SUBJECT = { type: 'keyword' as const, id: 'keyword-1' };

function record(index = 0): SocialCaptureRecord {
  return {
    schemaVersion: 1,
    captureId: `capture-${index}`,
    platform: 'reddit',
    externalId: `post-${index}`,
    kind: 'post',
    url: `https://www.reddit.com/r/mugs/comments/${index}`,
    provenance: {
      accessMethod: 'user-assisted',
      provider: 'chrome-extension',
      sourceUrl: `https://www.reddit.com/r/mugs/comments/${index}`,
      capturedAt: NOW,
    },
  };
}

function comment(index = 0): SocialCaptureComment {
  return {
    schemaVersion: 1,
    captureId: `capture-comment-${index}`,
    platform: 'reddit',
    postExternalId: 'post-0',
    externalId: `comment-${index}`,
    text: 'A useful comment',
    provenance: {
      accessMethod: 'user-assisted',
      provider: 'chrome-extension',
      sourceUrl: 'https://www.reddit.com/r/mugs/comments/0',
      capturedAt: NOW,
    },
  };
}

function queue(): SocialCaptureQueue {
  return new SocialCaptureQueue({ store: new InMemorySocialCaptureStore() });
}

function sentPayloads(sent: unknown[]): unknown[] {
  return sent.map((message) => (message as { payload?: unknown }).payload);
}

describe('respondToContentPing', () => {
  it('answers the TabManager ping with the document URL', () => {
    expect(respondToContentPing({ type: CONTENT_PING_MESSAGE }, 'https://x.com/home')).toEqual({
      ready: true,
      url: 'https://x.com/home',
    });
  });

  it('ignores every other runtime message', () => {
    expect(
      respondToContentPing({ type: 'social.capture.arm' }, 'https://x.com/home'),
    ).toBeUndefined();
    expect(respondToContentPing(null, 'https://x.com/home')).toBeUndefined();
  });
});

describe('resolveSessionScrollSteps', () => {
  it('honors a lower requested maxPages and caps higher values at 20', () => {
    expect(resolveSessionScrollSteps(8)).toBe(8);
    expect(resolveSessionScrollSteps(1)).toBe(1);
    expect(resolveSessionScrollSteps(20)).toBe(20);
    expect(resolveSessionScrollSteps(100)).toBe(20);
    expect(resolveSessionScrollSteps(0)).toBe(1);
    expect(resolveSessionScrollSteps(undefined)).toBe(20);
    expect(resolveSessionScrollSteps(Number.NaN)).toBe(20);
  });
});

describe('parseSocialArmConfig', () => {
  it('keeps the task id, depth, mode and every cap from the arm message', () => {
    const config = parseSocialArmConfig({
      type: SOCIAL_CAPTURE_ARM_MESSAGE,
      taskId: 'task-1',
      depth: 'posts_metrics_comments',
      caps: {
        maxItems: 42,
        maxPages: 3,
        maxDetailPosts: 7,
        maxCommentsPerPost: 20,
        maxComments: 80,
      },
    });

    expect(config).toEqual({
      taskId: 'task-1',
      mode: 'task',
      depth: 'posts_metrics_comments',
      caps: {
        maxItems: 42,
        maxPages: 3,
        maxDetailPosts: 7,
        maxCommentsPerPost: 20,
        maxComments: 80,
      },
    });
  });

  it('defaults missing task caps and session depth, and keeps a session subject', () => {
    const config = parseSocialArmConfig({
      type: SOCIAL_CAPTURE_ARM_MESSAGE,
      sessionId: 'session:00000000-0000-4000-8000-000000000000',
      subject: SUBJECT,
      query: ' ceramic mug ',
    });

    expect(config).toMatchObject({
      mode: 'session',
      sessionId: 'session:00000000-0000-4000-8000-000000000000',
      depth: 'posts_metrics_comments',
      // A missing session cap defaults to the 20-step session budget, not the
      // 5-page task budget.
      caps: { ...DEFAULT_SOCIAL_ARM_CAPS, maxPages: 20 },
      subject: SUBJECT,
      query: 'ceramic mug',
    });
  });

  it('keeps a session maxPages of 20, the design session scroll cap', () => {
    const config = parseSocialArmConfig({
      type: SOCIAL_CAPTURE_ARM_MESSAGE,
      sessionId: 'session:00000000-0000-4000-8000-000000000000',
      subject: SUBJECT,
      depth: 'posts_metrics_comments',
      caps: { maxPages: 20, maxItems: 100, maxComments: 500 },
    });

    expect(config?.caps.maxPages).toBe(20);
  });

  it('clamps invalid caps back to their defaults', () => {
    const config = parseSocialArmConfig({
      type: SOCIAL_CAPTURE_ARM_MESSAGE,
      taskId: 'task-1',
      depth: 'posts',
      caps: { maxItems: -5, maxPages: 99, maxDetailPosts: -1, maxComments: 1.5 },
    });

    expect(config?.caps).toEqual(DEFAULT_SOCIAL_ARM_CAPS);
  });

  it('keeps a zero remaining-budget cap for task-wide limits', () => {
    const config = parseSocialArmConfig({
      type: SOCIAL_CAPTURE_ARM_MESSAGE,
      taskId: 'task-1',
      depth: 'posts',
      caps: { maxItems: 0, maxComments: 0 },
    });

    expect(config?.caps.maxItems).toBe(0);
    expect(config?.caps.maxComments).toBe(0);
  });

  it('rejects an arm message without a task or session id', () => {
    expect(
      parseSocialArmConfig({
        type: SOCIAL_CAPTURE_ARM_MESSAGE,
        depth: 'posts',
      }),
    ).toBeUndefined();
  });
});

describe('createSocialBatchSender task mode', () => {
  it('forces done:false on an intermediate batch and releases it on ack', async () => {
    const captureQueue = queue();
    await captureQueue.enqueue(record());
    const sent: unknown[] = [];
    const sender = createSocialBatchSender({
      queue: captureQueue,
      send: async (message) => {
        sent.push(message);
      },
      mode: 'task',
      taskId: 'task-1',
      platform: 'reddit',
      now: () => Date.parse(NOW),
    });

    await sender.flush();

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      type: SOCIAL_CAPTURE_CONTENT_BATCH_MESSAGE,
      payload: {
        taskId: 'task-1',
        mode: 'task',
        done: false,
        records: [expect.objectContaining({ externalId: 'post-0' })],
      },
    });
    const payload = sentPayloads(sent)[0] as { batchId: string };
    expect(await captureQueue.pendingCount()).toBe(1);

    expect(
      await sender.ack({ batchId: payload.batchId, status: 'accepted', retryable: false }),
    ).toBe(true);
    expect(await captureQueue.pendingCount()).toBe(0);
    expect(sender.inFlightBatchId()).toBeUndefined();
  });

  it('never duplicates an in-flight batch', async () => {
    const captureQueue = queue();
    await captureQueue.enqueue(record());
    const sent: unknown[] = [];
    const sender = createSocialBatchSender({
      queue: captureQueue,
      send: async (message) => {
        sent.push(message);
      },
      mode: 'task',
      taskId: 'task-1',
      platform: 'reddit',
    });

    await sender.flush();
    await sender.flush();

    expect(sent).toHaveLength(1);
  });

  it('never emits a done marker in task mode', async () => {
    const captureQueue = queue();
    const sent: unknown[] = [];
    const sender = createSocialBatchSender({
      queue: captureQueue,
      send: async (message) => {
        sent.push(message);
      },
      mode: 'task',
      taskId: 'task-1',
      platform: 'reddit',
      now: () => Date.parse(NOW),
      createDoneBatchId: () => 'batch-done-1',
    });

    const payload = await sender.finish();

    // The dispatcher owns the single task done marker.
    expect(payload).toBeUndefined();
    expect(sent).toHaveLength(0);
    expect(await sender.finish()).toBeUndefined();
  });

  it('flushes queued records before the session done marker', async () => {
    const captureQueue = queue();
    await captureQueue.enqueue(record());
    await captureQueue.enqueueComment(comment());
    const sent: { payload?: { batchId: string; done: boolean } }[] = [];
    const sender = createSocialBatchSender({
      queue: captureQueue,
      send: async (message) => {
        sent.push(message as { payload?: { batchId: string; done: boolean } });
        const batchId = (message as { payload: { batchId: string } }).payload.batchId;
        // Simulate the desktop/background ack turning around immediately.
        queueMicrotask(() => {
          void sender.ack({ batchId, status: 'accepted', retryable: false });
        });
      },
      mode: 'session',
      sessionId: 'session:00000000-0000-4000-8000-000000000000',
      platform: 'reddit',
      session: { subject: SUBJECT },
      now: () => Date.parse(NOW),
      pollIntervalMs: 1,
    });

    await sender.finish();

    expect(sent.length).toBeGreaterThanOrEqual(2);
    const last = sent[sent.length - 1]?.payload;
    expect(last?.done).toBe(true);
    expect(sent[0]?.payload?.done).toBe(false);
  });
});

describe('createSocialBatchSender session mode', () => {
  it('tags the first session batch with the subject and query', async () => {
    const captureQueue = queue();
    await captureQueue.enqueue(record());
    const sent: unknown[] = [];
    const sender = createSocialBatchSender({
      queue: captureQueue,
      send: async (message) => {
        sent.push(message);
      },
      mode: 'session',
      sessionId: 'session:00000000-0000-4000-8000-000000000000',
      platform: 'reddit',
      session: { subject: SUBJECT, query: 'mug' },
      now: () => Date.parse(NOW),
    });

    await sender.flush();

    expect(sentPayloads(sent)[0]).toMatchObject({
      sessionId: 'session:00000000-0000-4000-8000-000000000000',
      mode: 'session',
      done: false,
      session: { subject: SUBJECT, query: 'mug' },
    });
  });

  it('carries the subject on the done marker when nothing was streamed', async () => {
    const sender = createSocialBatchSender({
      queue: queue(),
      send: async () => undefined,
      mode: 'session',
      sessionId: 'session:00000000-0000-4000-8000-000000000000',
      platform: 'reddit',
      session: { subject: SUBJECT },
      now: () => Date.parse(NOW),
      createDoneBatchId: () => 'batch-done-session',
    });

    const payload = await sender.finish();

    expect(payload).toMatchObject({
      batchId: 'batch-done-session',
      mode: 'session',
      done: true,
      records: [],
      session: { subject: SUBJECT },
    });
  });
});

describe('createSocialBatchSender acknowledgement handling', () => {
  it('retries a retryable rejection after the bounded backoff', async () => {
    const captureQueue = queue();
    await captureQueue.enqueue(record());
    const sent: { payload: { batchId: string } }[] = [];
    let clock = 0;
    const sender = createSocialBatchSender({
      queue: captureQueue,
      send: async (message) => {
        sent.push(message as { payload: { batchId: string } });
      },
      mode: 'task',
      taskId: 'task-1',
      platform: 'reddit',
      now: () => clock,
      sleep: async () => undefined,
      retryBaseDelayMs: 10,
    });

    await sender.flush();
    const batchId = sent[0]?.payload.batchId ?? '';
    expect(
      await sender.ack({ batchId, status: 'rejected', retryable: true, errorCode: 'BUSY' }),
    ).toBe(false);
    expect(await captureQueue.pendingCount()).toBe(1);

    clock += 20;
    await sender.flush();

    expect(sent).toHaveLength(2);
    expect(sent[1]?.payload.batchId).toBe(batchId);
    expect(await captureQueue.pendingCount()).toBe(1);
  });

  it('drops a permanently rejected session batch instead of stalling capture', async () => {
    const captureQueue = queue();
    await captureQueue.enqueue(record());
    const sent: unknown[] = [];
    const sender = createSocialBatchSender({
      queue: captureQueue,
      send: async (message) => {
        sent.push(message);
      },
      mode: 'session',
      sessionId: 'session:00000000-0000-4000-8000-000000000000',
      platform: 'reddit',
      session: { subject: SUBJECT },
    });

    await sender.flush();
    const batchId = (sentPayloads(sent)[0] as { batchId: string }).batchId;
    expect(
      await sender.ack({
        batchId,
        status: 'rejected',
        retryable: false,
        errorCode: 'UNSUPPORTED',
      }),
    ).toBe(true);
    expect(await captureQueue.pendingCount()).toBe(0);
    expect(sender.inFlightBatchId()).toBeUndefined();

    const done = await sender.finish();
    expect(done?.done).toBe(true);
    expect(done?.warnings?.[0]).toContain('UNSUPPORTED');
  });

  it('enforces streamed post caps in session mode', async () => {
    const captureQueue = queue();
    await captureQueue.enqueue(record(0));
    await captureQueue.enqueue(record(1));
    const sent: unknown[] = [];
    const sender = createSocialBatchSender({
      queue: captureQueue,
      send: async (message) => {
        sent.push(message);
      },
      mode: 'session',
      sessionId: 'session:00000000-0000-4000-8000-000000000000',
      platform: 'reddit',
      session: { subject: SUBJECT },
      maxPosts: 1,
      maxComments: 10,
    });

    await sender.flush();

    const payload = sentPayloads(sent)[0] as { batchId: string; records: unknown[] };
    expect(payload.records).toHaveLength(1);
    expect(
      await sender.ack({ batchId: payload.batchId, status: 'accepted', retryable: false }),
    ).toBe(true);
    await sender.flush();

    expect(sent).toHaveLength(1);
    expect(await captureQueue.pendingCount()).toBe(0);
  });
});

describe('retry lifecycle', () => {
  it('cancels a scheduled retry when the accepted ack arrives first', async () => {
    vi.useFakeTimers();
    try {
      const captureQueue = queue();
      await captureQueue.enqueue(record(0));
      const sent: unknown[] = [];
      const sender = createSocialBatchSender({
        queue: captureQueue,
        send: async (message) => {
          sent.push(message);
        },
        mode: 'task',
        taskId: 'task-1',
        platform: 'reddit',
        retryBaseDelayMs: 100,
        maxAckRetries: 2,
      });

      await sender.flush();
      const batchId = (sentPayloads(sent)[0] as { batchId: string }).batchId;
      await sender.ack({ batchId, status: 'rejected', retryable: true, errorCode: 'BUSY' });
      expect(sender.inFlightBatchId()).toBeUndefined();
      expect(await captureQueue.pendingCount()).toBe(1);

      // The dispatcher's own retry was accepted before our timer fired.
      await sender.ack({ batchId, status: 'accepted', retryable: false });
      expect(await captureQueue.pendingCount()).toBe(0);

      await vi.advanceTimersByTimeAsync(500);
      expect(sent).toHaveLength(1);

      await captureQueue.enqueue(record(1));
      await sender.flush();
      expect(sent).toHaveLength(2);
      expect(await captureQueue.pendingCount()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('releases a permanently rejected batch after its retry send failed', async () => {
    vi.useFakeTimers();
    try {
      const captureQueue = queue();
      await captureQueue.enqueue(record(0));
      let sends = 0;
      const sender = createSocialBatchSender({
        queue: captureQueue,
        send: async () => {
          sends += 1;
          if (sends > 1) {
            throw new Error('background offline');
          }
        },
        mode: 'task',
        taskId: 'task-1',
        platform: 'reddit',
        retryBaseDelayMs: 50,
        maxAckRetries: 2,
      });

      await sender.flush();
      const batchId = 'social-batch:unknown';
      // Read the actual id from the queued entry through a fresh drain is not
      // needed: the sender stored it as the only in-flight batch.
      const inFlight = sender.inFlightBatchId() ?? batchId;
      await sender.ack({ batchId: inFlight, status: 'rejected', retryable: true });
      await vi.advanceTimersByTimeAsync(100);
      expect(sender.inFlightBatchId()).toBeUndefined();

      await sender.ack({
        batchId: inFlight,
        status: 'rejected',
        retryable: false,
        errorCode: 'NOPE',
      });

      expect(await captureQueue.pendingCount()).toBe(0);
      expect(sender.warnings().some((warning) => warning.includes('NOPE'))).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('force-clears pending entries while a batch is in flight', async () => {
    const captureQueue = queue();
    await captureQueue.enqueue(record(0));
    await captureQueue.enqueue(record(1));
    const sender = createSocialBatchSender({
      queue: captureQueue,
      send: async () => undefined,
      mode: 'task',
      taskId: 'task-1',
      platform: 'reddit',
    });

    await sender.flush();
    expect(sender.inFlightBatchId()).toBeDefined();
    expect(await captureQueue.pendingCount()).toBe(2);

    await sender.forceClearQueue();

    expect(await captureQueue.pendingCount()).toBe(0);
    expect(sender.inFlightBatchId()).toBeUndefined();
  });

  it('never sends after dispose', async () => {
    const captureQueue = queue();
    const sent: unknown[] = [];
    const sender = createSocialBatchSender({
      queue: captureQueue,
      send: async (message) => {
        sent.push(message);
      },
      mode: 'task',
      taskId: 'task-1',
      platform: 'reddit',
    });

    await sender.dispose();
    await captureQueue.enqueue(record(0));
    sender.notifyAccepted();
    await sender.flush();

    expect(sent).toHaveLength(0);
    expect(sender.inFlightBatchId()).toBeUndefined();
  });

  it('carries sender warnings into the phase-complete message', async () => {
    const captureQueue = queue();
    await captureQueue.enqueue(record(0));
    const sender = createSocialBatchSender({
      queue: captureQueue,
      send: async () => undefined,
      mode: 'task',
      taskId: 'task-1',
      platform: 'reddit',
      idleTimeoutMs: 5,
      pollIntervalMs: 1,
    });
    await sender.flush();
    await sender.finish();

    const message = buildPhaseCompleteMessage({
      type: 'social.capture.search-complete',
      taskId: 'task-1',
      postUrls: [],
      warnings: sender.warnings(),
    });

    expect(message['warnings']).toEqual(
      expect.arrayContaining([expect.stringContaining('QUEUE_IDLE_TIMEOUT')]),
    );
  });

  it('reports a task-mode idle timeout warning when records remain unsent', async () => {
    const captureQueue = queue();
    await captureQueue.enqueue(record(0));
    const sender = createSocialBatchSender({
      queue: captureQueue,
      send: async () => undefined,
      mode: 'task',
      taskId: 'task-1',
      platform: 'reddit',
      idleTimeoutMs: 5,
      pollIntervalMs: 1,
    });

    await sender.flush();
    const result = await sender.finish();

    expect(result).toBeUndefined();
    expect(sender.warnings().some((warning) => warning.startsWith('QUEUE_IDLE_TIMEOUT'))).toBe(
      true,
    );
    expect(await captureQueue.pendingCount()).toBe(1);
  });
});

describe('streamed caps and queue reset', () => {
  it('enforces maxCommentsPerPost in streamed session batches', async () => {
    const captureQueue = queue();
    await captureQueue.enqueueComment(comment(0));
    await captureQueue.enqueueComment(comment(1));
    const sent: unknown[] = [];
    const sender = createSocialBatchSender({
      queue: captureQueue,
      send: async (message) => {
        sent.push(message);
      },
      mode: 'session',
      sessionId: 'session:00000000-0000-4000-8000-000000000000',
      platform: 'reddit',
      session: { subject: SUBJECT },
      maxComments: 10,
      maxCommentsPerPost: 1,
    });

    await sender.flush();

    const payload = sentPayloads(sent)[0] as { batchId: string; comments: unknown[] };
    expect(payload.comments).toHaveLength(1);
    expect(
      await sender.ack({ batchId: payload.batchId, status: 'accepted', retryable: false }),
    ).toBe(true);
    await sender.flush();

    expect(sent).toHaveLength(1);
    expect(await captureQueue.pendingCount()).toBe(0);
  });

  it('clears the queue only after the accept chain settles', async () => {
    const captureQueue = queue();
    const sender = createSocialBatchSender({
      queue: captureQueue,
      send: async () => undefined,
      mode: 'task',
      taskId: 'task-1',
      platform: 'reddit',
    });
    const order: string[] = [];
    let lateEnqueue = false;

    const removed = await resetCaptureQueue({
      waitForAcceptChain: async () => {
        if (order.length === 0) {
          await captureQueue.enqueue(record(0));
          order.push('normalized');
        }
      },
      clearQueue: async () => {
        order.push('clear');
        const removedNow = await sender.clearQueue();
        if (!lateEnqueue) {
          // A pre-arm hook result that normalizes while the first clear is in
          // flight must be caught by the repeated reset, not attributed to the
          // new capture.
          lateEnqueue = true;
          await captureQueue.enqueue(record(1));
        }
        return removedNow;
      },
      pendingCount: () => captureQueue.pendingCount(),
      onCleared: () => {
        order.push('buffering');
      },
    });

    expect(removed).toEqual({ removed: 2, pending: 0, ok: true, stale: false });
    expect(order).toEqual(['normalized', 'clear', 'clear', 'buffering']);
    expect(await captureQueue.pendingCount()).toBe(0);
  });
});

describe('cross-phase task state', () => {
  it('counts duplicate records across two pages only once against the budget', async () => {
    const tracker = createTaskSeenTracker();
    const streamed: string[] = [];

    async function streamPage(records: SocialCaptureRecord[], remaining: number): Promise<void> {
      const captureQueue = queue();
      for (const entry of records) {
        if (tracker.checkAndMark('task-1', 'post', `${entry.platform}:${entry.externalId}`)) {
          await captureQueue.enqueue(entry);
        }
      }
      const sender = createSocialBatchSender({
        queue: captureQueue,
        send: async () => undefined,
        mode: 'task',
        taskId: 'task-1',
        platform: 'reddit',
        maxPosts: remaining,
      });
      await sender.flush();
      const counts = sender.streamedCounts();
      for (let index = 0; index < counts.posts; index += 1) {
        streamed.push('sent');
      }
    }

    await streamPage([record(0)], 2);
    // Page two sees the duplicate from page one plus one new record.
    await streamPage([record(0), record(1)], 1);

    expect(streamed).toHaveLength(2);
    expect(tracker.checkAndMark('task-1', 'post', 'reddit:post-0')).toBe(false);
    expect(tracker.checkAndMark('task-1', 'post', 'reddit:post-1')).toBe(false);
  });

  it('dedupes post and comment keys across phases', () => {
    const tracker = createTaskSeenTracker();
    tracker.seed('task-1', ['reddit:post-1'], ['reddit:comment-1']);

    expect(tracker.checkAndMark('task-1', 'post', 'reddit:post-1')).toBe(false);
    expect(tracker.checkAndMark('task-1', 'comment', 'reddit:comment-1')).toBe(false);
    expect(tracker.checkAndMark('task-1', 'post', 'reddit:post-2')).toBe(true);
    expect(tracker.checkAndMark('task-1', 'comment', 'reddit:comment-2')).toBe(true);
  });

  it('resets counters and URLs only after the in-flight accept chain drains', async () => {
    const bookkeeping = createPageBookkeeping();
    bookkeeping.recordAccepted(2, 3);
    bookkeeping.addPostUrl('https://www.reddit.com/r/mugs/comments/1');
    bookkeeping.beginReset();

    // A pre-arm normalization result lands while the reset is in progress.
    bookkeeping.recordAccepted(1, 1);
    bookkeeping.addPostUrl('https://www.reddit.com/r/mugs/comments/2');

    await resetCaptureQueue({
      waitForAcceptChain: async () => {
        bookkeeping.recordAccepted(1, 0);
      },
      clearQueue: async () => 0,
      pendingCount: async () => 0,
      onCleared: () => {
        bookkeeping.reset('session');
      },
    });

    expect(bookkeeping.totals()).toEqual({ posts: 0, comments: 0 });
    expect(bookkeeping.postUrls()).toEqual([]);
    expect(bookkeeping.buffering()).toBe(true);
    expect(bookkeeping.isResetting()).toBe(false);
  });
});

describe('reset gate and failure handling', () => {
  it('clears pre-arm entries first and sends post-arm records only after the gate opens', async () => {
    const captureQueue = queue();
    await captureQueue.enqueue(record(0));
    const gate = createResetGate();
    gate.begin();

    let releaseClear!: () => void;
    const clearBlocked = new Promise<void>((resolve) => {
      releaseClear = resolve;
    });
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let cleared = false;
    let resetFinished = false;
    const sent: SocialCaptureBatchPayload[] = [];
    const sender = createSocialBatchSender({
      queue: captureQueue,
      send: async (message) => {
        sent.push((message as { payload: SocialCaptureBatchPayload }).payload);
      },
      mode: 'task',
      taskId: 'task-1',
      platform: 'reddit',
    });

    // A post-arm hook result waits on the gate exactly like queueObservation.
    const arriving = (async () => {
      expect(await gate.wait(1_000)).toBe('open');
      await captureQueue.enqueue(record(1));
      sender.notifyAccepted();
    })();

    const resetting = resetCaptureQueue({
      waitForAcceptChain: async () => undefined,
      clearQueue: async () => {
        markStarted();
        await clearBlocked;
        return sender.clearQueue();
      },
      pendingCount: () => captureQueue.pendingCount(),
      onCleared: () => {
        cleared = true;
        gate.open();
      },
    }).then((result) => {
      resetFinished = true;
      return result;
    });

    await started;
    // The pre-arm record is still queued, the post-arm record is gated, and
    // nothing may be sent while the clear is unresolved.
    expect(await captureQueue.pendingCount()).toBe(1);
    expect(sent).toHaveLength(0);
    expect(cleared).toBe(false);
    expect(resetFinished).toBe(false);

    releaseClear();
    const reset = await resetting;
    expect(reset).toEqual({ removed: 1, pending: 0, ok: true, stale: false });

    await vi.waitFor(() => {
      expect(sent).toHaveLength(1);
    });
    expect(sent[0]?.records.map((entry) => entry.externalId)).toEqual(['post-1']);
    expect(await captureQueue.pendingCount()).toBe(1);
    await arriving;
  });

  it('serializes overlapping resets and stops a stale generation without clearing again', async () => {
    const gate = createResetGate();
    const sequencer = createResetSequencer();
    let generation = 1;
    let releaseClear!: () => void;
    const clearBlocked = new Promise<void>((resolve) => {
      releaseClear = resolve;
    });
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });

    let aClearCalls = 0;
    let aForceCleared = false;
    let aCleared = false;
    const resetA = sequencer.run(() =>
      resetCaptureQueue({
        waitForAcceptChain: async () => undefined,
        clearQueue: async () => {
          aClearCalls += 1;
          if (aClearCalls === 1) {
            markStarted();
            await clearBlocked;
          }
          return 0;
        },
        pendingCount: async () => 1,
        forceClear: async () => {
          aForceCleared = true;
          return 0;
        },
        onCleared: () => {
          aCleared = true;
          gate.open();
        },
        isCurrent: () => generation === 1,
      }),
    );

    await started;
    // Capture B arms while A is still blocked inside its clear pass.
    generation = 2;
    gate.abort();
    gate.begin();
    let bClearCalls = 0;
    let bCleared = false;
    const resetB = sequencer.run(() =>
      resetCaptureQueue({
        waitForAcceptChain: async () => undefined,
        clearQueue: async () => {
          bClearCalls += 1;
          return 0;
        },
        pendingCount: async () => 0,
        onCleared: () => {
          bCleared = true;
          gate.open();
        },
        isCurrent: () => generation === 2,
      }),
    );

    await Promise.resolve();
    expect(bClearCalls).toBe(0);

    releaseClear();
    const outcomeA = await resetA;
    expect(outcomeA).toEqual({ removed: 0, pending: 0, ok: false, stale: true });
    expect(aCleared).toBe(false);
    expect(aForceCleared).toBe(false);

    const outcomeB = await resetB;
    expect(outcomeB).toEqual({ removed: 0, pending: 0, ok: true, stale: false });
    expect(bCleared).toBe(true);
    expect(await gate.wait(100)).toBe('open');
  });

  it('does not touch the queue when the generation is already stale', async () => {
    let clearCalls = 0;
    let forceCalls = 0;
    let cleared = false;
    const reset = await resetCaptureQueue({
      waitForAcceptChain: async () => undefined,
      clearQueue: async () => {
        clearCalls += 1;
        return 1;
      },
      forceClear: async () => {
        forceCalls += 1;
        return 0;
      },
      pendingCount: async () => 1,
      onCleared: () => {
        cleared = true;
      },
      isCurrent: () => false,
    });

    expect(reset).toEqual({ removed: 0, pending: 0, ok: false, stale: true });
    expect(clearCalls).toBe(0);
    expect(forceCalls).toBe(0);
    expect(cleared).toBe(false);
  });

  it('does not clear when pending entries survive the force-clear', async () => {
    let cleared = false;
    const reset = await resetCaptureQueue({
      waitForAcceptChain: async () => undefined,
      clearQueue: async () => 0,
      forceClear: async () => 0,
      pendingCount: async () => 2,
      onCleared: () => {
        cleared = true;
      },
    });

    expect(reset).toEqual({ removed: 0, pending: 2, ok: false, stale: false });
    expect(cleared).toBe(false);
  });
});

describe('phase resolution', () => {
  it('prefers the arm phase over the live page kind', () => {
    expect(resolveDetailPhase({ phase: 'search' }, 'detail')).toBe(false);
    expect(resolveDetailPhase({ phase: 'detail' }, 'search')).toBe(true);
    expect(resolveDetailPhase({}, 'detail')).toBe(true);
    expect(resolveDetailPhase({}, 'search')).toBe(false);
  });
});

describe('dispose timeout', () => {
  it('returns after the bounded wait when an in-flight send never resolves', async () => {
    const captureQueue = queue();
    await captureQueue.enqueue(record(0));
    let started!: () => void;
    const sendStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const sender = createSocialBatchSender({
      queue: captureQueue,
      send: async () => {
        started();
        return new Promise<never>(() => undefined);
      },
      mode: 'task',
      taskId: 'task-1',
      platform: 'reddit',
      disposeTimeoutMs: 10,
    });
    void sender.flush();
    await sendStarted;
    await sender.dispose();

    expect(sender.warnings().some((warning) => warning.startsWith('DISPOSE_TIMEOUT'))).toBe(true);
  });
});

describe('isTrustedUserInput', () => {
  it('accepts only real user gestures', () => {
    expect(isTrustedUserInput({ isTrusted: true })).toBe(true);
    expect(isTrustedUserInput({ isTrusted: false })).toBe(false);
    expect(isTrustedUserInput({})).toBe(false);
  });
});

describe('parseSocialCaptureAckMessage', () => {
  it('reads a valid background acknowledgement', () => {
    expect(
      parseSocialCaptureAckMessage({
        type: SOCIAL_CAPTURE_CONTENT_ACK_MESSAGE,
        ack: { batchId: 'batch-1', status: 'accepted', retryable: false },
      }),
    ).toEqual({ batchId: 'batch-1', status: 'accepted', retryable: false });
  });

  it('ignores another message type or an invalid ack', () => {
    expect(
      parseSocialCaptureAckMessage({
        type: 'social.capture.arm',
        ack: { batchId: 'batch-1', status: 'accepted', retryable: false },
      }),
    ).toBeUndefined();
    expect(
      parseSocialCaptureAckMessage({ type: SOCIAL_CAPTURE_CONTENT_ACK_MESSAGE, ack: {} }),
    ).toBeUndefined();
  });
});
