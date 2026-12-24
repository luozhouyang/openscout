import type { IDBPDatabase } from 'idb';

import {
  DEFAULT_ATTEMPT_ID,
  DEFAULT_RESULT_BATCH_SCHEMA_VERSION,
  deriveResultBatchId,
  normalizeChunkIndex,
  resultBatchIdempotencyKey,
  type IngestResultBatch,
  type ResultBatchAck,
  type ResultBatchAckStatus,
  type ResultBatchInput,
  type ResultBatchRecord,
} from '../../runtime/task/execution-model.ts';
import type { ResultBatchStorePort } from '../../runtime/task/ports.ts';
import { DATABASE_NAME, getDatabase, type ExtensionDatabase } from './db';

export type { ResultBatchInput, ResultBatchRecord } from './db';

/** ACKed batches keep their payload for a grace window before cleanup. */
export const DEFAULT_ACKED_BATCH_RETENTION_MS = 24 * 60 * 60 * 1000;

function ackOf(
  batch: ResultBatchRecord,
  status: ResultBatchAckStatus,
  fallbackReceivedAt: string,
): ResultBatchAck {
  return {
    batchId: batch.batchId,
    idempotencyKey: batch.idempotencyKey,
    status,
    receivedAt: batch.receivedAt ?? batch.createdAt ?? fallbackReceivedAt,
  };
}

/**
 * Persists ResultBatch rows in IndexedDB v2.
 *
 * The idempotency key is always `executionId + pageIndex + chunkIndex`
 * (missing indexes normalize to 0). Replaying the same batch is a no-op that
 * returns the original batch and ACK; a different `batchId` with the same key
 * returns the original ACK too and records a diagnostic instead of overwriting.
 */
export class ResultBatchStore implements ResultBatchStorePort {
  private constructor(private readonly db: IDBPDatabase<ExtensionDatabase>) {}

  static async open(name: string = DATABASE_NAME): Promise<ResultBatchStore> {
    return new ResultBatchStore(await getDatabase(name));
  }

  async ingest(
    input: ResultBatchInput,
    options: { now?: string } = {},
  ): Promise<IngestResultBatch> {
    const now = options.now ?? new Date().toISOString();
    const pageIndex = normalizeChunkIndex(input.pageIndex);
    const chunkIndex = normalizeChunkIndex(input.chunkIndex);
    const idempotencyKey = resultBatchIdempotencyKey(input.executionId, pageIndex, chunkIndex);
    const batchId =
      input.batchId !== undefined && input.batchId.length > 0
        ? input.batchId
        : deriveResultBatchId(input.executionId, pageIndex, chunkIndex);

    const transaction = this.db.transaction('result_batches', 'readwrite');
    const store = transaction.objectStore('result_batches');
    const existingByKey = await store.index('by-idempotency').get(idempotencyKey);

    if (existingByKey !== undefined) {
      let conflict: { batchId: string; idempotencyKey: string } | undefined;
      if (existingByKey.batchId !== batchId) {
        conflict = { batchId, idempotencyKey };
        const diagnostics = existingByKey.diagnostics ?? [];
        if (!diagnostics.some((entry) => entry.batchId === batchId)) {
          await store.put({
            ...existingByKey,
            diagnostics: [
              ...diagnostics,
              {
                batchId,
                idempotencyKey,
                reason: 'idempotency_key_conflict',
                receivedAt: now,
              },
            ],
          });
        }
      }
      await transaction.done;
      return {
        batch: existingByKey,
        created: false,
        ack: ackOf(existingByKey, 'already_received', now),
        ...(conflict === undefined ? {} : { conflict }),
      };
    }

    const existingById = await store.get(batchId);
    if (existingById !== undefined) {
      await transaction.done;
      return {
        batch: existingById,
        created: false,
        ack: ackOf(existingById, 'already_received', now),
        conflict: { batchId, idempotencyKey: existingById.idempotencyKey },
      };
    }

    const receivedAt = input.receivedAt ?? now;
    const legacyCheckpoint =
      typeof input.nextCheckpoint === 'string' ? input.nextCheckpoint : undefined;
    const nextCheckpoint =
      typeof input.nextCheckpoint === 'string'
        ? { cursor: input.nextCheckpoint }
        : input.nextCheckpoint;
    const record: ResultBatchRecord = {
      batchId,
      idempotencyKey,
      taskId: input.taskId,
      attemptId: input.attemptId ?? DEFAULT_ATTEMPT_ID,
      executionId: input.executionId,
      platform: input.platform,
      collectorType: input.collectorType ?? input.action ?? 'collection',
      ...(input.action === undefined ? {} : { action: input.action }),
      pageIndex,
      chunkIndex,
      ...(input.totalChunks === undefined ? {} : { totalChunks: input.totalChunks }),
      ...(input.isFinal === undefined ? {} : { isFinal: input.isFinal }),
      ...(input.pageUrl === undefined ? {} : { pageUrl: input.pageUrl }),
      ...(input.extractedAt === undefined ? {} : { extractedAt: input.extractedAt }),
      ...(input.collectedAt === undefined ? {} : { collectedAt: input.collectedAt }),
      ...(input.authState === undefined ? {} : { authState: input.authState }),
      ...(input.warnings === undefined ? {} : { warnings: [...input.warnings] }),
      schemaVersion: input.schemaVersion ?? DEFAULT_RESULT_BATCH_SCHEMA_VERSION,
      recordCount: input.records.length,
      ...(input.payloadBytes === undefined ? {} : { payloadBytes: input.payloadBytes }),
      records: [...input.records],
      ...(nextCheckpoint === undefined ? {} : { nextCheckpoint }),
      ...(legacyCheckpoint === undefined ? {} : { legacyCheckpoint }),
      ...(input.legacyResultId === undefined ? {} : { legacyResultId: input.legacyResultId }),
      createdAt: input.createdAt ?? receivedAt,
      receivedAt,
      ...(input.deliveredAt === undefined ? {} : { deliveredAt: input.deliveredAt }),
      ...(input.ackedAt === undefined ? {} : { ackedAt: input.ackedAt }),
      diagnostics: [],
    };

    await store.put(record);
    await transaction.done;
    return {
      batch: record,
      created: true,
      ack: ackOf(record, 'accepted', receivedAt),
    };
  }

