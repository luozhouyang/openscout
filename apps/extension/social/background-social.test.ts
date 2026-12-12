import {
  type MessageEnvelope,
  type SocialCaptureAck,
  type SocialCaptureBatchPayload,
  type SocialCaptureRecord,
  type SocialCaptureStatus,
  type SocialCaptureTask,
} from '@product-scout/contracts';
import type { Browser } from 'wxt/browser';
import { describe, expect, it } from 'vitest';

import { InMemorySocialCaptureStore, SocialCaptureQueue } from '../messaging/social-capture.ts';
import type { TabManager } from '../task-engine/tab-manager.ts';
import {
  createBackgroundSocial,
  isSocialRuntimeMessage,
  type BackgroundSocial,
} from './background-social.ts';
import { SOCIAL_CAPTURE_READY_MESSAGE } from './bridge.ts';
import {
  SOCIAL_CAPTURE_CONTENT_STATUS_MESSAGE,
  SOCIAL_CAPTURE_DETAIL_COMPLETE_MESSAGE,
  SOCIAL_CAPTURE_SEARCH_COMPLETE_MESSAGE,
  type SocialTaskDispatcher,
} from './task-dispatcher.ts';
import {
  createSocialBatchSender,
  SOCIAL_CAPTURE_CONTENT_ACK_MESSAGE,
  type SocialBatchSender,
} from './session-wiring.ts';
import { socialAckEnvelope, socialCancelEnvelope, socialTaskEnvelope } from './wire.ts';

const NOW = '2026-12-12T00:00:00.000Z';
const SESSION_ID = 'session:00000000-0000-4000-8000-000000000000';

function sender(tabId = 7): Browser.runtime.MessageSender {
  return { id: 'test-extension', tab: { id: tabId } } as unknown as Browser.runtime.MessageSender;
}

function taskPayload(overrides: Partial<SocialCaptureTask> = {}): SocialCaptureTask {
  return {
    taskId: 'task-1',
    platform: 'reddit',
    target: { kind: 'search', query: 'mug' },
    depth: 'posts',
    ...overrides,
  };
}

function batch(overrides: Partial<SocialCaptureBatchPayload> = {}): SocialCaptureBatchPayload {
  return {
    batchId: 'batch-1',
    taskId: 'task-1',
    platform: 'reddit',
    mode: 'task',
    batchIndex: 0,
    records: [],
    comments: [],
    done: true,
    warnings: [],
    capturedAt: NOW,
    ...overrides,
  };
}

function sessionBatch(
  overrides: Partial<SocialCaptureBatchPayload> = {},
): SocialCaptureBatchPayload {
  return batch({
    taskId: undefined,
    sessionId: SESSION_ID,
    mode: 'session',
    ...overrides,
  });
}

