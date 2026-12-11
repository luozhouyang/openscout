import type { SessionCollectPayload } from '@product-scout/contracts';
import { beforeEach, describe, expect, it } from 'vitest';

import { ResultStore } from '../storage/result-store';
import { TaskStore } from '../storage/task-store';
import { CaptureSessionService, MAX_SESSION_SYNC_ATTEMPTS } from './capture-session-service';

const NOW = '2026-12-11T00:00:00.000Z';
const SESSION_ID = 'session:00000000-0000-4000-8000-000000000000';
const DATABASE = 'capture-session-service-test';

function record(externalId: string) {
  const url = `https://www.etsy.com/listing/${externalId}`;
  return {
    platform: 'etsy',
    externalId,
    title: `Mug ${externalId}`,
    url,
    attributes: {},
    source: {
      sourceUrl: url,
      collectedAt: NOW,
      extractionMethod: 'dom-snapshot',
    },
  };
}

let store: TaskStore;
let results: ResultStore;
let sent: SessionCollectPayload[];

beforeEach(async () => {
  store = await TaskStore.open(DATABASE);
  results = await ResultStore.open(DATABASE);
  sent = [];
});

function service(now: () => string = () => NOW) {
  return new CaptureSessionService({
    store,
    results,
    send: (payload) => sent.push(payload),
    now,
  });
}

async function started() {
  const sessions = service();
  const task = await sessions.start({
    sessionId: SESSION_ID,
    platform: 'etsy',
    query: 'mug',
    url: 'https://www.etsy.com/search?q=mug',
    authState: 'anonymous',
    sourceTabId: 7,
  });
  return { sessions, task };
}

