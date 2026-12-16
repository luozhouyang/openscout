import type { TaskStatus } from '@product-scout/contracts';
import { asc, eq } from 'drizzle-orm';

import type { DatabaseClient } from '../client.ts';
import { taskJobSteps } from '../schema/index.ts';
import { nowIso, parseJson, stringifyJson } from './json.ts';

export interface CreateTaskJobStepInput {
  id: string;
  jobId: string;
  name: string;
  status?: TaskStatus | undefined;
  input?: unknown;
  output?: unknown;
  startedAt?: string | undefined;
  completedAt?: string | undefined;
  error?: string | undefined;
  errorCode?: string | null | undefined;
  failure?: unknown;
  retryCount?: number | undefined;
  createdAt?: string | undefined;
}

export interface UpdateTaskJobStepInput {
  name?: string | undefined;
  status?: TaskStatus | undefined;
  input?: unknown;
  output?: unknown;
  startedAt?: string | undefined;
  completedAt?: string | undefined;
  error?: string | undefined;
  errorCode?: string | null | undefined;
  failure?: unknown;
  retryCount?: number | undefined;
}

export interface TaskJobStepRecord {
  id: string;
  jobId: string;
  name: string;
  status: TaskStatus;
  input?: unknown;
  output?: unknown;
  startedAt?: string | undefined;
  completedAt?: string | undefined;
  error?: string | undefined;
  errorCode?: string | undefined;
  failure?: unknown;
  retryCount: number;
  createdAt: string;
}

type TaskJobStepRow = typeof taskJobSteps.$inferSelect;

function toTaskJobStep(row: TaskJobStepRow): TaskJobStepRecord {
  return {
    id: row.id,
    jobId: row.jobId,
    name: row.name,
    status: row.status as TaskStatus,
    ...(row.inputJson === null ? {} : { input: parseJson<unknown>(row.inputJson, null) }),
    ...(row.outputJson === null ? {} : { output: parseJson<unknown>(row.outputJson, null) }),
    ...(row.startedAt === null ? {} : { startedAt: row.startedAt }),
    ...(row.completedAt === null ? {} : { completedAt: row.completedAt }),
    ...(row.error === null ? {} : { error: row.error }),
    ...(row.errorCode === null ? {} : { errorCode: row.errorCode }),
    ...(row.failureJson === null ? {} : { failure: parseJson<unknown>(row.failureJson, null) }),
    retryCount: row.retryCount,
    createdAt: row.createdAt,
  };
}

function taskJobStepValues(input: CreateTaskJobStepInput) {
  return {
    id: input.id,
    jobId: input.jobId,
    name: input.name,
    status: input.status ?? 'pending',
    inputJson: input.input === undefined ? null : stringifyJson(input.input),
    outputJson: input.output === undefined ? null : stringifyJson(input.output),
    startedAt: input.startedAt ?? null,
    completedAt: input.completedAt ?? null,
    error: input.error ?? null,
    errorCode: input.errorCode ?? null,
    failureJson:
      input.failure === undefined || input.failure === null ? null : stringifyJson(input.failure),
    retryCount: input.retryCount ?? 0,
    createdAt: input.createdAt ?? nowIso(),
  };
}

/** Generic persistence for `task_job_steps` rows keyed by `job_id`. */
export class TaskJobStepRepository {
  constructor(private readonly db: DatabaseClient) {}

  createStep(input: CreateTaskJobStepInput): TaskJobStepRecord {
    const row = this.db.insert(taskJobSteps).values(taskJobStepValues(input)).returning().get();
    return toTaskJobStep(row);
  }

  updateStep(id: string, patch: UpdateTaskJobStepInput): void {
    const set: Record<string, unknown> = {};
    if (patch.name !== undefined) set['name'] = patch.name;
    if (patch.status !== undefined) set['status'] = patch.status;
    if (patch.input !== undefined) set['inputJson'] = stringifyJson(patch.input);
    if (patch.output !== undefined) set['outputJson'] = stringifyJson(patch.output);
    if (patch.startedAt !== undefined) set['startedAt'] = patch.startedAt;
    if (patch.completedAt !== undefined) set['completedAt'] = patch.completedAt;
    if (patch.error !== undefined) set['error'] = patch.error;
    if (patch.errorCode !== undefined) set['errorCode'] = patch.errorCode;
    if (patch.failure !== undefined) {
      set['failureJson'] = patch.failure === null ? null : stringifyJson(patch.failure);
    }
    if (patch.retryCount !== undefined) set['retryCount'] = patch.retryCount;

    if (Object.keys(set).length === 0) {
      return;
    }

    this.db.update(taskJobSteps).set(set).where(eq(taskJobSteps.id, id)).run();
  }

  findStep(id: string): TaskJobStepRecord | undefined {
    const row = this.db.select().from(taskJobSteps).where(eq(taskJobSteps.id, id)).get();
    return row === undefined ? undefined : toTaskJobStep(row);
  }

  listSteps(jobId: string): TaskJobStepRecord[] {
    return this.db
      .select()
      .from(taskJobSteps)
      .where(eq(taskJobSteps.jobId, jobId))
      .orderBy(asc(taskJobSteps.createdAt))
      .all()
      .map(toTaskJobStep);
  }
}
