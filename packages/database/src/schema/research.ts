import { index, integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const researchTasks = sqliteTable(
  'research_tasks',
  {
    id: text('id').primaryKey(),
    runId: text('run_id'),
    name: text('name').notNull(),
    status: text('status').notNull(),
    inputJson: text('input_json').notNull().default('{}'),
    platformsJson: text('platforms_json').notNull().default('[]'),
    progress: real('progress').notNull().default(0),
    startedAt: text('started_at'),
    completedAt: text('completed_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_research_tasks_status').on(table.status),
    index('idx_research_tasks_created_at').on(table.createdAt),
  ],
);

export const researchTaskSteps = sqliteTable(
  'research_task_steps',
  {
    id: text('id').primaryKey(),
    taskId: text('task_id').notNull(),
    name: text('name').notNull(),
    status: text('status').notNull(),
    inputJson: text('input_json'),
    outputJson: text('output_json'),
    startedAt: text('started_at'),
    completedAt: text('completed_at'),
    error: text('error'),
    retryCount: integer('retry_count').notNull().default(0),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_research_task_steps_task').on(table.taskId),
    index('idx_research_task_steps_status').on(table.status),
  ],
);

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