describe('CaptureSessionService', () => {
  it('never enters the dispatcher queue', async () => {
    const { task } = await started();
    expect(task.status).toBe('running');
    expect(await store.nextAccepted()).toBeUndefined();
  });

  it('starts, appends, and stops a session with a final done marker', async () => {
    const { sessions, task } = await started();
    expect(task).toMatchObject({
      taskId: SESSION_ID,
      kind: 'session',
      status: 'running',
      platform: 'etsy',
      query: 'mug',
      sourceTabId: 7,
      authState: 'anonymous',
    });

    await sessions.append({
      sessionId: SESSION_ID,
      platform: 'etsy',
      pageUrl: 'https://www.etsy.com/search?q=mug',
      batchIndex: 0,
      records: [record('123'), record('456')],
      extractedAt: NOW,
      authState: 'anonymous',
      warnings: [],
      completeness: 1,
      done: false,
    });

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      sessionId: SESSION_ID,
      platform: 'etsy',
      query: 'mug',
      batchIndex: 0,
      authState: 'anonymous',
      done: false,
    });
    expect(await results.listByTask(SESSION_ID)).toHaveLength(1);
    expect((await store.get(SESSION_ID))?.recordsCollected).toBe(2);

    const stopped = await sessions.stop(SESSION_ID);
    expect(stopped?.status).toBe('completed');
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({
      sessionId: SESSION_ID,
      batchIndex: 1,
      records: [],
      done: true,
    });
    expect(await sessions.pending(SESSION_ID)).toHaveLength(2);
  });

  it('ignores an empty non-done batch and closes an empty session at batch 0', async () => {
    const { sessions } = await started();

    await sessions.append({
      sessionId: SESSION_ID,
      platform: 'etsy',
      pageUrl: 'https://www.etsy.com/search?q=mug',
      batchIndex: 0,
      records: [],
      extractedAt: NOW,
      warnings: [],
      completeness: 1,
      done: false,
    });
    expect(sent).toHaveLength(0);
    expect(await results.listByTask(SESSION_ID)).toHaveLength(0);

    await sessions.stop(SESSION_ID);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ batchIndex: 0, records: [], done: true });
  });

  it('splits oversized appends into consecutive batches of at most 100', async () => {
    const { sessions } = await started();
    const records = Array.from({ length: 150 }, (_, index) => record(String(index + 1)));

    await sessions.append({
      sessionId: SESSION_ID,
      platform: 'etsy',
      pageUrl: 'https://www.etsy.com/search?q=mug',
      batchIndex: 0,
      records,
      extractedAt: NOW,
      warnings: [],
      completeness: 1,
    });

    expect(sent).toHaveLength(2);
    expect(sent[0]?.records).toHaveLength(100);
    expect(sent[1]?.records).toHaveLength(50);
    expect(sent.map((payload) => payload.batchIndex)).toEqual([0, 1]);
    expect((await store.get(SESSION_ID))?.recordsCollected).toBe(150);
  });

  it('stores the first observed authState and stops on a login-state change', async () => {
    const sessions = service();
    await sessions.start({
      sessionId: SESSION_ID,
      platform: 'etsy',
      url: 'https://www.etsy.com/search?q=mug',
    });

    await sessions.append({
      sessionId: SESSION_ID,
      platform: 'etsy',
      pageUrl: 'https://www.etsy.com/search?q=mug',
      batchIndex: 0,
      records: [record('123')],
      extractedAt: NOW,
      authState: 'anonymous',
      warnings: [],
      completeness: 1,
    });
    expect((await store.get(SESSION_ID))?.authState).toBe('anonymous');

    await sessions.append({
      sessionId: SESSION_ID,
      platform: 'etsy',
      pageUrl: 'https://www.etsy.com/search?q=mug',
      batchIndex: 1,
      records: [record('456')],
      extractedAt: NOW,
      authState: 'authenticated',
      warnings: [],
      completeness: 1,
    });

    const task = await store.get(SESSION_ID);
    expect(task).toMatchObject({ status: 'completed', errorCode: 'AUTH_STATE_CHANGED' });
    // Only the done marker is emitted; the changed-scope records are dropped.
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({ records: [], done: true, batchIndex: 1 });
    expect(task?.recordsCollected).toBe(1);
  });

  it('replaying the same batch index is idempotent in storage', async () => {
    const { sessions } = await started();
    const batch = {
      sessionId: SESSION_ID,
      platform: 'etsy' as const,
      pageUrl: 'https://www.etsy.com/search?q=mug',
      batchIndex: 0,
      records: [record('123')],
      extractedAt: NOW,
      warnings: [],
      completeness: 1,
    };

    await sessions.append(batch);
    await sessions.append(batch);

    expect(await results.listByTask(SESSION_ID)).toHaveLength(1);
    expect((await store.get(SESSION_ID))?.recordsCollected).toBe(1);
    expect(sent.map((payload) => payload.batchIndex)).toEqual([0, 0]);
  });

  it('tracks acknowledged batches and prunes them from pending replay', async () => {
    const { sessions } = await started();
    for (const batchIndex of [0, 1]) {
      await sessions.append({
        sessionId: SESSION_ID,
        platform: 'etsy',
        pageUrl: 'https://www.etsy.com/search?q=mug',
        batchIndex,
        records: [record(String(batchIndex + 1))],
        extractedAt: NOW,
        warnings: [],
        completeness: 1,
      });
    }

    await sessions.handleAck({
      sessionId: SESSION_ID,
      batchIndex: 0,
      status: 'accepted',
      retryable: false,
    });
    expect((await store.get(SESSION_ID))?.syncedBatchIndex).toBe(0);
    expect((await sessions.pending(SESSION_ID)).map((payload) => payload.batchIndex)).toEqual([1]);

    await sessions.stop(SESSION_ID);
    expect((await sessions.pending(SESSION_ID)).map((payload) => payload.batchIndex)).toEqual([
      1, 2,
    ]);
    await sessions.handleAck({
      sessionId: SESSION_ID,
      batchIndex: 2,
      status: 'accepted',
      retryable: false,
    });
    expect(await sessions.pending(SESSION_ID)).toEqual([]);

    // Stopping again must not resend a done marker that was acknowledged.
    const before = sent.length;
    await sessions.stop(SESSION_ID);
    expect(sent).toHaveLength(before);
  });

  it('pauses replay after a non-retryable rejection', async () => {
    const { sessions } = await started();
    await sessions.append({
      sessionId: SESSION_ID,
      platform: 'etsy',
      pageUrl: 'https://www.etsy.com/search?q=mug',
      batchIndex: 0,
      records: [record('123')],
      extractedAt: NOW,
      warnings: [],
      completeness: 1,
    });

    await sessions.handleAck({
      sessionId: SESSION_ID,
      batchIndex: 0,
      status: 'rejected',
      retryable: false,
      errorCode: 'INVALID_DATA',
      message: 'bad batch',
    });

    const task = await store.get(SESSION_ID);
    expect(task?.syncPaused).toBe(true);
    expect(task?.ackErrorCode).toBe('INVALID_DATA');
  });

  it('pauses replay after the retry budget is exhausted', async () => {
    const { sessions } = await started();
    await sessions.append({
      sessionId: SESSION_ID,
      platform: 'etsy',
      pageUrl: 'https://www.etsy.com/search?q=mug',
      batchIndex: 0,
      records: [record('123')],
      extractedAt: NOW,
      warnings: [],
      completeness: 1,
    });

    for (let attempt = 0; attempt < MAX_SESSION_SYNC_ATTEMPTS; attempt += 1) {
      await sessions.handleAck({
        sessionId: SESSION_ID,
        batchIndex: 0,
        status: 'rejected',
        retryable: true,
        errorCode: 'RATE_LIMITED',
      });
    }

    expect((await store.get(SESSION_ID))?.syncPaused).toBe(true);
  });

  it('rejects a platform mismatch and an invalid URL', async () => {
    const { sessions } = await started();

    await expect(
      sessions.append({
        sessionId: SESSION_ID,
        platform: 'temu',
        pageUrl: 'https://www.etsy.com/search?q=mug',
        batchIndex: 0,
        records: [record('123')],
        extractedAt: NOW,
        warnings: [],
        completeness: 1,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_DATA' });

    await expect(
      sessions.start({
        sessionId: 'session:00000000-0000-4000-8000-000000000001',
        platform: 'etsy',
        url: 'https://example.com/search',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_DATA' });
  });
});
