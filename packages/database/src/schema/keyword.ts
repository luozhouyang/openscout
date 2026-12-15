import { index, integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/**
 * One observed search-results page for a keyword.
 *
 * Snapshots are evidence-backed: the page-level evidence id lives here and a
 * result row may carry its own narrower evidence id. Results are written in the
 * same transaction as their snapshot so a stored snapshot is never partial.
 */
export const keywordSerpSnapshots = sqliteTable(
  'keyword_serp_snapshots',
  {
    id: text('id').primaryKey(),
    keywordId: text('keyword_id').notNull(),
    platformId: text('platform_id').notNull(),
    marketId: text('market_id'),
    queryText: text('query_text').notNull(),
    observedAt: text('observed_at').notNull(),
    sourceTaskId: text('source_task_id'),
    pageIndex: integer('page_index'),
    evidenceId: text('evidence_id'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_keyword_serp_snapshots_keyword_platform_time').on(
      table.keywordId,
      table.platformId,
      table.observedAt,
    ),
    index('idx_keyword_serp_snapshots_task').on(table.sourceTaskId),
  ],
);

/**
 * One position on a keyword search-results page.
 *
 * `listingId` is absent when the listing was not persisted locally; the result
 * still records the platform external id so rank history is never dropped.
 */
export const keywordSerpResults = sqliteTable(
  'keyword_serp_results',
  {
    id: text('id').primaryKey(),
    snapshotId: text('snapshot_id').notNull(),
    position: integer('position').notNull(),
    page: integer('page'),
    resultType: text('result_type').notNull().default('unknown'),
    listingId: text('listing_id'),
    platform: text('platform').notNull(),
    listingExternalId: text('listing_external_id').notNull(),
    title: text('title'),
    url: text('url'),
    price: real('price'),
    currency: text('currency'),
    rating: real('rating'),
    reviewCount: integer('review_count'),
    evidenceId: text('evidence_id'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_keyword_serp_results_snapshot_position').on(table.snapshotId, table.position),
    index('idx_keyword_serp_results_listing').on(table.listingId),
    index('idx_keyword_serp_results_platform_external').on(table.platform, table.listingExternalId),
  ],
);

/**
 * A sourced estimate for one keyword metric.
 *
 * Values are never derived here; `sourceId` and `method` record where the
 * estimate came from and `confidence`/`evidenceId` stay nullable.
 */
export const keywordMetricEstimates = sqliteTable(
  'keyword_metric_estimates',
  {
    id: text('id').primaryKey(),
    keywordId: text('keyword_id').notNull(),
    platformId: text('platform_id'),
    marketId: text('market_id'),
    metric: text('metric').notNull(),
    value: real('value').notNull(),
    unit: text('unit'),
    periodStart: text('period_start'),
    periodEnd: text('period_end'),
    observedAt: text('observed_at'),
    sourceId: text('source_id').notNull(),
    method: text('method').notNull(),
    confidence: real('confidence'),
    evidenceId: text('evidence_id'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_keyword_metric_estimates_keyword_metric_period').on(
      table.keywordId,
      table.metric,
      table.periodStart,
    ),
    index('idx_keyword_metric_estimates_source').on(table.sourceId),
  ],
);
