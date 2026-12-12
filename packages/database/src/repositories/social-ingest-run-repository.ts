import { and, asc, desc, eq, type SQL } from 'drizzle-orm';

import type { JsonObject, JsonValue, SocialAccessMethod } from '@product-scout/contracts';

import type { DatabaseClient } from '../client.ts';
import { socialIngestRuns } from '../schema/index.ts';
import { nowIso, parseJson, stringifyJson } from './json.ts';

export type SocialIngestRunKind = 'api' | 'user-assisted' | 'provider';

/** Capture runs are started by a task or streamed from a browsing session. */
export type SocialCaptureRunMode = 'task' | 'session';

/** Upper bound for the idempotency batch ids carried on a run. */
const SOCIAL_INGEST_RUN_BATCH_ID_LIMIT = 1000;

/**
 * Upper bound for the post ids carried on a run. A session can observe more
 * posts than a run should ever serialize; only the newest ids are kept so a
 * later update still reflects the tail of the capture.
 */
export const SOCIAL_INGEST_RUN_POST_ID_LIMIT = 5000;

export type SocialIngestRunStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'partial'
  | 'failed'
  | 'cancelled';

export type SocialIngestRunTerminalStatus = Extract<
  SocialIngestRunStatus,
  'completed' | 'partial' | 'failed' | 'cancelled'
>;

export interface CreateSocialIngestRunInput {
  id: string;
  kind: SocialIngestRunKind;
  accessMethod: SocialAccessMethod;
  provider: string;
  mode?: SocialCaptureRunMode | undefined;
  target?: JsonObject | undefined;
  subject?: JsonObject | undefined;
  adapterVersion?: string | undefined;
  extensionVersion?: string | undefined;
  postCount?: number | undefined;
  commentCount?: number | undefined;
  postIds?: string[] | undefined;
  batchIds?: string[] | undefined;
  sourceId?: string | undefined;
  query?: string | undefined;
  platforms?: string[] | undefined;
  windowFrom?: string | undefined;
  windowTo?: string | undefined;
  /** Whether the caller explicitly declared the observation window; defaults to false. */
  windowDeclared?: boolean | undefined;
  /** Defaults to `pending`; callers normally move it to `running` next. */
  status?: SocialIngestRunStatus | undefined;
  filePath?: string | undefined;
  fileHash?: string | undefined;
  warnings?: JsonValue[] | undefined;
  errors?: JsonValue[] | undefined;
  cost?: JsonObject | undefined;
  startedAt?: string | undefined;
  completedAt?: string | undefined;
  createdAt?: string | undefined;
}

export interface UpdateSocialIngestRunInput {
  status?: SocialIngestRunStatus | undefined;
  mode?: SocialCaptureRunMode | undefined;
  target?: JsonObject | undefined;
  subject?: JsonObject | undefined;
  adapterVersion?: string | undefined;
  extensionVersion?: string | undefined;
  postCount?: number | undefined;
  commentCount?: number | undefined;
  postIds?: string[] | undefined;
  batchIds?: string[] | undefined;
  /** Activity window lower bound; undefined leaves the stored value unchanged. */
  windowFrom?: string | undefined;
  /** Activity window upper bound; undefined leaves the stored value unchanged. */
  windowTo?: string | undefined;
  windowDeclared?: boolean | undefined;
  recordCount?: number | undefined;
  importedCount?: number | undefined;
  updatedCount?: number | undefined;
  skippedCount?: number | undefined;
  errorCount?: number | undefined;
  warnings?: JsonValue[] | undefined;
  errors?: JsonValue[] | undefined;
  cost?: JsonObject | undefined;
  startedAt?: string | null | undefined;
  completedAt?: string | null | undefined;
}

