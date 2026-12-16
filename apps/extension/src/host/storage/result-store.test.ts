import type { MessageEnvelope } from '@product-scout/contracts';
import { beforeEach, describe, expect, it } from 'vitest';

import { OutboundMessenger } from '../../../messaging/outbound';
import type { ChannelClient } from '../../../messaging/channel-client';
import { ResultStore, deriveResultId } from './result-store';
import { TaskStore } from './task-store';
import { taskDefaults } from '../../runtime/task/model.ts';

const TASK_ID = 'task-results';
const EXTRACTED_AT = '2026-12-07T00:00:00.000Z';

function task() {
  return {
    ...taskDefaults(),
    taskId: TASK_ID,
    status: 'running' as const,
    recordsCollected: 0,
    updatedAt: EXTRACTED_AT,
  };
}

function chunk(chunkIndex: number, records: unknown[], pageIndex = 0) {
  return {
    taskId: TASK_ID,
    platform: 'etsy',
    pageUrl: 'https://www.etsy.com/search?q=test',
    records,
    extractedAt: EXTRACTED_AT,
    pageIndex,
    chunkIndex,
  };
}

let tasks: TaskStore;
let results: ResultStore;

beforeEach(async () => {
  tasks = await TaskStore.open('result-store-test');
  results = await ResultStore.open('result-store-test');
});

