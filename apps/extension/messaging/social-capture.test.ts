import {
  SOCIAL_CAPTURE_BATCH_MAX_COMMENTS,
  SOCIAL_CAPTURE_BATCH_MAX_RECORDS,
  SocialCaptureBatchPayloadSchema,
  type SocialCaptureComment,
  type SocialCaptureRecord,
} from '@product-scout/contracts';
import { describe, expect, it } from 'vitest';

import {
  InMemorySocialCaptureStore,
  SocialCaptureQueue,
  SocialCaptureValidationError,
  socialCaptureKey,
  socialCommentKey,
} from './social-capture.ts';

const CAPTURED_AT = '2026-12-12T10:00:00.000Z';
const SOURCE_URL = 'https://www.tiktok.com/@creator/video/1';

function capture(overrides: Record<string, unknown> = {}): SocialCaptureRecord {
  return {
    schemaVersion: 1,
    captureId: 'capture-1',
    platform: 'tiktok',
    externalId: 'video-1',
    kind: 'video',
    url: SOURCE_URL,
    title: 'A short caption',
    provenance: {
      accessMethod: 'user-assisted',
      provider: 'chrome-extension',
      sourceUrl: SOURCE_URL,
      capturedAt: CAPTURED_AT,
    },
    ...overrides,
  } as SocialCaptureRecord;
}

function captureWithExternalId(externalId: string, overrides: Record<string, unknown> = {}) {
  return capture({
    captureId: `capture-${externalId}`,
    externalId,
    url: `https://www.tiktok.com/@creator/video/${externalId}`,
    provenance: {
      accessMethod: 'user-assisted',
      provider: 'chrome-extension',
      sourceUrl: `https://www.tiktok.com/@creator/video/${externalId}`,
      capturedAt: CAPTURED_AT,
    },
    ...overrides,
  });
}

function comment(overrides: Record<string, unknown> = {}): SocialCaptureComment {
  return {
    schemaVersion: 1,
    captureId: 'capture-comment-1',
    platform: 'tiktok',
    postExternalId: 'video-1',
    externalId: 'c-1',
    text: 'The lid leaks after a week.',
    provenance: {
      accessMethod: 'user-assisted',
      provider: 'chrome-extension',
      sourceUrl: SOURCE_URL,
      capturedAt: CAPTURED_AT,
    },
    ...overrides,
  } as SocialCaptureComment;
}

function commentWithExternalId(externalId: string, overrides: Record<string, unknown> = {}) {
  return comment({ captureId: `capture-${externalId}`, externalId, ...overrides });
}

function createQueue(options: { createBatchId?: (() => string) | undefined } = {}) {
  return new SocialCaptureQueue({
    now: () => CAPTURED_AT,
    ...(options.createBatchId === undefined ? {} : { createBatchId: options.createBatchId }),
  });
}

const TASK = { mode: 'task', taskId: 'task-1' } as const;

describe('queue keys', () => {
  it('combines platform and external id for records and comments', () => {
    expect(socialCaptureKey(capture())).toBe('tiktok:video-1');
    expect(socialCommentKey(comment())).toBe('tiktok:c-1');
  });
});

