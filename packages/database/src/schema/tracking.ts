import { index, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const productTrackingSettings = sqliteTable(
  'product_tracking_settings',
  {
    productId: text('product_id').primaryKey(),
    cadence: text('cadence').notNull().default('manual'),
    primaryListingId: text('primary_listing_id'),
    startedAt: text('started_at'),
    lastRefreshAt: text('last_refresh_at'),
    nextRefreshAt: text('next_refresh_at'),
    lastRefreshStatus: text('last_refresh_status'),
    lastRefreshError: text('last_refresh_error'),
    lastRefreshTaskId: text('last_refresh_task_id'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('idx_product_tracking_next_refresh').on(table.nextRefreshAt)],
);
