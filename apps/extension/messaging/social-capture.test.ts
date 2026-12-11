import {
  SOCIAL_CAPTURE_BATCH_MAX_RECORDS,
  SocialCaptureBatchSchema,
  type SocialCaptureRecord,
} from '@product-scout/contracts';
import { describe, expect, it } from 'vitest';

import {
  InMemorySocialCaptureStore,
  SocialCaptureQueue,
  SocialCaptureValidationError,
  socialCaptureKey,
} from './social-capture.ts';

const CAPTURED_AT = '2026-12-12T10:00:00.000Z';

function capture(overrides: Record<string, unknown> = {}): SocialCaptureRecord {
  return {
    schemaVersion: 1,
    captureId: 'capture-1',
    platform: 'tiktok',
    externalId: 'video-1',
    kind: 'video',
    url: 'https://www.tiktok.com/@creator/video/1',
    title: 'A short caption',
    provenance: {
      accessMethod: 'user-assisted',
      provider: 'chrome-extension',
      sourceUrl: 'https://www.tiktok.com/@creator/video/1',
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

function createQueue(options: { createBatchId?: (() => string) | undefined } = {}) {
  return new SocialCaptureQueue({
    now: () => CAPTURED_AT,
    ...(options.createBatchId === undefined ? {} : { createBatchId: options.createBatchId }),
  });
}

describe('socialCaptureKey', () => {
  it('combines platform and external id', () => {
    expect(socialCaptureKey(capture())).toBe('tiktok:video-1');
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

    const batch = await queue.drainBatch();
    expect(batch?.records).toHaveLength(1);
    expect(batch?.records[0]?.captureId).toBe('capture-1');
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
    const batch = await queue.drainBatch();
    expect(batch).toBeDefined();
    await queue.ack(batch!.batchId);

    const replay = await queue.enqueue(capture({ captureId: 'capture-later' }));

    expect(replay.accepted).toBe(true);
    await expect(queue.pendingCount()).resolves.toBe(1);
  });
});

describe('SocialCaptureQueue.drainBatch', () => {
  it('returns undefined when nothing is pending', async () => {
    const queue = createQueue();

    await expect(queue.drainBatch()).resolves.toBeUndefined();
  });

  it('returns a contract-valid batch with a stable id and capturedAt', async () => {
    const queue = createQueue();
    await queue.enqueue(capture());

    const batch = await queue.drainBatch();

    expect(batch).toBeDefined();
    expect(SocialCaptureBatchSchema.safeParse(batch).success).toBe(true);
    expect(batch).toMatchObject({
      records: [{ captureId: 'capture-1' }],
      done: true,
      warnings: [],
      capturedAt: CAPTURED_AT,
    });
    expect(batch?.batchId.length).toBeGreaterThan(0);
  });

  it('respects max, reports done and leaves records pending until ack', async () => {
    const queue = createQueue();
    await queue.enqueue(captureWithExternalId('a'));
    await queue.enqueue(captureWithExternalId('b'));
    await queue.enqueue(captureWithExternalId('c'));

    const first = await queue.drainBatch(2);

    expect(first?.records.map((record) => record.externalId)).toEqual(['a', 'b']);
    expect(first?.done).toBe(false);
    await expect(queue.pendingCount()).resolves.toBe(3);

    await queue.ack(first!.batchId);
    const second = await queue.drainBatch(2);

    expect(second?.records.map((record) => record.externalId)).toEqual(['c']);
    expect(second?.done).toBe(true);
  });

  it('reuses the batch id when the same pending prefix is drained again', async () => {
    let generated = 0;
    const queue = createQueue({
      createBatchId: () => {
        generated += 1;
        return `batch-${generated}`;
      },
    });
    await queue.enqueue(captureWithExternalId('a'));
    await queue.enqueue(captureWithExternalId('b'));

    const first = await queue.drainBatch(2);
    const retry = await queue.drainBatch(2);

    expect(first?.batchId).toBe('batch-1');
    expect(retry?.batchId).toBe(first?.batchId);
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

    const first = await queue.drainBatch();
    await queue.ack(first!.batchId);
    await queue.enqueue(captureWithExternalId('b'));
    const second = await queue.drainBatch();

    expect(second?.batchId).toBe('batch-2');
    expect(second?.records.map((record) => record.externalId)).toEqual(['b']);
  });

  it('caps the batch at the contract maximum of 100 records', async () => {
    const queue = createQueue();
    for (let index = 0; index < SOCIAL_CAPTURE_BATCH_MAX_RECORDS + 1; index += 1) {
      await queue.enqueue(captureWithExternalId(`item-${index}`));
    }

    const batch = await queue.drainBatch(500);

    expect(batch?.records).toHaveLength(SOCIAL_CAPTURE_BATCH_MAX_RECORDS);
    expect(batch?.done).toBe(false);
    expect(SocialCaptureBatchSchema.safeParse(batch).success).toBe(true);

    await queue.ack(batch!.batchId);
    const rest = await queue.drainBatch(500);
    expect(rest?.records).toHaveLength(1);
    expect(rest?.done).toBe(true);
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects an invalid max of %s',
    async (max) => {
      const queue = createQueue();
      await queue.enqueue(capture());

      await expect(queue.drainBatch(max)).rejects.toBeInstanceOf(RangeError);
    },
  );

  it('drains records in enqueue order and does not reorder on duplicate', async () => {
    const queue = createQueue();
    await queue.enqueue(captureWithExternalId('a'));
    await queue.enqueue(captureWithExternalId('b'));
    await queue.enqueue(captureWithExternalId('a'));

    const batch = await queue.drainBatch();

    expect(batch?.records.map((record) => record.externalId)).toEqual(['a', 'b']);
  });
});

describe('SocialCaptureQueue.ack', () => {
  it('removes only the acknowledged batch records', async () => {
    const queue = createQueue();
    await queue.enqueue(captureWithExternalId('a'));
    await queue.enqueue(captureWithExternalId('b'));
    const batch = await queue.drainBatch(2);
    await queue.enqueue(captureWithExternalId('c'));

    await expect(queue.ack(batch!.batchId)).resolves.toBe(2);
    await expect(queue.pendingCount()).resolves.toBe(1);

    const remaining = await queue.drainBatch();
    expect(remaining?.records.map((record) => record.externalId)).toEqual(['c']);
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
    const batch = await queue.drainBatch();

    await expect(queue.ack(batch!.batchId)).resolves.toBe(1);
    await expect(queue.ack(batch!.batchId)).resolves.toBe(0);
    await expect(queue.pendingCount()).resolves.toBe(0);
  });
});

describe('SocialCaptureQueue storage isolation', () => {
  it('accepts an injected store that survives queue replacement', async () => {
    const store = new InMemorySocialCaptureStore();
    const first = new SocialCaptureQueue({ store, now: () => CAPTURED_AT });
    await first.enqueue(capture());

    const second = new SocialCaptureQueue({ store, now: () => CAPTURED_AT });

    await expect(second.pendingCount()).resolves.toBe(1);
    const batch = await second.drainBatch();
    expect(batch?.records[0]?.captureId).toBe('capture-1');
  });
});