describe('SocialCaptureQueue.enqueue', () => {
  it('accepts a valid record and reports pending count', async () => {
    const queue = createQueue();

    const result = await queue.enqueue(capture());

    expect(result).toMatchObject({
      accepted: true,
      duplicate: false,
      captureId: 'capture-1',
      platform: 'tiktok',
      externalId: 'video-1',
    });
    await expect(queue.pendingCount()).resolves.toBe(1);
  });

  it('dedupes by platform + externalId while pending', async () => {
    const queue = createQueue();

    const first = await queue.enqueue(capture());
    const duplicate = await queue.enqueue(
      capture({ captureId: 'capture-2', title: 'Updated caption' }),
    );

    expect(first.accepted).toBe(true);
    expect(duplicate).toMatchObject({ accepted: false, duplicate: true });
    await expect(queue.pendingCount()).resolves.toBe(1);

    const payload = await queue.drainPayload(TASK);
    expect(payload?.records).toHaveLength(1);
    expect(payload?.records[0]?.captureId).toBe('capture-1');
  });

  it('keeps the same external id on another platform', async () => {
    const queue = createQueue();

    await queue.enqueue(capture());
    const otherPlatform = await queue.enqueue(capture({ platform: 'youtube', captureId: 'yt-1' }));

    expect(otherPlatform.accepted).toBe(true);
    await expect(queue.pendingCount()).resolves.toBe(2);
  });

  it.each([
    ['unknown platform', capture({ platform: 'myspace' })],
    ['missing capture id', capture({ captureId: '' })],
    ['missing external id', capture({ externalId: '' })],
    ['invalid url', capture({ url: 'not-a-url' })],
    ['wrong schema version', capture({ schemaVersion: 2 })],
    ['missing provenance', capture({ provenance: undefined })],
  ])('rejects %s without changing the queue', async (_label, invalid) => {
    const queue = createQueue();
    await queue.enqueue(capture());

    await expect(queue.enqueue(invalid)).rejects.toBeInstanceOf(SocialCaptureValidationError);
    await expect(queue.pendingCount()).resolves.toBe(1);
  });

  it('surfaces validation issues with their field path', async () => {
    const queue = createQueue();

    await expect(queue.enqueue(capture({ url: 'nope' }))).rejects.toMatchObject({
      issues: [expect.stringContaining('url')],
    });
  });

  it('allows a record to be enqueued again after its batch is acknowledged', async () => {
    const queue = createQueue();
    await queue.enqueue(capture());
    const payload = await queue.drainPayload(TASK);
    expect(payload).toBeDefined();
    await queue.ack(payload!.batchId);

    const replay = await queue.enqueue(capture({ captureId: 'capture-later' }));

    expect(replay.accepted).toBe(true);
    await expect(queue.pendingCount()).resolves.toBe(1);
  });
});

describe('SocialCaptureQueue.enqueueComment', () => {
  it('accepts a valid comment', async () => {
    const queue = createQueue();

    const result = await queue.enqueueComment(comment());

    expect(result).toEqual({ accepted: true, duplicate: false });
    await expect(queue.pendingCount()).resolves.toBe(1);
    await expect(queue.pendingCommentCount()).resolves.toBe(1);
  });

  it('dedupes by platform + externalId while pending', async () => {
    const queue = createQueue();

    const first = await queue.enqueueComment(comment());
    const duplicate = await queue.enqueueComment(
      comment({ captureId: 'capture-comment-2', text: 'Edited text' }),
    );

    expect(first.accepted).toBe(true);
    expect(duplicate).toEqual({ accepted: false, duplicate: true });
    await expect(queue.pendingCommentCount()).resolves.toBe(1);

    const payload = await queue.drainPayload(TASK);
    expect(payload?.comments).toHaveLength(1);
    expect(payload?.comments?.[0]?.text).toBe('The lid leaks after a week.');
  });

  it('keeps the same external id on another platform', async () => {
    const queue = createQueue();

    await queue.enqueueComment(comment());
    const otherPlatform = await queue.enqueueComment(comment({ platform: 'reddit' }));

    expect(otherPlatform.accepted).toBe(true);
    await expect(queue.pendingCommentCount()).resolves.toBe(2);
  });

  it('keeps record and comment namespaces separate', async () => {
    const queue = createQueue();

    await queue.enqueue(capture());
    const sameKeyComment = await queue.enqueueComment(comment({ externalId: 'video-1' }));

    expect(sameKeyComment.accepted).toBe(true);
    await expect(queue.pendingCount()).resolves.toBe(2);
  });

  it.each([
    ['unknown platform', comment({ platform: 'myspace' })],
    ['missing post reference', comment({ postExternalId: '' })],
    ['missing external id', comment({ externalId: '' })],
    ['empty text', comment({ text: '' })],
    ['wrong schema version', comment({ schemaVersion: 2 })],
    ['missing provenance', comment({ provenance: undefined })],
  ])('rejects %s without changing the queue', async (_label, invalid) => {
    const queue = createQueue();
    await queue.enqueueComment(comment());

    await expect(queue.enqueueComment(invalid)).rejects.toBeInstanceOf(
      SocialCaptureValidationError,
    );
    await expect(queue.pendingCommentCount()).resolves.toBe(1);
  });

  it('allows a comment to be enqueued again after its batch is acknowledged', async () => {
    const queue = createQueue();
    await queue.enqueueComment(comment());
    const payload = await queue.drainPayload(TASK);
    await queue.ack(payload!.batchId);

    const replay = await queue.enqueueComment(comment({ captureId: 'capture-later' }));

    expect(replay.accepted).toBe(true);
    await expect(queue.pendingCount()).resolves.toBe(1);
  });
});