describe('ResultStore.ingest', () => {
  it('ingests the same chunk twice into one row with stable counters', async () => {
    await tasks.put(task());

    const input = chunk(0, [{ id: 1 }, { id: 2 }]);
    const first = await results.ingest(input, { receivedAt: EXTRACTED_AT });
    const second = await results.ingest(input, { receivedAt: EXTRACTED_AT });

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(first.record.resultId).toBe(`${TASK_ID}:0:0`);
    expect(await results.countByTask(TASK_ID)).toBe(1);

    const stored = await tasks.get(TASK_ID);
    expect(stored).toMatchObject({ recordsCollected: 2, resultCount: 1 });
  });

  it('recomputes counters from the store instead of adding deltas', async () => {
    await tasks.put(task());

    await results.ingest(chunk(0, [{ id: 1 }, { id: 2 }]), { receivedAt: EXTRACTED_AT });
    await results.ingest(chunk(1, [{ id: 3 }]), { receivedAt: EXTRACTED_AT });
    // Replay of the first chunk must not inflate either counter.
    await results.ingest(chunk(0, [{ id: 1 }, { id: 2 }]), { receivedAt: EXTRACTED_AT });

    const stored = await tasks.get(TASK_ID);
    expect(stored).toMatchObject({ recordsCollected: 3, resultCount: 2 });
    expect(await results.countByTask(TASK_ID)).toBe(2);
  });

  it('persists the checkpoint on both the task and the result row', async () => {
    await tasks.put(task());

    const outcome = await results.ingest(
      { ...chunk(0, [{ id: 1 }]), checkpoint: 'cursor-2' },
      { receivedAt: EXTRACTED_AT },
    );

    expect((await tasks.get(TASK_ID))?.checkpoint).toBe('cursor-2');
    expect(outcome.record.nextCheckpoint).toBe('cursor-2');
    expect((await results.get(`${TASK_ID}:0:0`))?.nextCheckpoint).toBe('cursor-2');
  });

  it('backfills a cursor on an older result row without changing counters', async () => {
    await tasks.put(task());
    const legacy = chunk(0, [{ id: 1 }]);
    await results.ingest(legacy, { receivedAt: EXTRACTED_AT });
    expect((await results.get(`${TASK_ID}:0:0`))?.nextCheckpoint).toBeUndefined();

    const replay = await results.ingest(
      { ...legacy, checkpoint: 'cursor-1' },
      { receivedAt: EXTRACTED_AT },
    );

    expect(replay.created).toBe(false);
    expect(replay.record.nextCheckpoint).toBe('cursor-1');
    expect(await results.countByTask(TASK_ID)).toBe(1);
    expect(await tasks.get(TASK_ID)).toMatchObject({
      recordsCollected: 1,
      resultCount: 1,
      checkpoint: 'cursor-1',
    });
  });

  it('persists action and authState on the result row', async () => {
    await tasks.put(task());

    const outcome = await results.ingest(
      { ...chunk(0, [{ id: 1 }]), action: 'reviews', authState: 'authenticated' },
      { receivedAt: EXTRACTED_AT },
    );

    expect(outcome.record).toMatchObject({
      action: 'reviews',
      authState: 'authenticated',
    });
    expect(await results.get(`${TASK_ID}:0:0`)).toMatchObject({
      action: 'reviews',
      authState: 'authenticated',
    });
  });

  it('backfills action and authState on a replayed legacy row', async () => {
    await tasks.put(task());
    await results.ingest(chunk(0, [{ id: 1 }]), { receivedAt: EXTRACTED_AT });

    const replay = await results.ingest(
      { ...chunk(0, [{ id: 1 }]), action: 'search', authState: 'anonymous' },
      { receivedAt: EXTRACTED_AT },
    );

    expect(replay.created).toBe(false);
    expect(replay.record).toMatchObject({ action: 'search', authState: 'anonymous' });
    expect(await results.get(`${TASK_ID}:0:0`)).toMatchObject({
      action: 'search',
      authState: 'anonymous',
    });
  });

  it('carries a persisted page checkpoint on the outbound collect.result envelope', async () => {
    await tasks.put(task());
    const sent: MessageEnvelope[] = [];
    const client = {
      send: (envelope: MessageEnvelope) => {
        sent.push(envelope);
      },
    } as unknown as ChannelClient;
    const messenger = new OutboundMessenger(client, () => EXTRACTED_AT);

    const outcome = await results.ingest(
      { ...chunk(0, [{ id: 1 }]), checkpoint: 'opaque-cursor-1' },
      { receivedAt: EXTRACTED_AT },
    );
    messenger.collectResult(outcome.record);

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      type: 'collect.result',
      correlationId: TASK_ID,
      payload: {
        taskId: TASK_ID,
        pageIndex: 0,
        nextCheckpoint: 'opaque-cursor-1',
      },
    });
  });

  it('persists a result even when the task row is missing', async () => {
    const outcome = await results.ingest(chunk(0, [{ id: 1 }]));

    expect(outcome.created).toBe(true);
    expect(outcome.task).toBeUndefined();
    expect(await results.countByTask(TASK_ID)).toBe(1);
  });

  it('derives ids from page and chunk and falls back to the envelope id', () => {
    expect(deriveResultId(chunk(3, [], 2))).toBe(`${TASK_ID}:2:3`);
    expect(
      deriveResultId({ ...chunk(0, []), chunkIndex: undefined, pageIndex: undefined }, 'env-1'),
    ).toBe('env-1');
    expect(
      deriveResultId({
        ...chunk(0, []),
        chunkIndex: undefined,
        pageIndex: undefined,
        resultId: 'r-1',
      }),
    ).toBe('r-1');
  });

  it('deletes every result of one task', async () => {
    await results.ingest(chunk(0, [{ id: 1 }]));
    await results.ingest(chunk(1, [{ id: 2 }]));
    await results.deleteByTask(TASK_ID);
    expect(await results.listByTask(TASK_ID)).toEqual([]);
  });

  it('marks results delivered and listUndeliveredByTask skips them', async () => {
    await tasks.put(task());
    await results.ingest(chunk(0, [{ id: 1 }]), { receivedAt: EXTRACTED_AT });
    await results.ingest(chunk(1, [{ id: 2 }]), { receivedAt: EXTRACTED_AT });

    expect(await results.listUndeliveredByTask(TASK_ID)).toHaveLength(2);
    const marked = await results.markDelivered(`${TASK_ID}:0:0`, EXTRACTED_AT);

    expect(marked).toMatchObject({
      resultId: `${TASK_ID}:0:0`,
      deliveredAt: EXTRACTED_AT,
    });
    expect((await results.get(`${TASK_ID}:0:0`))?.deliveredAt).toBe(EXTRACTED_AT);
    expect((await results.listUndeliveredByTask(TASK_ID)).map((result) => result.resultId)).toEqual(
      [`${TASK_ID}:0:1`],
    );

    // Re-acking is idempotent and keeps the original delivery timestamp.
    const again = await results.markDelivered(`${TASK_ID}:0:0`, '2026-12-08T00:00:00.000Z');
    expect(again?.deliveredAt).toBe(EXTRACTED_AT);
    expect(await results.markDelivered('missing-result', EXTRACTED_AT)).toBeUndefined();
  });

  it('keeps deliveredAt when a delivered chunk is replayed into ingest', async () => {
    await tasks.put(task());
    const input = chunk(0, [{ id: 1 }]);
    await results.ingest(input, { receivedAt: EXTRACTED_AT });
    await results.markDelivered(`${TASK_ID}:0:0`, EXTRACTED_AT);

    const replay = await results.ingest(
      { ...input, checkpoint: 'cursor-1' },
      { receivedAt: '2026-12-08T00:00:00.000Z' },
    );

    expect(replay.created).toBe(false);
    expect(replay.record).toMatchObject({
      nextCheckpoint: 'cursor-1',
      deliveredAt: EXTRACTED_AT,
    });
    expect(await results.listUndeliveredByTask(TASK_ID)).toEqual([]);
  });
});
