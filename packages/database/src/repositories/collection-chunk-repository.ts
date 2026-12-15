import { createHash } from 'node:crypto';

import { and, asc, eq, isNull, like, sql } from 'drizzle-orm';

import type { DatabaseClient } from '../client.ts';
import { collectionResultChunks } from '../schema/index.ts';
import { nowIso, parseJson } from './json.ts';

export interface SaveCollectionChunkInput {
  id: string;
  taskId: string;
  pageIndex: number;
  chunkIndex: number;
  payload: unknown;
  hash?: string | undefined;
  createdAt?: string | undefined;
}

export interface CollectionChunkRecord {
  id: string;
  taskId: string;
  pageIndex: number;
  chunkIndex: number;
  payload: unknown;
  hash: string;
  createdAt: string;
  processedAt?: string | undefined;
  attemptCount: number;
  lastError?: string | undefined;
}

export interface SaveCollectionChunkResult {
  record: CollectionChunkRecord;
  /** False when a row already existed for the same chunk identity. */
  inserted: boolean;
}

type CollectionChunkRow = typeof collectionResultChunks.$inferSelect;

/** Stable hash of a raw collection payload, used for audit/diagnostics. */
export function collectionChunkHash(payload: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(payload ?? null))
    .digest('hex');
}

function toRecord(row: CollectionChunkRow): CollectionChunkRecord {
  return {
    id: row.id,
    taskId: row.taskId,
    pageIndex: row.pageIndex,
    chunkIndex: row.chunkIndex,
    payload: parseJson<unknown>(row.payload, null),
    hash: row.hash,
    createdAt: row.createdAt,
    ...(row.processedAt === null ? {} : { processedAt: row.processedAt }),
    attemptCount: row.attemptCount,
    ...(row.lastError === null ? {} : { lastError: row.lastError }),
  };
}

/**
 * Idempotent storage for raw collection result chunks.
 *
 * `save` is insert-or-ignore on `(task_id, page_index, chunk_index)`; callers
 * persist the raw payload before ingestion and call `markProcessed` only after
 * the pipeline succeeds. A crashed run therefore leaves an unprocessed row that
 * can be retried safely.
 */
export class CollectionChunkRepository {
  constructor(private readonly db: DatabaseClient) {}

  save(input: SaveCollectionChunkInput): SaveCollectionChunkResult {
    const createdAt = input.createdAt ?? nowIso();
    const row = this.db
      .insert(collectionResultChunks)
      .values({
        id: input.id,
        taskId: input.taskId,
        pageIndex: input.pageIndex,
        chunkIndex: input.chunkIndex,
        payload: JSON.stringify(input.payload ?? null),
        hash: input.hash ?? collectionChunkHash(input.payload),
        createdAt,
      })
      .onConflictDoNothing()
      .returning()
      .get();

    if (row !== undefined) {
      return { record: toRecord(row), inserted: true };
    }

    const existing = this.find(input.taskId, input.pageIndex, input.chunkIndex);
    if (existing === undefined) {
      throw new Error('collection chunk insert conflicted but no row was found');
    }

    return { record: existing, inserted: false };
  }

  find(taskId: string, pageIndex: number, chunkIndex: number): CollectionChunkRecord | undefined {
    const row = this.db
      .select()
      .from(collectionResultChunks)
      .where(
        and(
          eq(collectionResultChunks.taskId, taskId),
          eq(collectionResultChunks.pageIndex, pageIndex),
          eq(collectionResultChunks.chunkIndex, chunkIndex),
        ),
      )
      .get();

    return row === undefined ? undefined : toRecord(row);
  }

  isProcessed(taskId: string, pageIndex: number, chunkIndex: number): boolean {
    return this.find(taskId, pageIndex, chunkIndex)?.processedAt !== undefined;
  }

  markProcessed(
    taskId: string,
    pageIndex: number,
    chunkIndex: number,
    processedAt = nowIso(),
  ): boolean {
    const row = this.db
      .update(collectionResultChunks)
      .set({ processedAt, attemptCount: 0, lastError: null })
      .where(
        and(
          eq(collectionResultChunks.taskId, taskId),
          eq(collectionResultChunks.pageIndex, pageIndex),
          eq(collectionResultChunks.chunkIndex, chunkIndex),
        ),
      )
      .returning()
      .get();

    return row !== undefined;
  }

  /** Records an ingestion failure for one chunk without marking it processed. */
  recordFailure(taskId: string, pageIndex: number, chunkIndex: number, message: string): boolean {
    const row = this.db
      .update(collectionResultChunks)
      .set({
        attemptCount: sql`${collectionResultChunks.attemptCount} + 1`,
        lastError: message,
      })
      .where(
        and(
          eq(collectionResultChunks.taskId, taskId),
          eq(collectionResultChunks.pageIndex, pageIndex),
          eq(collectionResultChunks.chunkIndex, chunkIndex),
        ),
      )
      .returning({ id: collectionResultChunks.id })
      .get();

    return row !== undefined;
  }

  listUnprocessed(limit = 100): CollectionChunkRecord[] {
    return this.db
      .select()
      .from(collectionResultChunks)
      .where(isNull(collectionResultChunks.processedAt))
      .orderBy(
        asc(collectionResultChunks.createdAt),
        asc(collectionResultChunks.pageIndex),
        asc(collectionResultChunks.chunkIndex),
      )
      .limit(limit)
      .all()
      .map(toRecord);
  }

  listByTask(taskId: string): CollectionChunkRecord[] {
    return this.db
      .select()
      .from(collectionResultChunks)
      .where(eq(collectionResultChunks.taskId, taskId))
      .orderBy(asc(collectionResultChunks.pageIndex), asc(collectionResultChunks.chunkIndex))
      .all()
      .map(toRecord);
  }

  /** Chunks belonging to one research task; extension task ids use the `taskId::platform` prefix. */
  listByTaskPrefix(taskId: string): CollectionChunkRecord[] {
    return this.db
      .select()
      .from(collectionResultChunks)
      .where(like(collectionResultChunks.taskId, `${taskId}::%`))
      .orderBy(asc(collectionResultChunks.pageIndex), asc(collectionResultChunks.chunkIndex))
      .all()
      .map(toRecord);
  }

  purgeByTask(taskId: string): number {
    return this.db
      .delete(collectionResultChunks)
      .where(eq(collectionResultChunks.taskId, taskId))
      .returning({ id: collectionResultChunks.id })
      .all().length;
  }
}
