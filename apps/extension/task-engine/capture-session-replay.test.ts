import type { SessionCollectPayload } from '@product-scout/contracts';
import { beforeEach, describe, expect, it } from 'vitest';

import { ResultStore } from '../storage/result-store';
import { TaskStore } from '../storage/task-store';
import { CaptureSessionReplay } from './capture-session-replay';
import { CaptureSessionService } from './capture-session-service';

const NOW = '2026-12-11T00:00:00.000Z';
const SESSION_ID = 'session:00000000-0000-4000-8000-000000000000';
const DATABASE = 'capture-session-replay-test';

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

async function start() {
  await sessions.start({
    sessionId: SESSION_ID,
    platform: 'etsy',
    query: 'mug',
    url: 'https://www.etsy.com/search?q=mug',
  });
}

async function append(batchIndex: number, externalId = String(batchIndex + 1)) {
  await sessions.append({
    sessionId: SESSION_ID,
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
    await append(1);
    await append(0);

    const pending = await replay.pending(SESSION_ID);
    expect(pending.map((payload) => payload.batchIndex)).toEqual([0, 1]);
    expect(pending.map((payload) => payload.records.length)).toEqual([1, 1]);
  });

  it('replays only unacknowledged batches and then the done marker', async () => {
    await start();
    await append(0);
    await append(1);

    expect(await replay.replay()).toBe(2);
    expect(sent.map((payload) => payload.batchIndex)).toEqual([0, 1]);

    await replay.handleAck({
      sessionId: SESSION_ID,
      batchIndex: 0,
      status: 'accepted',
      retryable: false,
    });
    await sessions.stop(SESSION_ID);
    sent = [];

    expect(await replay.replay()).toBe(2);
    expect(sent.map((payload) => payload.batchIndex)).toEqual([1, 2]);
    expect(sent[1]).toMatchObject({ records: [], done: true });
  });

  it('does not replay a paused session', async () => {
    await start();
    await append(0);
    await replay.handleAck({
      sessionId: SESSION_ID,
      batchIndex: 0,
      status: 'rejected',
      retryable: false,
      errorCode: 'INVALID_DATA',
    });

    expect(await replay.replay()).toBe(0);
    expect(sent).toEqual([]);
  });

  it('prunes only fully synced sessions past the retention window', async () => {
    await start();
    await append(0);
    await sessions.stop(SESSION_ID);

    // Unacked: retained regardless of age.
    await store.update(SESSION_ID, {
      updatedAt: '2026-11-01T00:00:00.000Z',
    });
    expect(await replay.prune()).toBe(0);
    expect(await store.get(SESSION_ID)).toBeDefined();

    await replay.handleAck({
      sessionId: SESSION_ID,
      batchIndex: 1,
      status: 'accepted',
      retryable: false,
    });
    await store.update(SESSION_ID, {
      updatedAt: '2026-11-01T00:00:00.000Z',
    });

    expect(await replay.prune()).toBe(1);
    expect(await store.get(SESSION_ID)).toBeUndefined();
    expect(await results.listByTask(SESSION_ID)).toEqual([]);
  });

  it('keeps an active session without pending batches during prune', async () => {
    await start();
    await store.update(SESSION_ID, {
      updatedAt: '2026-11-01T00:00:00.000Z',
    });

    expect(await replay.prune()).toBe(0);
    expect(await store.get(SESSION_ID)).toBeDefined();
  });
});