describe('SocialCaptureQueue.drainPayload', () => {
  it('returns undefined when nothing is pending', async () => {
    const queue = createQueue();

    await expect(queue.drainPayload(TASK)).resolves.toBeUndefined();
  });

  it('builds a batch payload acknowledged by a batchId', async () => {
    const queue = new SocialCaptureQueue({
      store: new InMemorySocialCaptureStore(),
      now: () => CAPTURED_AT,
    });
    await queue.enqueue(capture());
    await queue.enqueueComment(comment());
    const payload = await queue.drainPayload({ mode: 'task', taskId: 'run-1' });
    expect(payload?.taskId).toBe('run-1');
    expect(payload?.records).toHaveLength(1);
    expect(payload?.comments?.[0]?.externalId).toBe('c-1');
    expect(SocialCaptureBatchPayloadSchema.safeParse(payload).success).toBe(true);
  });

  it('produces a fully valid payload with mode, index and comments', async () => {
    const queue = createQueue();
    await queue.enqueue(capture());
    await queue.enqueueComment(comment());

    const payload = await queue.drainPayload(TASK);

    expect(payload).toMatchObject({
      mode: 'task',
      taskId: 'task-1',
      platform: 'tiktok',
      batchIndex: 0,
      done: true,
      warnings: [],
      capturedAt: CAPTURED_AT,
      records: [{ captureId: 'capture-1' }],
      comments: [{ captureId: 'capture-comment-1' }],
    });
    expect(payload).not.toHaveProperty('sessionId');
    expect(SocialCaptureBatchPayloadSchema.safeParse(payload).success).toBe(true);
  });

  it('builds a session payload correlated by session id', async () => {
    const queue = createQueue();
    await queue.enqueueComment(comment());

    const payload = await queue.drainPayload({ mode: 'session', sessionId: 'session-1' });

    expect(payload).toMatchObject({
      mode: 'session',
      sessionId: 'session-1',
      records: [],
      done: true,
    });
    expect(payload).not.toHaveProperty('taskId');
    expect(SocialCaptureBatchPayloadSchema.safeParse(payload).success).toBe(true);
  });

  it('allows a comments-only batch with no records', async () => {
    const queue = createQueue();
    await queue.enqueueComment(comment());

    const payload = await queue.drainPayload(TASK);

    expect(payload?.records).toEqual([]);
    expect(payload?.comments).toHaveLength(1);
    expect(payload?.done).toBe(true);
    expect(SocialCaptureBatchPayloadSchema.safeParse(payload).success).toBe(true);
  });

  it.each([
    ['task mode without a task id', { mode: 'task' }],
    ['task mode with a blank task id', { mode: 'task', taskId: '' }],
    ['task mode with a session id', { mode: 'task', taskId: 'task-1', sessionId: 'session-1' }],
    ['session mode without a session id', { mode: 'session' }],
    ['session mode with a blank session id', { mode: 'session', sessionId: '' }],
    ['session mode with a task id', { mode: 'session', sessionId: 'session-1', taskId: 'task-1' }],
    ['an unknown mode', { mode: 'other', taskId: 'task-1' }],
  ])('rejects %s before draining', async (_label, input) => {
    const queue = createQueue();
    await queue.enqueue(capture());

    await expect(queue.drainPayload(input as never)).rejects.toBeInstanceOf(RangeError);
    await expect(queue.pendingCount()).resolves.toBe(1);
  });

  it('reports done only when both queues drain', async () => {
    const queue = createQueue();
    for (let index = 0; index <= SOCIAL_CAPTURE_BATCH_MAX_RECORDS; index += 1) {
      await queue.enqueue(captureWithExternalId(`item-${index}`));
    }
    await queue.enqueueComment(comment());

    const first = await queue.drainPayload(TASK);

    expect(first?.records).toHaveLength(SOCIAL_CAPTURE_BATCH_MAX_RECORDS);
    expect(first?.comments).toHaveLength(1);
    expect(first?.done).toBe(false);
    expect(SocialCaptureBatchPayloadSchema.safeParse(first).success).toBe(true);

    await queue.ack(first!.batchId);
    const rest = await queue.drainPayload(TASK);

    expect(rest?.records).toHaveLength(1);
    expect(rest?.comments).toEqual([]);
    expect(rest?.done).toBe(true);
  });

  it('keeps done false while comments beyond the batch cap remain', async () => {
    const queue = createQueue();
    for (let index = 0; index <= SOCIAL_CAPTURE_BATCH_MAX_COMMENTS; index += 1) {
      await queue.enqueueComment(commentWithExternalId(`comment-${index}`));
    }

    const first = await queue.drainPayload(TASK);

    expect(first?.comments).toHaveLength(SOCIAL_CAPTURE_BATCH_MAX_COMMENTS);
    expect(first?.done).toBe(false);
    expect(SocialCaptureBatchPayloadSchema.safeParse(first).success).toBe(true);

    await queue.ack(first!.batchId);
    const rest = await queue.drainPayload(TASK);

    expect(rest?.comments).toHaveLength(1);
    expect(rest?.done).toBe(true);
  });

  it('drains only the oldest platform and leaves the others pending', async () => {
    const queue = createQueue();
    await queue.enqueue(capture());
    await queue.enqueue(captureWithExternalId('yt-1', { platform: 'youtube' }));
    await queue.enqueueComment(comment());

    const first = await queue.drainPayload(TASK);

    expect(first).toMatchObject({ platform: 'tiktok', done: false });
    expect(first?.records.map((record) => record.externalId)).toEqual(['video-1']);
    expect(first?.comments?.map((item) => item.externalId)).toEqual(['c-1']);

    await queue.ack(first!.batchId);
    const second = await queue.drainPayload(TASK);

    expect(second).toMatchObject({ platform: 'youtube', done: true });
    expect(second?.records.map((record) => record.externalId)).toEqual(['yt-1']);
    expect(second?.comments).toEqual([]);
  });

  it('keeps the batch id, index and capturedAt stable across retries', async () => {
    let generated = 0;
    const queue = createQueue({
      createBatchId: () => {
        generated += 1;
        return `batch-${generated}`;
      },
    });
    await queue.enqueue(captureWithExternalId('a'));
    await queue.enqueue(captureWithExternalId('b'));
    await queue.enqueueComment(comment());

    const first = await queue.drainPayload(TASK);
    const retry = await queue.drainPayload(TASK);

    expect(first?.batchId).toBe('batch-1');
    expect(retry?.batchId).toBe(first?.batchId);
    expect(retry?.batchIndex).toBe(first?.batchIndex);
    expect(retry?.capturedAt).toBe(first?.capturedAt);
    expect(generated).toBe(1);
  });

  it('creates a new batch after the previous one is acknowledged', async () => {
    let generated = 0;
    const queue = createQueue({
      createBatchId: () => {
        generated += 1;
        return `batch-${generated}`;
      },
    });
    await queue.enqueue(captureWithExternalId('a'));

    const first = await queue.drainPayload(TASK);
    await queue.ack(first!.batchId);
    await queue.enqueue(captureWithExternalId('b'));
    const second = await queue.drainPayload(TASK);

    expect(second?.batchId).toBe('batch-2');
    expect(second?.batchIndex).toBe(1);
    expect(second?.records.map((record) => record.externalId)).toEqual(['b']);
  });

  it('drains records in enqueue order and does not reorder on duplicate', async () => {
    const queue = createQueue();
    await queue.enqueue(captureWithExternalId('a'));
    await queue.enqueue(captureWithExternalId('b'));
    await queue.enqueue(captureWithExternalId('a'));

    const payload = await queue.drainPayload(TASK);

    expect(payload?.records.map((record) => record.externalId)).toEqual(['a', 'b']);
  });
});

