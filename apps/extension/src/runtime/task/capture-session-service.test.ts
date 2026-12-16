import type { SessionCollectPayload } from '@product-scout/contracts';
import { beforeEach, describe, expect, it } from 'vitest';
import { taskDefaults } from './model.ts';

import { ResultStore } from '../../host/storage/result-store.ts';
import { TaskStore } from '../../host/storage/task-store.ts';
import { MAX_SESSION_BATCH_ATTEMPTS } from './capture-session-replay.ts';
import { CaptureSessionService } from './capture-session-service.ts';
import { recoverInterruptedTasks } from './recovery.ts';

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

async function started(overrides: { url?: string; authState?: 'anonymous' } = {}) {
  const sessions = service();
  const task = await sessions.start({
    sessionId: SESSION_ID,
    platform: 'etsy',
    query: 'mug',
    url: overrides.url ?? 'https://www.etsy.com/search?q=mug',
    ...(overrides.authState === undefined ? {} : { authState: overrides.authState }),
    sourceTabId: 7,
  });
  return { sessions, task };
}

async function append(
  sessions: CaptureSessionService,
  batchIndex: number,
  records = [record(String(batchIndex + 1))],
  overrides: Partial<Parameters<CaptureSessionService['append']>[0]> = {},
) {
  return sessions.append({
    sessionId: SESSION_ID,
    platform: 'etsy',
    pageUrl: 'https://www.etsy.com/search?q=mug',
    batchIndex,
    records,
    extractedAt: NOW,
    warnings: [],
    completeness: 1,
    ...overrides,
  });
}

