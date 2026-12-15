import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

/**
 * Raw collection result chunks retained for audit and replay protection.
 *
 * A chunk is identified by `(task_id, page_index, chunk_index)`. Rows are
 * written before the pipeline runs and `processed_at` is set once ingestion
 * succeeds, so a crashed run can be retried without creating a new chunk row.
 */
export const collectionResultChunks = sqliteTable(
  'collection_result_chunks',
  {
    id: text('id').primaryKey(),
    taskId: text('task_id').notNull(),
    pageIndex: integer('page_index').notNull().default(0),
    chunkIndex: integer('chunk_index').notNull().default(0),
    payload: text('payload').notNull(),
    hash: text('hash').notNull(),
    createdAt: text('created_at').notNull(),
    processedAt: text('processed_at'),
    attemptCount: integer('attempt_count').notNull().default(0),
    lastError: text('last_error'),
  },
  (table) => [
    uniqueIndex('ux_collection_result_chunks_task_page_chunk').on(
      table.taskId,
      table.pageIndex,
      table.chunkIndex,
    ),
    index('idx_collection_result_chunks_task').on(table.taskId),
    index('idx_collection_result_chunks_created_at').on(table.createdAt),
  ],
);