  async get(batchId: string): Promise<ResultBatchRecord | undefined> {
    return this.db.get('result_batches', batchId);
  }

  async getByIdempotencyKey(idempotencyKey: string): Promise<ResultBatchRecord | undefined> {
    return this.db.getFromIndex('result_batches', 'by-idempotency', idempotencyKey);
  }

  async getByKey(
    executionId: string,
    pageIndex: number | undefined = 0,
    chunkIndex: number | undefined = 0,
  ): Promise<ResultBatchRecord | undefined> {
    return this.getByIdempotencyKey(resultBatchIdempotencyKey(executionId, pageIndex, chunkIndex));
  }

  async listByExecution(executionId: string): Promise<ResultBatchRecord[]> {
    const batches = await this.db.getAllFromIndex('result_batches', 'by-execution', executionId);
    return batches.sort((left, right) => {
      const page = left.pageIndex - right.pageIndex;
      return page === 0 ? left.chunkIndex - right.chunkIndex : page;
    });
  }

  async listByTask(taskId: string): Promise<ResultBatchRecord[]> {
    const batches = await this.db.getAllFromIndex('result_batches', 'by-task', taskId);
    return batches.sort((left, right) => {
      const page = left.pageIndex - right.pageIndex;
      return page === 0 ? left.chunkIndex - right.chunkIndex : page;
    });
  }

  async acknowledge(
    batchId: string,
    at: string = new Date().toISOString(),
  ): Promise<{ batch: ResultBatchRecord | undefined; changed: boolean }> {
    const transaction = this.db.transaction('result_batches', 'readwrite');
    const store = transaction.objectStore('result_batches');
    const existing = await store.get(batchId);
    if (existing === undefined) {
      await transaction.done;
      return { batch: undefined, changed: false };
    }
    if (existing.ackedAt !== undefined) {
      await transaction.done;
      return { batch: existing, changed: false };
    }
    const acknowledged: ResultBatchRecord = {
      ...existing,
      deliveredAt: existing.deliveredAt ?? at,
      ackedAt: at,
    };
    await store.put(acknowledged);
    await transaction.done;
    return { batch: acknowledged, changed: true };
  }

  /** Legacy desktop ACK alias: delivery is also the ACK for result batches. */
  async markDelivered(
    batchId: string,
    at: string = new Date().toISOString(),
  ): Promise<{ batch: ResultBatchRecord | undefined; changed: boolean }> {
    return this.acknowledge(batchId, at);
  }

  /**
   * Resolves a v2 `result.batch.ack` by batch id, falling back to the stable
   * idempotency key when a replay used a different wire batch id. Returns the
   * acknowledged row so the caller can also settle its legacy result mirror.
   */
  async acknowledgeByBatchOrKey(
    batchId: string,
    idempotencyKey?: string,
    at: string = new Date().toISOString(),
  ): Promise<{ batch: ResultBatchRecord | undefined; changed: boolean }> {
    const batch =
      (await this.get(batchId)) ??
      (idempotencyKey === undefined || idempotencyKey.length === 0
        ? undefined
        : await this.getByIdempotencyKey(idempotencyKey));
    if (batch === undefined) {
      return { batch: undefined, changed: false };
    }
    return this.acknowledge(batch.batchId, at);
  }

