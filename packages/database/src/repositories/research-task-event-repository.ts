import { randomUUID } from 'node:crypto';

import type { CollectionTaskEvent } from '@product-scout/contracts';
import { and, asc, desc, eq, sql } from 'drizzle-orm';

import type { DatabaseClient } from '../client.ts';
import { researchTaskEvents } from '../schema/index.ts';
import { nowIso, parseJson, stringifyJson } from './json.ts';

export const RESEARCH_TASK_EVENT_RETENTION = 200;

export interface AppendResearchTaskEventInput {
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

type ResearchTaskEventRow = typeof researchTaskEvents.$inferSelect;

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
    throw new TypeError('ResearchTaskEventRepository.append received an invalid timestamp');
  }
  return date.toISOString();
}

function toEvent(row: ResearchTaskEventRow): CollectionTaskEvent {
  return {
    id: row.id,
    taskId: row.taskId,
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
 * Append-only persisted timeline for research tasks. Each append also prunes
 * the task's history to the latest 200 rows so the table stays bounded.
 */
export class ResearchTaskEventRepository {
  constructor(private readonly db: DatabaseClient) {}

  append(input: AppendResearchTaskEventInput): CollectionTaskEvent {
    const at = normalizeEventTimestamp(input.at);
    const row = this.db
      .insert(researchTaskEvents)
      .values({
        id: input.id ?? nextEventId(at),
        taskId: input.taskId,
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
   * Returns the latest `limit` events for a task (default 200), ordered
   * chronologically (`at asc, id asc`).
   */
  listByTask(taskId: string, limit = RESEARCH_TASK_EVENT_RETENTION): CollectionTaskEvent[] {
    if (limit <= 0) {
      return [];
    }

    return this.db
      .select()
      .from(researchTaskEvents)
      .where(eq(researchTaskEvents.taskId, taskId))
      .orderBy(desc(researchTaskEvents.at), desc(researchTaskEvents.id))
      .limit(limit)
      .all()
      .reverse()
      .map(toEvent);
  }

  /** Deletes events older than the latest `keep` rows for a task. */
  prune(taskId: string, keep = RESEARCH_TASK_EVENT_RETENTION): number {
    if (keep <= 0) {
      return this.db.delete(researchTaskEvents).where(eq(researchTaskEvents.taskId, taskId)).run()
        .changes;
    }

    const result = this.db.run(sql`
      DELETE FROM research_task_events
      WHERE task_id = ${taskId}
        AND id NOT IN (
          SELECT id FROM research_task_events
          WHERE task_id = ${taskId}
          ORDER BY at DESC, id DESC
          LIMIT ${keep}
        )
    `);

    return Number(result.changes);
  }

  listByTaskDetail(taskId: string, limit = RESEARCH_TASK_EVENT_RETENTION): CollectionTaskEvent[] {
    return this.listByTask(taskId, limit);
  }

  countByTask(taskId: string): number {
    const row = this.db
      .select({ count: sql<number>`count(*)` })
      .from(researchTaskEvents)
      .where(and(eq(researchTaskEvents.taskId, taskId)))
      .get();
    return row?.count ?? 0;
  }

  listByType(
    type: CollectionTaskEvent['type'],
    limit = RESEARCH_TASK_EVENT_RETENTION,
  ): CollectionTaskEvent[] {
    return this.db
      .select()
      .from(researchTaskEvents)
      .where(eq(researchTaskEvents.type, type))
      .orderBy(asc(researchTaskEvents.at), asc(researchTaskEvents.id))
      .limit(limit)
      .all()
      .map(toEvent);
  }
}
