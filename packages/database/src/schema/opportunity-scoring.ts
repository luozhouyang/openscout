import { index, primaryKey, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const opportunityDimensionAssessments = sqliteTable(
  'opportunity_dimension_assessments',
  {
    opportunityId: text('opportunity_id').notNull(),
    productId: text('product_id').notNull(),
    dimension: text('dimension').notNull(),
    score: real('score').notNull(),
    confidence: real('confidence'),
    evidenceIdsJson: text('evidence_ids_json').notNull().default('[]'),
    method: text('method').notNull(),
    assessedAt: text('assessed_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.opportunityId, table.productId, table.dimension] }),
    index('idx_opp_dim_assessments_product').on(table.productId, table.dimension),
  ],
);