describe('SocialCaptureQueue.ack', () => {
  it('removes the acknowledged records and comments', async () => {
    const queue = createQueue();
    await queue.enqueue(captureWithExternalId('a'));
    await queue.enqueue(captureWithExternalId('b'));
    await queue.enqueueComment(commentWithExternalId('c-1'));
    await queue.enqueueComment(commentWithExternalId('c-2'));
    const payload = await queue.drainPayload(TASK);

    await expect(queue.ack(payload!.batchId)).resolves.toBe(4);
    await expect(queue.pendingCount()).resolves.toBe(0);
    await expect(queue.pendingCommentCount()).resolves.toBe(0);
  });

  it('removes only the acknowledged batch items', async () => {
    const queue = createQueue();
    await queue.enqueue(captureWithExternalId('a'));
    await queue.enqueue(captureWithExternalId('b'));
    await queue.enqueueComment(commentWithExternalId('c-1'));
    const payload = await queue.drainPayload(TASK);
    await queue.enqueue(captureWithExternalId('d'));

    await expect(queue.ack(payload!.batchId)).resolves.toBe(3);
    await expect(queue.pendingCount()).resolves.toBe(1);

    const remaining = await queue.drainPayload(TASK);
    expect(remaining?.records.map((record) => record.externalId)).toEqual(['d']);
    expect(remaining?.comments).toEqual([]);
    expect(remaining?.done).toBe(true);
  });

  it('ignores an unknown batch id', async () => {
    const queue = createQueue();
    await queue.enqueue(capture());

    await expect(queue.ack('missing-batch')).resolves.toBe(0);
    await expect(queue.pendingCount()).resolves.toBe(1);
  });

  it('is idempotent for a replayed ack', async () => {
    const queue = createQueue();
    await queue.enqueue(capture());
    await queue.enqueueComment(comment());
    const payload = await queue.drainPayload(TASK);

    await expect(queue.ack(payload!.batchId)).resolves.toBe(2);
    await expect(queue.ack(payload!.batchId)).resolves.toBe(0);
    await expect(queue.pendingCount()).resolves.toBe(0);
  });
});

describe('SocialCaptureQueue storage isolation', () => {
  it('accepts an injected store that survives queue replacement', async () => {
    const store = new InMemorySocialCaptureStore();
    const first = new SocialCaptureQueue({ store, now: () => CAPTURED_AT });
    await first.enqueue(capture());
    await first.enqueueComment(comment());

    const second = new SocialCaptureQueue({ store, now: () => CAPTURED_AT });

    await expect(second.pendingCount()).resolves.toBe(2);
    const payload = await second.drainPayload(TASK);
    expect(payload?.records[0]?.captureId).toBe('capture-1');
    expect(payload?.comments?.[0]?.captureId).toBe('capture-comment-1');
  });
});
