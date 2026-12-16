import { randomUUID } from 'node:crypto';

import type { CollectionTaskEvent } from '@product-scout/contracts';
import { and, asc, desc, eq, sql } from 'drizzle-orm';

import type { DatabaseClient } from '../client.ts';
import { taskJobEvents } from '../schema/index.ts';
import { nowIso, parseJson, stringifyJson } from './json.ts';

export const TASK_JOB_EVENT_RETENTION = 200;
export const RESEARCH_TASK_EVENT_RETENTION = TASK_JOB_EVENT_RETENTION;

export interface AppendTaskJobEventInput {
  /** Optional caller-provided id; defaults to a generated unique id. */
  id?: string | undefined;
  taskId: string;
  attemptId?: string | undefined;
  at?: string | undefined;
  level: CollectionTaskEvent['level'];
  type: CollectionTaskEvent['type'];
  code?: string | undefined;
  message?: string | undefined;
  stage?: string | undefined;
  pageIndex?: number | undefined;
  url?: string | undefined;
  data?: CollectionTaskEvent['data'] | undefined;
}

export type AppendResearchTaskEventInput = AppendTaskJobEventInput;

type TaskJobEventRow = typeof taskJobEvents.$inferSelect;

let eventSequence = 0;

function nextEventId(at: string): string {
  eventSequence += 1;
  return `${at}-${String(eventSequence).padStart(8, '0')}-${randomUUID()}`;
}

function normalizeEventTimestamp(at: string | undefined): string {
  if (at === undefined) {
    return nowIso();
  }
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) {
    throw new TypeError('TaskJobEventRepository.append received an invalid timestamp');
  }
  return date.toISOString();
}

function toEvent(row: TaskJobEventRow): CollectionTaskEvent {
  return {
    id: row.id,
    taskId: row.jobId,
    ...(row.attemptId === null ? {} : { attemptId: row.attemptId }),
    at: row.at,
    level: row.level as CollectionTaskEvent['level'],
    type: row.type as CollectionTaskEvent['type'],
    ...(row.code === null ? {} : { code: row.code }),
    ...(row.message === null ? {} : { message: row.message }),
    ...(row.stage === null ? {} : { stage: row.stage }),
    ...(row.pageIndex === null ? {} : { pageIndex: row.pageIndex }),
    ...(row.url === null ? {} : { url: row.url }),
    data: parseJson<NonNullable<CollectionTaskEvent['data']>>(row.dataJson, {}),
  };
}

/**
 * Append-only persisted timeline over `task_job_events` for any job kind.
 * Each append also prunes the job's history to the latest 200 rows so the
 * table stays bounded. Public method names keep the `taskId` vocabulary while
 * the underlying column is `job_id`.
 */
export class TaskJobEventRepository {
  constructor(private readonly db: DatabaseClient) {}

  append(input: AppendTaskJobEventInput): CollectionTaskEvent {
    const at = normalizeEventTimestamp(input.at);
    const row = this.db
      .insert(taskJobEvents)
      .values({
        id: input.id ?? nextEventId(at),
        jobId: input.taskId,
        attemptId: input.attemptId ?? null,
        at,
        level: input.level,
        type: input.type,
        code: input.code ?? null,
        message: input.message ?? null,
        stage: input.stage ?? null,
        pageIndex: input.pageIndex ?? null,
        url: input.url ?? null,
        dataJson: stringifyJson(input.data ?? {}),
      })
      .returning()
      .get();

    this.prune(input.taskId);
    return toEvent(row);
  }

  /**
   * Returns the latest `limit` events for a job (default 200), ordered
   * chronologically (`at asc, id asc`).
   */
  listByTask(taskId: string, limit = TASK_JOB_EVENT_RETENTION): CollectionTaskEvent[] {
    if (limit <= 0) {
      return [];
    }

    return this.db
      .select()
      .from(taskJobEvents)
      .where(eq(taskJobEvents.jobId, taskId))
      .orderBy(desc(taskJobEvents.at), desc(taskJobEvents.id))
      .limit(limit)
      .all()
      .reverse()
      .map(toEvent);
  }

  /** Deletes events older than the latest `keep` rows for a job. */
  prune(taskId: string, keep = TASK_JOB_EVENT_RETENTION): number {
    if (keep <= 0) {
      return this.db.delete(taskJobEvents).where(eq(taskJobEvents.jobId, taskId)).run().changes;
    }

    const result = this.db.run(sql`
      DELETE FROM task_job_events
      WHERE job_id = ${taskId}
        AND id NOT IN (
          SELECT id FROM task_job_events
          WHERE job_id = ${taskId}
          ORDER BY at DESC, id DESC
          LIMIT ${keep}
        )
    `);

    return Number(result.changes);
  }

  listByTaskDetail(taskId: string, limit = TASK_JOB_EVENT_RETENTION): CollectionTaskEvent[] {
    return this.listByTask(taskId, limit);
  }

  countByTask(taskId: string): number {
    const row = this.db
      .select({ count: sql<number>`count(*)` })
      .from(taskJobEvents)
      .where(and(eq(taskJobEvents.jobId, taskId)))
      .get();
    return row?.count ?? 0;
  }

  listByType(
    type: CollectionTaskEvent['type'],
    limit = TASK_JOB_EVENT_RETENTION,
  ): CollectionTaskEvent[] {
    return this.db
      .select()
      .from(taskJobEvents)
      .where(eq(taskJobEvents.type, type))
      .orderBy(asc(taskJobEvents.at), asc(taskJobEvents.id))
      .limit(limit)
      .all()
      .map(toEvent);
  }
}

/** Backward-compatible alias; new code should use TaskJobEventRepository. */
export { TaskJobEventRepository as ResearchTaskEventRepository };