  /**
   * Records a desktop `result.batch.reject` diagnostic.
   *
   * Retryable rejections stay pending so a later reconnect replays the batch;
   * permanent rejections are marked acknowledged so replay cannot loop
   * forever. Repeated identical rejections are bounded in the diagnostic log.
   */
  async reject(
    batchId: string,
    rejection: { code: string; message: string; retryable: boolean },
    at: string = new Date().toISOString(),
  ): Promise<{ batch: ResultBatchRecord | undefined; changed: boolean }> {
    const transaction = this.db.transaction('result_batches', 'readwrite');
    const store = transaction.objectStore('result_batches');
    const existing = await store.get(batchId);
    if (existing === undefined) {
      await transaction.done;
      return { batch: undefined, changed: false };
    }

    const reason = `${rejection.code}: ${rejection.message}`;
    const diagnostics = [...(existing.diagnostics ?? [])];
    const last = diagnostics[diagnostics.length - 1];
    if (
      last === undefined ||
      last.reason !== reason ||
      last.code !== rejection.code ||
      last.retryable !== rejection.retryable
    ) {
      diagnostics.push({
        batchId: existing.batchId,
        idempotencyKey: existing.idempotencyKey,
        reason,
        receivedAt: at,
        code: rejection.code,
        retryable: rejection.retryable,
      });
    }

    const terminal = rejection.retryable !== true;
    const updated: ResultBatchRecord = {
      ...existing,
      diagnostics: diagnostics.slice(-10),
      rejectedAt: at,
      lastRejectCode: rejection.code,
      lastRejectMessage: rejection.message,
      rejectCount: (existing.rejectCount ?? 0) + 1,
      ...(terminal && existing.ackedAt === undefined
        ? { ackedAt: at, deliveredAt: existing.deliveredAt ?? at }
        : {}),
    };
    await store.put(updated);
    await transaction.done;
    return { batch: updated, changed: true };
  }

  /**
   * Acknowledges matching pending batches for a legacy `collect.result.ack`
   * that only carries task/page/chunk ids (no execution id).
   */
  async acknowledgeByTaskPageChunk(
    taskId: string,
    pageIndex: number,
    chunkIndex: number,
    at: string = new Date().toISOString(),
  ): Promise<ResultBatchRecord[]> {
    const normalizedPage = normalizeChunkIndex(pageIndex);
    const normalizedChunk = normalizeChunkIndex(chunkIndex);
    const pending = (await this.listByTask(taskId)).filter(
      (batch) =>
        batch.pageIndex === normalizedPage &&
        batch.chunkIndex === normalizedChunk &&
        batch.ackedAt === undefined,
    );
    const acknowledged: ResultBatchRecord[] = [];
    for (const batch of pending) {
      const outcome = await this.acknowledge(batch.batchId, at);
      if (outcome.batch !== undefined) {
        acknowledged.push(outcome.batch);
      }
    }
    return acknowledged;
  }

  async listPendingAck(executionId?: string): Promise<ResultBatchRecord[]> {
    const batches =
      executionId === undefined
        ? await this.db.getAll('result_batches')
        : await this.listByExecution(executionId);
    return batches.filter((batch) => batch.ackedAt === undefined);
  }

  /**
   * Deletes only acknowledged batches older than the retention window.
   * Pending/unacknowledged rows are never removed by cleanup.
   */
  async pruneAcked(
    options: { retentionMs?: number; now?: string; before?: string } = {},
  ): Promise<{ deleted: string[] }> {
    const retentionMs = Math.max(0, options.retentionMs ?? DEFAULT_ACKED_BATCH_RETENTION_MS);
    const nowMs =
      options.now !== undefined && Number.isFinite(Date.parse(options.now))
        ? Date.parse(options.now)
        : Date.now();
    const cutoffMs =
      options.before !== undefined && Number.isFinite(Date.parse(options.before))
        ? Date.parse(options.before)
        : nowMs - retentionMs;

    const transaction = this.db.transaction('result_batches', 'readwrite');
    const store = transaction.objectStore('result_batches');
    const all = await store.getAll();
    const deleted: string[] = [];
    for (const batch of all) {
      if (batch.ackedAt === undefined) {
        continue;
      }
      const ackedMs = Date.parse(batch.ackedAt);
      if (!Number.isFinite(ackedMs) || ackedMs > cutoffMs) {
        continue;
      }
      await store.delete(batch.batchId);
      deleted.push(batch.batchId);
    }
    await transaction.done;
    return { deleted };
  }

  async deleteByExecution(executionId: string): Promise<void> {
    const transaction = this.db.transaction('result_batches', 'readwrite');
    const index = transaction.objectStore('result_batches').index('by-execution');
    const keys = await index.getAllKeys(executionId);
    for (const key of keys) {
      await transaction.objectStore('result_batches').delete(key);
    }
    await transaction.done;
  }

  async clear(): Promise<void> {
    await this.db.clear('result_batches');
  }

  async count(): Promise<number> {
    return this.db.count('result_batches');
  }
}
