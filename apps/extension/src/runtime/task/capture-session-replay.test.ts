import type { SessionCollectPayload } from '@product-scout/contracts';
import { beforeEach, describe, expect, it } from 'vitest';
import { taskDefaults } from './model.ts';

import { ResultStore } from '../../host/storage/result-store.ts';
import type { TaskRecord } from '../../host/storage/db.ts';
import { TaskStore } from '../../host/storage/task-store.ts';
import {
  CaptureSessionReplay,
  MAX_SESSION_BATCH_ATTEMPTS,
  SESSION_REPLAY_PASS_LIMIT,
} from './capture-session-replay.ts';
import { CaptureSessionService } from './capture-session-service.ts';

const NOW = '2026-12-11T00:00:00.000Z';
const DATABASE = 'capture-session-replay-test';

function sessionId(index: number): string {
  return `session:00000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`;
}

function record(externalId: string) {
  const url = `https://www.etsy.com/listing/${externalId}`;
  return {
    platform: 'etsy',
    externalId,
    title: `Mug ${externalId}`,
    url,
    attributes: {},
    source: { sourceUrl: url, collectedAt: NOW, extractionMethod: 'dom-snapshot' },
  };
}

let store: TaskStore;
let results: ResultStore;
let sent: SessionCollectPayload[];
let sessions: CaptureSessionService;
let replay: CaptureSessionReplay;

beforeEach(async () => {
  store = await TaskStore.open(DATABASE);
  results = await ResultStore.open(DATABASE);
  sent = [];
  sessions = new CaptureSessionService({
    store,
    results,
    send: () => undefined,
    now: () => NOW,
  });
  replay = new CaptureSessionReplay({
    store,
    results,
    send: (payload) => sent.push(payload),
    now: () => NOW,
  });
});

async function start(index = 0) {
  await sessions.start({
    sessionId: sessionId(index),
    platform: 'etsy',
    query: 'mug',
    url: 'https://www.etsy.com/search?q=mug',
  });
}

async function append(index: number, batchIndex: number, externalId = String(batchIndex + 1)) {
  await sessions.append({
    sessionId: sessionId(index),
    platform: 'etsy',
    pageUrl: 'https://www.etsy.com/search?q=mug',
    batchIndex,
    records: [record(externalId)],
    extractedAt: NOW,
    warnings: [],
    completeness: 1,
  });
}

