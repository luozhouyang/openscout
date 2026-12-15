import { index, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const discoveryRuns = sqliteTable(
  'discovery_runs',
  {
    id: text('id').primaryKey(),
    discoveredAt: text('discovered_at').notNull(),
    scopeJson: text('scope_json').notNull(),
    statsJson: text('stats_json').notNull(),
    warningsJson: text('warnings_json').notNull(),
    nicheIdsJson: text('niche_ids_json').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('idx_discovery_runs_discovered_at').on(table.discoveredAt)],
);