function record(index: number): SocialCaptureRecord {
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

function contentBatch(message: unknown): SocialCaptureBatchPayload {
  return (message as { payload: SocialCaptureBatchPayload }).payload;
}

interface DispatcherCalls {
  accepted: SocialCaptureTask[];
  cancelled: string[];
  acks: SocialCaptureAck[];
  content: { taskId: string; message: unknown; tabId?: number }[];
  closedTabs: number[];
}

function fakeDispatcher(): { dispatcher: SocialTaskDispatcher; calls: DispatcherCalls } {
  const calls: DispatcherCalls = {
    accepted: [],
    cancelled: [],
    acks: [],
    content: [],
    closedTabs: [],
  };
  return {
    calls,
    dispatcher: {
      accept: async (task) => {
        calls.accepted.push(task);
      },
      cancel: async (taskId) => {
        calls.cancelled.push(taskId);
      },
      handleAck: (ack) => {
        calls.acks.push(ack);
      },
      handleContentMessage: async (taskId, message, senderTabId) => {
        calls.content.push({
          taskId,
          message,
          ...(senderTabId === undefined ? {} : { tabId: senderTabId }),
        });
      },
      handleBatchFromContent: async () => undefined,
      status: () => undefined,
      handleTabClosed: (tabId) => {
        calls.closedTabs.push(tabId);
      },
    },
  };
}

interface Harness {
  social: BackgroundSocial;
  calls: DispatcherCalls;
  batches: SocialCaptureBatchPayload[];
  statuses: SocialCaptureStatus[];
  tabMessages: { tabId: number; message: unknown }[];
}

function harness(
  options: {
    maxSessionTabs?: number;
    onSendToTab?: (tabId: number, message: unknown) => Promise<void>;
  } = {},
): Harness {
  const { dispatcher, calls } = fakeDispatcher();
  const batches: SocialCaptureBatchPayload[] = [];
  const statuses: SocialCaptureStatus[] = [];
  const tabMessages: { tabId: number; message: unknown }[] = [];
  const social = createBackgroundSocial({
    tabs: {} as TabManager,
    sendEnvelope: () => undefined,
    sendBatch: (payload) => {
      batches.push(payload);
    },
    sendStatus: (status) => {
      statuses.push(status);
    },
    sendToTab: async (tabId, message) => {
      tabMessages.push({ tabId, message });
      await options.onSendToTab?.(tabId, message);
    },
    dispatcher,
    clock: () => Date.parse(NOW),
    ...(options.maxSessionTabs === undefined ? {} : { maxSessionTabs: options.maxSessionTabs }),
  });
  return { social, calls, batches, statuses, tabMessages };
}

function ackEnvelope(
  batchId: string,
  status: 'accepted' | 'rejected' = 'accepted',
  retryable = false,
): MessageEnvelope {
  return desktopEnvelope(socialAckEnvelope({ batchId, status, retryable }));
}

/** The wire builders produce extension → desktop; inbound envelopes are reversed. */
function desktopEnvelope(envelope: MessageEnvelope): MessageEnvelope {
  return { ...envelope, source: 'desktop', target: 'extension' };
}

describe('isSocialRuntimeMessage', () => {
  it('claims only social content messages', () => {
    expect(isSocialRuntimeMessage({ type: SOCIAL_CAPTURE_READY_MESSAGE })).toBe(true);
    expect(isSocialRuntimeMessage({ type: SOCIAL_CAPTURE_SEARCH_COMPLETE_MESSAGE })).toBe(true);
    expect(isSocialRuntimeMessage({ type: 'pi.internal', action: 'state.request' })).toBe(false);
    expect(isSocialRuntimeMessage(null)).toBe(false);
  });
});

describe('background-social content messages', () => {
  it('answers the ready ping idempotently', async () => {
    const fake = harness();
    const message = { type: SOCIAL_CAPTURE_READY_MESSAGE, pageUrl: 'https://www.reddit.com/' };

    await expect(fake.social.handleRuntimeMessage(message, sender())).resolves.toEqual({
      ok: true,
      ready: true,
    });
    await expect(fake.social.handleRuntimeMessage(message, sender())).resolves.toEqual({
      ok: true,
      ready: true,
    });
  });

  it('routes a task batch through the dispatcher instead of the messenger', async () => {
    const fake = harness();
    const payload = batch();
    const message = { type: 'social.capture.batch', payload };

    await expect(fake.social.handleRuntimeMessage(message, sender())).resolves.toEqual({
      ok: true,
    });
    expect(fake.calls.content).toEqual([{ taskId: 'task-1', message }]);
    expect(fake.batches).toEqual([]);
  });

  it('drops an invalid task batch before it reaches the dispatcher', async () => {
    const fake = harness();

    await expect(
      fake.social.handleRuntimeMessage({ type: 'social.capture.batch', payload: {} }, sender()),
    ).resolves.toEqual({ ok: false, code: 'INVALID_BATCH' });
    expect(fake.calls.content).toEqual([]);
  });

  it('forwards a session batch and relays the desktop ack to its tab', async () => {
    const fake = harness();
    const payload = sessionBatch();
    const message = { type: 'social.capture.batch', payload };

    await expect(fake.social.handleRuntimeMessage(message, sender(11))).resolves.toEqual({
      ok: true,
    });
    expect(fake.batches).toEqual([payload]);
    expect(fake.social.sessionTabCount()).toBe(1);

    const ack = { batchId: 'batch-1', status: 'accepted' as const, retryable: false };
    await fake.social.handleEnvelope(ackEnvelope('batch-1'));

    expect(fake.tabMessages).toEqual([
      {
        tabId: 11,
        message: { type: SOCIAL_CAPTURE_CONTENT_ACK_MESSAGE, ack },
      },
    ]);
    expect(fake.calls.acks).toEqual([]);
  });

  it('drops a session batch without a sender tab', async () => {
    const fake = harness();

    await expect(
      fake.social.handleRuntimeMessage({ type: 'social.capture.batch', payload: sessionBatch() }, {
        id: 'test-extension',
      } as Browser.runtime.MessageSender),
    ).resolves.toEqual({ ok: false, code: 'NO_SENDER_TAB' });
    expect(fake.batches).toEqual([]);
  });

  it('routes a task status to the dispatcher and a session status to the messenger', async () => {
    const fake = harness();
    const sessionStatus: SocialCaptureStatus = {
      taskId: 'task-session',
      status: 'running',
      progress: { posts: 1, comments: 0, pages: 1 },
    };
    await fake.social.handleRuntimeMessage(
      { type: 'social.capture.batch', payload: sessionBatch() },
      sender(21),
    );

    await fake.social.handleRuntimeMessage(
      { type: SOCIAL_CAPTURE_CONTENT_STATUS_MESSAGE, payload: sessionStatus },
      sender(21),
    );
    await fake.social.handleRuntimeMessage(
      {
        type: SOCIAL_CAPTURE_CONTENT_STATUS_MESSAGE,
        payload: { ...sessionStatus, taskId: 'task-2' },
      },
      sender(22),
    );

    expect(fake.statuses).toEqual([sessionStatus]);
    expect(fake.calls.content).toHaveLength(1);
    expect(fake.calls.content[0]?.taskId).toBe('task-2');
  });

  it('routes search-complete and detail-complete to the dispatcher', async () => {
    const fake = harness();

    await fake.social.handleRuntimeMessage(
      {
        type: SOCIAL_CAPTURE_SEARCH_COMPLETE_MESSAGE,
        taskId: 'task-1',
        postUrls: ['https://www.reddit.com/r/mugs/comments/1'],
      },
      sender(),
    );
    await fake.social.handleRuntimeMessage(
      { type: SOCIAL_CAPTURE_DETAIL_COMPLETE_MESSAGE, taskId: 'task-1', ok: true },
      sender(),
    );

    expect(fake.calls.content.map((entry) => entry.taskId)).toEqual(['task-1', 'task-1']);
    expect(fake.calls.content.map((entry) => entry.tabId)).toEqual([7, 7]);
  });

  it('bounds the remembered session tabs', async () => {
    const fake = harness({ maxSessionTabs: 2 });

    for (let index = 0; index < 5; index += 1) {
      await fake.social.handleRuntimeMessage(
        {
          type: 'social.capture.batch',
          payload: sessionBatch({
            batchId: `batch-${index}`,
            sessionId: `${SESSION_ID.slice(0, -1)}${index}`,
          }),
        },
        sender(30 + index),
      );
    }

    expect(fake.social.sessionTabCount()).toBe(2);
  });
});

describe('background-social desktop envelopes', () => {
  it('accepts a social.capture.task envelope', async () => {
    const fake = harness();
    const task = taskPayload();

    await fake.social.handleEnvelope(desktopEnvelope(socialTaskEnvelope(task)));

    expect(fake.calls.accepted).toEqual([task]);
  });

  it('drops an invalid task envelope', async () => {
    const fake = harness();
    const envelope = desktopEnvelope(socialTaskEnvelope(taskPayload()));
    const invalid: MessageEnvelope = { ...envelope, payload: { taskId: 'task-1' } };

    await fake.social.handleEnvelope(invalid);

    expect(fake.calls.accepted).toEqual([]);
  });

  it('cancels a social.capture.cancel envelope', async () => {
    const fake = harness();

    await fake.social.handleEnvelope(desktopEnvelope(socialCancelEnvelope('task-1')));

    expect(fake.calls.cancelled).toEqual(['task-1']);
  });

  it('routes an unknown task acknowledgement to the dispatcher', async () => {
    const fake = harness();
    const ack = { batchId: 'task-batch', status: 'accepted' as const, retryable: false };

    await fake.social.handleEnvelope(ackEnvelope('task-batch'));

    expect(fake.calls.acks).toEqual([ack]);
    expect(fake.tabMessages).toEqual([]);
  });

  it('relays a task batch acknowledgement to the task tab and the dispatcher', async () => {
    const fake = harness();
    const payload = batch({ batchId: 'task-batch' });
    await fake.social.handleRuntimeMessage({ type: 'social.capture.batch', payload }, sender(17));

    const ack = { batchId: 'task-batch', status: 'accepted' as const, retryable: false };
    await fake.social.handleEnvelope(ackEnvelope('task-batch'));

    expect(fake.calls.acks).toEqual([ack]);
    expect(fake.tabMessages).toEqual([
      { tabId: 17, message: { type: SOCIAL_CAPTURE_CONTENT_ACK_MESSAGE, ack } },
    ]);
  });

  it('forgets batch and session bindings when their tab closes', async () => {
    const fake = harness();
    await fake.social.handleRuntimeMessage(
      { type: 'social.capture.batch', payload: sessionBatch() },
      sender(31),
    );
    await fake.social.handleRuntimeMessage(
      { type: 'social.capture.batch', payload: batch({ batchId: 'task-batch' }) },
      sender(32),
    );

    fake.social.handleTabClosed(31);
    fake.social.handleTabClosed(32);

    expect(fake.calls.closedTabs).toEqual([31, 32]);
    await fake.social.handleEnvelope(ackEnvelope('batch-1'));
    await fake.social.handleEnvelope(ackEnvelope('task-batch'));

    expect(fake.tabMessages).toEqual([]);
    expect(fake.social.sessionTabCount()).toBe(0);
  });
});

describe('task batch flow with the real content sender', () => {
  it('drains, retries and acks sequential task batches without losing records', async () => {
    const captureQueue = new SocialCaptureQueue({
      store: new InMemorySocialCaptureStore(),
    });
    let senderRef: SocialBatchSender | undefined;
    const fake = harness({
      onSendToTab: async (tabId, message) => {
        if (tabId !== 41) {
          return;
        }
        const typed = message as { type?: string; ack?: unknown };
        if (typed.type === SOCIAL_CAPTURE_CONTENT_ACK_MESSAGE && typed.ack && senderRef) {
          await senderRef.ack(typed.ack as Parameters<SocialBatchSender['ack']>[0]);
        }
      },
    });
    const tabSender = sender(41);
    let clock = Date.parse(NOW);
    const batchSender = createSocialBatchSender({
      queue: captureQueue,
      send: (message) => fake.social.handleRuntimeMessage(message, tabSender),
      mode: 'task',
      taskId: 'task-1',
      platform: 'reddit',
      now: () => clock,
      sleep: async () => undefined,
      retryBaseDelayMs: 5,
      maxPosts: 100,
      maxComments: 500,
      maxCommentsPerPost: 100,
    });
    senderRef = batchSender;

    await captureQueue.enqueue(record(0));
    await captureQueue.enqueue(record(1));
    await batchSender.flush();

    expect(fake.calls.content).toHaveLength(1);
    const first = contentBatch(fake.calls.content[0]?.message);
    expect(first.done).toBe(false);
    expect(first.records.map((entry) => entry.externalId)).toEqual(['post-0', 'post-1']);

    await fake.social.handleEnvelope(ackEnvelope(first.batchId));
    expect(await captureQueue.pendingCount()).toBe(0);
    expect(batchSender.inFlightBatchId()).toBeUndefined();

    await captureQueue.enqueue(record(2));
    await batchSender.flush();

    expect(fake.calls.content).toHaveLength(2);
    const second = contentBatch(fake.calls.content[1]?.message);
    expect(second.done).toBe(false);
    expect(second.records.map((entry) => entry.externalId)).toEqual(['post-2']);

    // A retryable rejection must not delete the task binding: the content
    // sender retries the same batchId and its accepted ack must still arrive.
    await fake.social.handleEnvelope(ackEnvelope(second.batchId, 'rejected', true));
    expect(batchSender.inFlightBatchId()).toBeUndefined();
    expect(fake.tabMessages).toHaveLength(2);

    clock += 10;
    await batchSender.flush();
    expect(fake.calls.content).toHaveLength(3);
    expect(contentBatch(fake.calls.content[2]?.message).batchId).toBe(second.batchId);

    await fake.social.handleEnvelope(ackEnvelope(second.batchId));
    expect(await captureQueue.pendingCount()).toBe(0);
    expect(batchSender.inFlightBatchId()).toBeUndefined();
    expect(fake.tabMessages).toHaveLength(3);

    // Task mode never sends a content done marker; the dispatcher owns it.
    const done = await batchSender.finish();
    expect(done).toBeUndefined();
    expect(fake.calls.content).toHaveLength(3);

    const delivered = [
      ...contentBatch(fake.calls.content[0]?.message).records,
      ...contentBatch(fake.calls.content[1]?.message).records,
    ].map((entry) => entry.externalId);
    expect(delivered).toEqual(['post-0', 'post-1', 'post-2']);
  });
});