export interface CompleteSocialIngestRunInput {
  status: SocialIngestRunTerminalStatus;
  completedAt?: string | undefined;
  recordCount?: number | undefined;
  importedCount?: number | undefined;
  updatedCount?: number | undefined;
  skippedCount?: number | undefined;
  errorCount?: number | undefined;
  warnings?: JsonValue[] | undefined;
  errors?: JsonValue[] | undefined;
  cost?: JsonObject | undefined;
}

export interface ListSocialIngestRunsInput {
  status?: SocialIngestRunStatus | undefined;
  provider?: string | undefined;
  kind?: SocialIngestRunKind | undefined;
  sourceId?: string | undefined;
  limit?: number | undefined;
}

export interface SocialIngestRunRecord {
  id: string;
  kind: SocialIngestRunKind;
  accessMethod: SocialAccessMethod;
  provider: string;
  mode?: SocialCaptureRunMode | undefined;
  target?: JsonObject | undefined;
  subject?: JsonObject | undefined;
  adapterVersion?: string | undefined;
  extensionVersion?: string | undefined;
  postCount: number;
  commentCount: number;
  postIds: string[];
  batchIds: string[];
  sourceId?: string | undefined;
  query?: string | undefined;
  platforms: string[];
  windowFrom?: string | undefined;
  windowTo?: string | undefined;
  windowDeclared: boolean;
  status: SocialIngestRunStatus;
  filePath?: string | undefined;
  fileHash?: string | undefined;
  recordCount: number;
  importedCount: number;
  updatedCount: number;
  skippedCount: number;
  errorCount: number;
  cost: JsonObject;
  warnings: JsonValue[];
  errors: JsonValue[];
  startedAt?: string | undefined;
  completedAt?: string | undefined;
  createdAt: string;
}

type SocialIngestRunRow = typeof socialIngestRuns.$inferSelect;

/**
 * Persistence for social ingest runs.
 *
 * Counters default to 0 at insert through the schema; they are only changed
 * when a caller reports them, so a run never claims zero imports for a stage
 * that has not finished. Ordering is newest created first, id ascending.
 */
export class SocialIngestRunRepository {
  constructor(private readonly db: DatabaseClient) {}

  create(input: CreateSocialIngestRunInput): SocialIngestRunRecord {
    const row = this.db.insert(socialIngestRuns).values(toValues(input)).returning().get();
    return toRecord(row);
  }

  update(id: string, input: UpdateSocialIngestRunInput): SocialIngestRunRecord | undefined {
    const set: Partial<typeof socialIngestRuns.$inferInsert> = {
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(input.mode !== undefined ? { mode: input.mode } : {}),
      ...(input.target !== undefined ? { targetJson: stringifyJson(input.target) } : {}),
      ...(input.subject !== undefined ? { subjectJson: stringifyJson(input.subject) } : {}),
      ...(input.adapterVersion !== undefined ? { adapterVersion: input.adapterVersion } : {}),
      ...(input.extensionVersion !== undefined ? { extensionVersion: input.extensionVersion } : {}),
      ...(input.postCount !== undefined ? { postCount: input.postCount } : {}),
      ...(input.commentCount !== undefined ? { commentCount: input.commentCount } : {}),
      ...(input.postIds !== undefined
        ? { postIdsJson: JSON.stringify(boundPostIds(input.postIds)) }
        : {}),
      ...(input.batchIds !== undefined
        ? { batchIdsJson: JSON.stringify(boundBatchIds(input.batchIds)) }
        : {}),
      ...(input.windowFrom !== undefined ? { windowFrom: input.windowFrom } : {}),
      ...(input.windowTo !== undefined ? { windowTo: input.windowTo } : {}),
      ...(input.windowDeclared !== undefined
        ? { windowDeclared: input.windowDeclared ? 1 : 0 }
        : {}),
      ...(input.recordCount !== undefined ? { recordCount: input.recordCount } : {}),
      ...(input.importedCount !== undefined ? { importedCount: input.importedCount } : {}),
      ...(input.updatedCount !== undefined ? { updatedCount: input.updatedCount } : {}),
      ...(input.skippedCount !== undefined ? { skippedCount: input.skippedCount } : {}),
      ...(input.errorCount !== undefined ? { errorCount: input.errorCount } : {}),
      ...(input.warnings !== undefined ? { warningsJson: JSON.stringify(input.warnings) } : {}),
      ...(input.errors !== undefined ? { errorsJson: JSON.stringify(input.errors) } : {}),
      ...(input.cost !== undefined ? { costJson: stringifyJson(input.cost) } : {}),
      ...(input.startedAt !== undefined ? { startedAt: input.startedAt } : {}),
      ...(input.completedAt !== undefined ? { completedAt: input.completedAt } : {}),
    };

    if (Object.keys(set).length === 0) {
      return this.findById(id);
    }

    const result = this.db
      .update(socialIngestRuns)
      .set(set)
      .where(eq(socialIngestRuns.id, id))
      .run();

    return result.changes > 0 ? this.findById(id) : undefined;
  }

