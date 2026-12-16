import { index, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const researchReports = sqliteTable(
  'research_reports',
  {
    id: text('id').primaryKey(),
    runId: text('run_id'),
    taskId: text('task_id').notNull(),
    opportunityIdsJson: text('opportunity_ids_json').notNull().default('[]'),
    productIdsJson: text('product_ids_json').notNull().default('[]'),
    format: text('format').notNull(),
    filePath: text('file_path').notNull(),
    generatedAt: text('generated_at').notNull(),
    evidenceIdsJson: text('evidence_ids_json').notNull().default('[]'),
    documentJson: text('document_json'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_research_reports_task').on(table.taskId),
    index('idx_research_reports_generated_at').on(table.generatedAt),
  ],
);
