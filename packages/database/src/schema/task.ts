import { index, integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const taskJobs = sqliteTable(
  'task_jobs',
  {
    id: text('id').primaryKey(),
    kind: text('kind').notNull(),
    name: text('name').notNull(),
    status: text('status').notNull(),
    payloadJson: text('payload_json').notNull().default('{}'),
    progress: real('progress').notNull().default(0),
    startedAt: text('started_at'),
    completedAt: text('completed_at'),
    lastFailureJson: text('last_failure_json'),
    lastStage: text('last_stage'),
    lastProgressMessage: text('last_progress_message'),
    lastActivityAt: text('last_activity_at'),
    nextAttemptAt: text('next_attempt_at'),
    attemptCount: integer('attempt_count').notNull().default(0),
    leaseOwner: text('lease_owner'),
    leaseExpiresAt: text('lease_expires_at'),
    heartbeatAt: text('heartbeat_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_task_jobs_kind').on(table.kind),
    index('idx_task_jobs_status').on(table.status),
    index('idx_task_jobs_created_at').on(table.createdAt),
    index('idx_task_jobs_kind_status').on(table.kind, table.status),
  ],
);

export const taskJobSteps = sqliteTable(
  'task_job_steps',
  {
    id: text('id').primaryKey(),
    jobId: text('job_id').notNull(),
    name: text('name').notNull(),
    status: text('status').notNull(),
    inputJson: text('input_json'),
    outputJson: text('output_json'),
    startedAt: text('started_at'),
    completedAt: text('completed_at'),
    error: text('error'),
    errorCode: text('error_code'),
    failureJson: text('failure_json'),
    retryCount: integer('retry_count').notNull().default(0),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_task_job_steps_job').on(table.jobId),
    index('idx_task_job_steps_status').on(table.status),
  ],
);

export const taskJobEvents = sqliteTable(
  'task_job_events',
  {
    id: text('id').primaryKey(),
    jobId: text('job_id').notNull(),
    attemptId: text('attempt_id'),
    at: text('at').notNull(),
    level: text('level').notNull(),
    type: text('type').notNull(),
    code: text('code'),
    message: text('message'),
    stage: text('stage'),
    pageIndex: integer('page_index'),
    url: text('url'),
    dataJson: text('data_json').notNull().default('{}'),
  },
  (table) => [
    index('idx_task_job_events_job_at').on(table.jobId, table.at),
    index('idx_task_job_events_type').on(table.type),
  ],
);