describe('CaptureSessionService', () => {
  it('never enters the dispatcher queue, even when marked accepted', async () => {
    await store.put({
      ...taskDefaults(),
      taskId: SESSION_ID,
      kind: 'session',
      status: 'accepted',
      recordsCollected: 0,
      updatedAt: NOW,
    });
    expect(await store.nextAccepted()).toBeUndefined();
  });

  it('keeps appending after the recovery alarm runs', async () => {
    const { sessions } = await started();
    await append(sessions, 0);

    await recoverInterruptedTasks({ store, now: () => NOW });
    expect((await store.get(SESSION_ID))?.status).toBe('running');

    const outcome = await append(sessions, 1);
    expect(outcome).toMatchObject({ ok: true, persistedRecords: 1 });
    expect((await store.get(SESSION_ID))?.recordsCollected).toBe(2);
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
    });

    const outcome = await append(sessions, 0, [record('123'), record('456')], {
      authState: 'anonymous',
    });
    expect(outcome).toMatchObject({ ok: true, persistedRecords: 2 });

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
    expect(stopped?.doneBatchIndex).toBe(1);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({
      sessionId: SESSION_ID,
      batchIndex: 1,
      records: [],
      done: true,
    });
    expect(await sessions.pending(SESSION_ID)).toHaveLength(2);
  });

  it('stores the canonical page URL without tracking parameters', async () => {
    const { sessions } = await started({
      url: 'https://www.etsy.com/search?q=mug&utm_source=newsletter&ref=home',
    });
    await append(sessions, 0, [record('123')], {
      pageUrl: 'https://www.etsy.com/search?q=mug&utm_campaign=abc',
    });

    expect((await store.get(SESSION_ID))?.url).toBe('https://www.etsy.com/search?q=mug');
    expect((await results.listByTask(SESSION_ID))[0]?.pageUrl).toBe(
      'https://www.etsy.com/search?q=mug',
    );
    expect(sent[0]?.pageUrl).toBe('https://www.etsy.com/search?q=mug');
  });

  it('ignores an empty non-done batch and closes an empty session at batch 0', async () => {
    const { sessions } = await started();

    const outcome = await append(sessions, 0, []);
    expect(outcome).toMatchObject({ ok: true, persistedRecords: 0 });
    expect(sent).toHaveLength(0);
    expect(await results.listByTask(SESSION_ID)).toHaveLength(0);

    await sessions.stop(SESSION_ID);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ batchIndex: 0, records: [], done: true });
  });

  it('splits oversized appends into consecutive batches of at most 100', async () => {
    const { sessions } = await started();
    const records = Array.from({ length: 150 }, (_, index) => record(String(index + 1)));

    const outcome = await append(sessions, 0, records);
    expect(outcome).toMatchObject({ ok: true, persistedRecords: 150 });

    expect(sent).toHaveLength(2);
    expect(sent[0]?.records).toHaveLength(100);
    expect(sent[1]?.records).toHaveLength(50);
    expect(sent.map((payload) => payload.batchIndex)).toEqual([0, 1]);
    expect((await store.get(SESSION_ID))?.recordsCollected).toBe(150);
  });

  it('updates an unknown baseline but stops only on a concrete login-state change', async () => {
    const { sessions } = await started();

    // unknown is provisional and must not end the session.
    const first = await append(sessions, 0, [record('123')], { authState: 'unknown' });
    expect(first.ok).toBe(true);
    expect((await store.get(SESSION_ID))?.authState).toBeUndefined();

    const second = await append(sessions, 1, [record('456')], { authState: 'anonymous' });
    expect(second.ok).toBe(true);
    expect((await store.get(SESSION_ID))?.authState).toBe('anonymous');

    // A transient unknown does not count as a change.
    const third = await append(sessions, 2, [record('789')], { authState: 'unknown' });
    expect(third.ok).toBe(true);

    const changed = await append(sessions, 3, [record('999')], {
      authState: 'authenticated',
    });
    expect(changed).toMatchObject({ ok: false, code: 'AUTH_STATE_CHANGED' });

    const task = await store.get(SESSION_ID);
    expect(task).toMatchObject({ status: 'completed', errorCode: 'AUTH_STATE_CHANGED' });
    expect(task?.recordsCollected).toBe(3);
    expect(sent.at(-1)).toMatchObject({ records: [], done: true, batchIndex: 3 });
  });

  it('replaying the same batch index is idempotent in storage', async () => {
    const { sessions } = await started();
    await append(sessions, 0, [record('123')]);
    await append(sessions, 0, [record('123')]);

    expect(await results.listByTask(SESSION_ID)).toHaveLength(1);
    expect((await store.get(SESSION_ID))?.recordsCollected).toBe(1);
    expect(sent.map((payload) => payload.batchIndex)).toEqual([0, 0]);
  });

  it('tracks out-of-order acknowledgements without skipping holes', async () => {
    const { sessions } = await started();
    for (const batchIndex of [0, 1, 2, 3]) {
      await append(sessions, batchIndex);
    }

    await sessions.handleAck({
      sessionId: SESSION_ID,
      batchIndex: 3,
      status: 'accepted',
      retryable: false,
    });
    const first = await store.get(SESSION_ID);
    expect(first?.syncedBatchIndex).toBe(-1);
    expect(first?.ackedBatchIndexes).toEqual([3]);
    expect((await sessions.pending(SESSION_ID)).map((p) => p.batchIndex)).toEqual([0, 1, 2]);

    await sessions.handleAck({
      sessionId: SESSION_ID,
      batchIndex: 0,
      status: 'accepted',
      retryable: false,
    });
    expect((await store.get(SESSION_ID))?.syncedBatchIndex).toBe(0);
    expect((await sessions.pending(SESSION_ID)).map((p) => p.batchIndex)).toEqual([1, 2]);

    await sessions.handleAck({
      sessionId: SESSION_ID,
      batchIndex: 2,
      status: 'accepted',
      retryable: false,
    });
    await sessions.handleAck({
      sessionId: SESSION_ID,
      batchIndex: 1,
      status: 'accepted',
      retryable: false,
    });
    expect((await store.get(SESSION_ID))?.syncedBatchIndex).toBe(3);
  });

  it('does not let a done acknowledgement cover unacked data batches', async () => {
    const { sessions } = await started();
    await append(sessions, 0);
    await append(sessions, 1);
    await sessions.stop(SESSION_ID);

    await sessions.handleAck({
      sessionId: SESSION_ID,
      batchIndex: 2,
      status: 'accepted',
      retryable: false,
    });
    expect((await store.get(SESSION_ID))?.doneAcked).toBe(true);
    expect((await sessions.pending(SESSION_ID)).map((p) => p.batchIndex)).toEqual([0, 1]);

    await sessions.handleAck({
      sessionId: SESSION_ID,
      batchIndex: 0,
      status: 'accepted',
      retryable: false,
    });
    expect((await sessions.pending(SESSION_ID)).map((p) => p.batchIndex)).toEqual([1]);
  });

  it('returns SESSION_NOT_RUNNING after stop instead of pretending to save', async () => {
    const { sessions } = await started();
    await sessions.stop(SESSION_ID);
    const before = sent.length;

    const outcome = await append(sessions, 0, [record('123')]);
    expect(outcome).toMatchObject({ ok: false, code: 'SESSION_NOT_RUNNING' });
    expect(sent).toHaveLength(before);
    expect(await results.listByTask(SESSION_ID)).toHaveLength(0);
  });

  it('completes sessions whose source tab was closed and ignores unknown tabs', async () => {
    const { sessions } = await started();
    await append(sessions, 0);

    expect(await sessions.handleSourceTabClosed(8)).toEqual([]);
    expect(await sessions.handleSourceTabClosed(-1)).toEqual([]);

    const stopped = await sessions.handleSourceTabClosed(7);
    expect(stopped).toHaveLength(1);
    expect(stopped[0]).toMatchObject({ status: 'completed', errorCode: 'INTERRUPTED' });
    expect(sent.at(-1)).toMatchObject({ done: true, records: [] });
  });

  it('clears a permanent replay pause for the retry action', async () => {
    const { sessions } = await started();
    await append(sessions, 0);
    await sessions.handleAck({
      sessionId: SESSION_ID,
      batchIndex: 0,
      status: 'rejected',
      retryable: false,
      errorCode: 'INVALID_DATA',
    });
    expect((await store.get(SESSION_ID))?.syncPaused).toBe(true);

    const cleared = await sessions.retrySync(SESSION_ID);
    expect(cleared?.syncPaused).toBeUndefined();
    expect(cleared?.batchAttempts).toEqual({});
  });

  it('pauses after the per-batch retry budget, not a session-wide counter', async () => {
    const { sessions } = await started();
    await append(sessions, 0);
    await append(sessions, 1);

    for (let attempt = 0; attempt < MAX_SESSION_BATCH_ATTEMPTS - 1; attempt += 1) {
      await sessions.handleAck({
        sessionId: SESSION_ID,
        batchIndex: 0,
        status: 'rejected',
        retryable: true,
        errorCode: 'INTERNAL_ERROR',
      });
    }
    expect((await store.get(SESSION_ID))?.syncPaused).toBeUndefined();

    await sessions.handleAck({
      sessionId: SESSION_ID,
      batchIndex: 0,
      status: 'rejected',
      retryable: true,
      errorCode: 'INTERNAL_ERROR',
    });
    const task = await store.get(SESSION_ID);
    expect(task?.syncPaused).toBe(true);
    expect(task?.syncPausedBatchIndex).toBe(0);
    expect(task?.batchAttempts?.['1']).toBeUndefined();
  });

  it('never pauses on rate limiting alone', async () => {
    const { sessions } = await started();
    await append(sessions, 0);

    for (let attempt = 0; attempt < 20; attempt += 1) {
      await sessions.handleAck({
        sessionId: SESSION_ID,
        batchIndex: 0,
        status: 'rejected',
        retryable: true,
        errorCode: 'RATE_LIMITED',
      });
    }

    const task = await store.get(SESSION_ID);
    expect(task?.syncPaused).toBeUndefined();
    expect(task?.batchAttempts ?? {}).toEqual({});
  });

  it('rejects a platform mismatch and an invalid URL', async () => {
    const { sessions } = await started();

    await expect(append(sessions, 0, [record('123')], { platform: 'temu' })).rejects.toMatchObject({
      code: 'INVALID_DATA',
    });

    await expect(
      sessions.start({
        sessionId: 'session:00000000-0000-4000-8000-000000000001',
        platform: 'etsy',
        url: 'https://example.com/search',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_DATA' });
  });
});