  /** Marks a run terminal, defaulting the completion timestamp to now. */
  complete(id: string, input: CompleteSocialIngestRunInput): SocialIngestRunRecord | undefined {
    return this.update(id, {
      status: input.status,
      completedAt: input.completedAt ?? nowIso(),
      ...(input.recordCount !== undefined ? { recordCount: input.recordCount } : {}),
      ...(input.importedCount !== undefined ? { importedCount: input.importedCount } : {}),
      ...(input.updatedCount !== undefined ? { updatedCount: input.updatedCount } : {}),
      ...(input.skippedCount !== undefined ? { skippedCount: input.skippedCount } : {}),
      ...(input.errorCount !== undefined ? { errorCount: input.errorCount } : {}),
      ...(input.warnings !== undefined ? { warnings: input.warnings } : {}),
      ...(input.errors !== undefined ? { errors: input.errors } : {}),
      ...(input.cost !== undefined ? { cost: input.cost } : {}),
    });
  }

  findById(id: string): SocialIngestRunRecord | undefined {
    const row = this.db.select().from(socialIngestRuns).where(eq(socialIngestRuns.id, id)).get();
    return row ? toRecord(row) : undefined;
  }

  /** Runs newest created first, then id ascending. */
  list(input: ListSocialIngestRunsInput = {}): SocialIngestRunRecord[] {
    const conditions: SQL[] = [];
    if (input.status !== undefined) {
      conditions.push(eq(socialIngestRuns.status, input.status));
    }
    if (input.provider !== undefined) {
      conditions.push(eq(socialIngestRuns.provider, input.provider));
    }
    if (input.kind !== undefined) {
      conditions.push(eq(socialIngestRuns.kind, input.kind));
    }
    if (input.sourceId !== undefined) {
      conditions.push(eq(socialIngestRuns.sourceId, input.sourceId));
    }

    let statement = this.db.select().from(socialIngestRuns).$dynamic();
    if (conditions.length > 0) {
      statement = statement.where(and(...conditions));
    }
    statement = statement.orderBy(desc(socialIngestRuns.createdAt), asc(socialIngestRuns.id));
    if (input.limit !== undefined) {
      statement = statement.limit(input.limit);
    }
    return statement.all().map(toRecord);
  }
}

