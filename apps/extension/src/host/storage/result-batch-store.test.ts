import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';

import {
  deriveResultBatchId,
  resultBatchIdempotencyKey,
} from '../../runtime/task/execution-model.ts';
import { DEFAULT_ACKED_BATCH_RETENTION_MS, ResultBatchStore } from './result-batch-store.ts';

const NOW = '2026-12-24T00:00:00.000Z';
const EXECUTION_ID = 'execution:task-1:attempt-1';
const NAME = 'result-batch-store-test';

describe('ResultBatchStore', () => {
  it('derives execution+page+chunk keys, normalizes missing indexes and is idempotent', async () => {
    const store = await ResultBatchStore.open(NAME);

    const input = {
      taskId: 'task-1',
      executionId: EXECUTION_ID,
      platform: 'etsy',
      collectorType: 'search',
      records: [{ id: 1 }],
    };
    const first = await store.ingest(input, { now: NOW });
    expect(first.created).toBe(true);
    expect(first.batch).toMatchObject({
      pageIndex: 0,
      chunkIndex: 0,
      idempotencyKey: resultBatchIdempotencyKey(EXECUTION_ID, 0, 0),
      batchId: deriveResultBatchId(EXECUTION_ID, 0, 0),
      recordCount: 1,
      schemaVersion: 1,
    });
    expect(first.ack).toMatchObject({
      batchId: first.batch.batchId,
      status: 'accepted',
      receivedAt: NOW,
    });

    const replay = await store.ingest(
      { ...input, batchId: first.batch.batchId },
      { now: '2026-12-24T00:01:00.000Z' },
    );
    expect(replay.created).toBe(false);
    expect(replay.batch.batchId).toBe(first.batch.batchId);
    expect(replay.ack.status).toBe('already_received');
    expect(replay.conflict).toBeUndefined();
    expect(await store.count()).toBe(1);
  });

  it('returns the original ACK and records a diagnostic on an idempotency conflict', async () => {
    const store = await ResultBatchStore.open(NAME);
    const original = await store.ingest({
      batchId: 'batch-original',
      taskId: 'task-2',
      executionId: EXECUTION_ID,
      platform: 'etsy',
      collectorType: 'search',
      pageIndex: 2,
      chunkIndex: 1,
      records: [{ id: 1 }],
    });

    const conflict = await store.ingest(
      {
        batchId: 'batch-other',
        taskId: 'task-2',
        executionId: EXECUTION_ID,
        platform: 'etsy',
        collectorType: 'search',
        pageIndex: 2,
        chunkIndex: 1,
        records: [{ id: 2 }],
      },
      { now: '2026-12-24T00:02:00.000Z' },
    );

    expect(conflict.created).toBe(false);
    expect(conflict.batch.batchId).toBe(original.batch.batchId);
    expect(conflict.conflict).toEqual({
      batchId: 'batch-other',
      idempotencyKey: resultBatchIdempotencyKey(EXECUTION_ID, 2, 1),
    });
    expect(conflict.ack).toMatchObject({
      batchId: 'batch-original',
      status: 'already_received',
    });
    const stored = await store.get('batch-original');
    expect(stored?.records).toEqual([{ id: 1 }]);
    expect(stored?.diagnostics).toHaveLength(1);
    expect(stored?.diagnostics?.[0]).toMatchObject({
      batchId: 'batch-other',
      reason: 'idempotency_key_conflict',
    });
    expect(await store.get('batch-other')).toBeUndefined();
  });

  it('keeps acknowledged batches until the retention window and never prunes pending rows', async () => {
    const store = await ResultBatchStore.open(NAME);
    const base = {
      taskId: 'task-3',
      executionId: EXECUTION_ID,
      platform: 'etsy',
      collectorType: 'search',
      records: [{ id: 1 }],
    };
    const acked = await store.ingest({ ...base, batchId: 'acked', pageIndex: 0 }, { now: NOW });
    await store.ingest({ ...base, batchId: 'pending', pageIndex: 1 }, { now: NOW });

    const acknowledged = await store.acknowledge(acked.batch.batchId, NOW);
    expect(acknowledged.changed).toBe(true);
    expect(acknowledged.batch).toMatchObject({
      deliveredAt: NOW,
      ackedAt: NOW,
    });
    const again = await store.acknowledge(acked.batch.batchId, '2026-12-24T01:00:00.000Z');
    expect(again.changed).toBe(false);
    expect(again.batch?.ackedAt).toBe(NOW);
    expect((await store.listPendingAck(EXECUTION_ID)).map((batch) => batch.batchId)).toEqual([
      'pending',
    ]);

    const fresh = await store.pruneAcked({
      retentionMs: DEFAULT_ACKED_BATCH_RETENTION_MS,
      now: '2026-12-24T00:30:00.000Z',
    });
    expect(fresh.deleted).toEqual([]);
    expect(await store.count()).toBe(2);

    const expired = await store.pruneAcked({
      retentionMs: 60 * 60 * 1000,
      now: '2026-12-24T02:00:00.000Z',
    });
    expect(expired.deleted).toEqual(['acked']);
    expect(await store.get('acked')).toBeUndefined();
    expect(await store.get('pending')).toBeDefined();
  });

  it('acknowledges pending batches by legacy task/page/chunk key', async () => {
    const store = await ResultBatchStore.open(NAME);
    const batch = await store.ingest({
      taskId: 'task-4',
      executionId: EXECUTION_ID,
      platform: 'etsy',
      collectorType: 'search',
      pageIndex: 3,
      chunkIndex: 2,
      records: [],
    });
    expect(batch.batch.pageIndex).toBe(3);

    const acknowledged = await store.acknowledgeByTaskPageChunk('task-4', 3, 2, NOW);
    expect(acknowledged.map((entry) => entry.batchId)).toEqual([batch.batch.batchId]);
    expect((await store.get(batch.batch.batchId))?.ackedAt).toBe(NOW);
    expect(await store.listPendingAck()).toEqual([]);
  });
});