describe('CaptureSessionReplay', () => {
  it('returns pending batches in ascending batch order', async () => {
    await start();
    await append(0, 1);
    await append(0, 0);

    const pending = await replay.pending(sessionId(0));
    expect(pending.map((payload) => payload.batchIndex)).toEqual([0, 1]);
    expect(pending.map((payload) => payload.records.length)).toEqual([1, 1]);
  });

  it('bounds each pass by envelopes and eventually syncs 25 batches', async () => {
    await start();
    for (let batchIndex = 0; batchIndex < 25; batchIndex += 1) {
      await append(0, batchIndex);
    }
    await sessions.stop(sessionId(0));

    let passes = 0;
    while ((await replay.pending(sessionId(0))).length > 0) {
      passes += 1;
      expect(passes).toBeLessThan(10);
      sent = [];
      const pass = await replay.replay({ maxEnvelopes: 10 });
      expect(pass.sent).toBeLessThanOrEqual(10);
      expect(sent.length).toBe(pass.sent);

      for (const payload of sent) {
        await replay.handleAck({
          sessionId: payload.sessionId,
          batchIndex: payload.batchIndex,
          status: 'accepted',
          retryable: false,
        });
      }
    }

    const task = await store.get(sessionId(0));
    expect(task?.syncedBatchIndex).toBe(24);
    expect(task?.doneAcked).toBe(true);
  });

  it('eventually syncs after a 20-token burst and rate-limited remainder', async () => {
    await start();
    for (let batchIndex = 0; batchIndex < 25; batchIndex += 1) {
      await append(0, batchIndex);
    }
    await sessions.stop(sessionId(0));

    sent = [];
    await replay.replay({ maxEnvelopes: 25 });
    expect(sent.map((payload) => payload.batchIndex)).toEqual(
      Array.from({ length: 25 }, (_, index) => index),
    );

    for (const payload of sent) {
      await replay.handleAck({
        sessionId: payload.sessionId,
        batchIndex: payload.batchIndex,
        status: payload.batchIndex < 20 ? 'accepted' : 'rejected',
        retryable: payload.batchIndex >= 20,
        ...(payload.batchIndex < 20
          ? {}
          : { errorCode: 'RATE_LIMITED', message: 'retry after 2000 ms' }),
      });
    }

    const afterBurst = await store.get(sessionId(0));
    expect(afterBurst?.syncPaused).toBeUndefined();
    expect((await replay.pending(sessionId(0))).map((payload) => payload.batchIndex)).toEqual([
      20, 21, 22, 23, 24, 25,
    ]);

    sent = [];
    await replay.replay({ maxEnvelopes: 25 });
    expect(sent.map((payload) => payload.batchIndex)).toEqual([20, 21, 22, 23, 24, 25]);
    for (const payload of sent) {
      await replay.handleAck({
        sessionId: payload.sessionId,
        batchIndex: payload.batchIndex,
        status: 'accepted',
        retryable: false,
      });
    }

    expect(await replay.pending(sessionId(0))).toEqual([]);
    const task = await store.get(sessionId(0));
    expect(task?.syncPaused).toBeUndefined();
    expect(task?.doneAcked).toBe(true);
  });

  it('never pauses permanently on RATE_LIMITED acknowledgements', async () => {
    await start();
    await append(0, 0);

    for (let attempt = 0; attempt < 20; attempt += 1) {
      await replay.handleAck({
        sessionId: sessionId(0),
        batchIndex: 0,
        status: 'rejected',
        retryable: true,
        errorCode: 'RATE_LIMITED',
      });
    }

    const task = await store.get(sessionId(0));
    expect(task?.syncPaused).toBeUndefined();
    expect(task?.batchAttempts ?? {}).toEqual({});
    expect((await replay.pending(sessionId(0))).map((payload) => payload.batchIndex)).toEqual([0]);

    await replay.handleAck({
      sessionId: sessionId(0),
      batchIndex: 0,
      status: 'accepted',
      retryable: false,
    });
    expect((await store.get(sessionId(0)))?.syncedBatchIndex).toBe(0);
  });

  it('pauses only after repeated failures of the same batch', async () => {
    await start();
    await append(0, 0);
    await append(0, 1);

    for (let attempt = 0; attempt < MAX_SESSION_BATCH_ATTEMPTS - 1; attempt += 1) {
      await replay.handleAck({
        sessionId: sessionId(0),
        batchIndex: 0,
        status: 'rejected',
        retryable: true,
        errorCode: 'INTERNAL_ERROR',
      });
    }
    expect((await store.get(sessionId(0)))?.syncPaused).toBeUndefined();

    await replay.handleAck({
      sessionId: sessionId(0),
      batchIndex: 0,
      status: 'rejected',
      retryable: true,
      errorCode: 'INTERNAL_ERROR',
    });
    const paused = await store.get(sessionId(0));
    expect(paused?.syncPaused).toBe(true);
    expect(paused?.syncPausedBatchIndex).toBe(0);

    // Another batch's failures do not consume this batch's budget.
    expect(paused?.batchAttempts?.['1']).toBeUndefined();
  });

  it('does not let done or high acknowledgements cover holes, and prunes safely', async () => {
    await start();
    for (const batchIndex of [0, 1, 2, 3]) {
      await append(0, batchIndex);
    }
    await sessions.stop(sessionId(0));

    // Done accepted while every data batch is still unacked.
    await replay.handleAck({
      sessionId: sessionId(0),
      batchIndex: 4,
      status: 'accepted',
      retryable: false,
    });
    expect((await store.get(sessionId(0)))?.doneAcked).toBe(true);
    await store.update(sessionId(0), { updatedAt: '2026-11-01T00:00:00.000Z' });
    expect(await replay.prune()).toBe(0);
    expect((await replay.pending(sessionId(0))).map((payload) => payload.batchIndex)).toEqual([
      0, 1, 2, 3,
    ]);

    // Ack 3 then 0: batches 1 and 2 must remain pending.
    await replay.handleAck({
      sessionId: sessionId(0),
      batchIndex: 3,
      status: 'accepted',
      retryable: false,
    });
    await replay.handleAck({
      sessionId: sessionId(0),
      batchIndex: 0,
      status: 'accepted',
      retryable: false,
    });
    expect((await replay.pending(sessionId(0))).map((payload) => payload.batchIndex)).toEqual([
      1, 2,
    ]);
    await store.update(sessionId(0), { updatedAt: '2026-11-01T00:00:00.000Z' });
    expect(await replay.prune()).toBe(0);

    await replay.handleAck({
      sessionId: sessionId(0),
      batchIndex: 1,
      status: 'accepted',
      retryable: false,
    });
    await replay.handleAck({
      sessionId: sessionId(0),
      batchIndex: 2,
      status: 'accepted',
      retryable: false,
    });
    expect(await replay.pending(sessionId(0))).toEqual([]);
    await store.update(sessionId(0), { updatedAt: '2026-11-01T00:00:00.000Z' });

    expect(await replay.prune()).toBe(1);
    expect(await store.get(sessionId(0))).toBeUndefined();
    expect(await results.listByTask(sessionId(0))).toEqual([]);
  });

  it('does not starve a pending session behind 20 fully acked sessions', async () => {
    for (let index = 0; index < 20; index += 1) {
      const task: TaskRecord = {
        ...taskDefaults(),
        taskId: sessionId(index),
        kind: 'session',
        status: 'completed',
        platform: 'etsy',
        url: 'https://www.etsy.com/search?q=mug',
        recordsCollected: 0,
        resultCount: 0,
        syncedBatchIndex: 0,
        doneBatchIndex: 0,
        doneAcked: true,
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: NOW,
      };
      await store.put(task);
    }
    await start(20);
    await append(20, 0);

    const pass = await replay.replay({ maxEnvelopes: SESSION_REPLAY_PASS_LIMIT });
    expect(pass.sent).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.sessionId).toBe(sessionId(20));
  });

  it('skips a paused session until its retry action clears the pause', async () => {
    await start();
    await append(0, 0);
    await replay.handleAck({
      sessionId: sessionId(0),
      batchIndex: 0,
      status: 'rejected',
      retryable: false,
      errorCode: 'INVALID_DATA',
    });

    expect(await replay.replay()).toMatchObject({ sent: 0 });
    await replay.retrySync(sessionId(0));
    expect(await replay.replay()).toMatchObject({ sent: 1 });
  });

  it('keeps an active session without pending batches during prune', async () => {
    await start();
    await store.update(sessionId(0), { updatedAt: '2026-11-01T00:00:00.000Z' });

    expect(await replay.prune()).toBe(0);
    expect(await store.get(sessionId(0))).toBeDefined();
  });
});