function toValues(input: CreateSocialIngestRunInput): typeof socialIngestRuns.$inferInsert {
  return {
    id: input.id,
    kind: input.kind,
    accessMethod: input.accessMethod,
    provider: input.provider,
    mode: input.mode ?? null,
    targetJson: input.target === undefined ? null : stringifyJson(input.target),
    subjectJson: input.subject === undefined ? null : stringifyJson(input.subject),
    adapterVersion: input.adapterVersion ?? null,
    extensionVersion: input.extensionVersion ?? null,
    postCount: input.postCount ?? 0,
    commentCount: input.commentCount ?? 0,
    postIdsJson: JSON.stringify(boundPostIds(input.postIds ?? [])),
    batchIdsJson: JSON.stringify(boundBatchIds(input.batchIds ?? [])),
    sourceId: input.sourceId ?? null,
    query: input.query ?? null,
    platformsJson: JSON.stringify(input.platforms ?? []),
    windowFrom: input.windowFrom ?? null,
    windowTo: input.windowTo ?? null,
    windowDeclared: input.windowDeclared === true ? 1 : 0,
    status: input.status ?? 'pending',
    filePath: input.filePath ?? null,
    fileHash: input.fileHash ?? null,
    warningsJson: JSON.stringify(input.warnings ?? []),
    errorsJson: JSON.stringify(input.errors ?? []),
    costJson: stringifyJson(input.cost ?? {}),
    startedAt: input.startedAt ?? null,
    completedAt: input.completedAt ?? null,
    createdAt: input.createdAt ?? nowIso(),
  };
}

/** Keeps the newest batch ids; a run never stores more than the cap. */
function boundBatchIds(ids: string[]): string[] {
  return ids.length <= SOCIAL_INGEST_RUN_BATCH_ID_LIMIT
    ? ids
    : ids.slice(ids.length - SOCIAL_INGEST_RUN_BATCH_ID_LIMIT);
}

/** Keeps the newest post ids; a run never stores more than the cap. */
function boundPostIds(ids: string[]): string[] {
  return ids.length <= SOCIAL_INGEST_RUN_POST_ID_LIMIT
    ? ids
    : ids.slice(ids.length - SOCIAL_INGEST_RUN_POST_ID_LIMIT);
}

function toRecord(row: SocialIngestRunRow): SocialIngestRunRecord {
  return {
    id: row.id,
    kind: row.kind as SocialIngestRunKind,
    accessMethod: row.accessMethod as SocialAccessMethod,
    provider: row.provider,
    ...(row.mode === null ? {} : { mode: row.mode as SocialCaptureRunMode }),
    ...(row.targetJson === null
      ? {}
      : { target: parseJson<JsonObject | undefined>(row.targetJson, undefined) }),
    ...(row.subjectJson === null
      ? {}
      : { subject: parseJson<JsonObject | undefined>(row.subjectJson, undefined) }),
    ...(row.adapterVersion === null ? {} : { adapterVersion: row.adapterVersion }),
    ...(row.extensionVersion === null ? {} : { extensionVersion: row.extensionVersion }),
    postCount: row.postCount,
    commentCount: row.commentCount,
    postIds: parseJson<string[]>(row.postIdsJson, []),
    batchIds: parseJson<string[]>(row.batchIdsJson, []),
    ...(row.sourceId === null ? {} : { sourceId: row.sourceId }),
    ...(row.query === null ? {} : { query: row.query }),
    platforms: parseJson<string[]>(row.platformsJson, []),
    ...(row.windowFrom === null ? {} : { windowFrom: row.windowFrom }),
    ...(row.windowTo === null ? {} : { windowTo: row.windowTo }),
    windowDeclared: row.windowDeclared !== 0,
    status: row.status as SocialIngestRunStatus,
    ...(row.filePath === null ? {} : { filePath: row.filePath }),
    ...(row.fileHash === null ? {} : { fileHash: row.fileHash }),
    recordCount: row.recordCount,
    importedCount: row.importedCount,
    updatedCount: row.updatedCount,
    skippedCount: row.skippedCount,
    errorCount: row.errorCount,
    cost: parseJson<JsonObject>(row.costJson, {}),
    warnings: parseJson<JsonValue[]>(row.warningsJson, []),
    errors: parseJson<JsonValue[]>(row.errorsJson, []),
    ...(row.startedAt === null ? {} : { startedAt: row.startedAt }),
    ...(row.completedAt === null ? {} : { completedAt: row.completedAt }),
    createdAt: row.createdAt,
  };
}
