import { and, asc, desc, eq, type SQL } from 'drizzle-orm';

import type { JsonObject, JsonValue, SocialAccessMethod } from '@product-scout/contracts';

import type { DatabaseClient } from '../client.ts';
import { socialIngestRuns } from '../schema/index.ts';
import { nowIso, parseJson, stringifyJson } from './json.ts';

export type SocialIngestRunKind = 'api' | 'zeeschuimer-import' | 'user-assisted' | 'provider';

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
  sourceId?: string | undefined;
  query?: string | undefined;
  platforms?: string[] | undefined;
  windowFrom?: string | undefined;
  windowTo?: string | undefined;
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
  sourceId?: string | undefined;
  query?: string | undefined;
  platforms: string[];
  windowFrom?: string | undefined;
  windowTo?: string | undefined;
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
    const row = this.db
      .insert(socialIngestRuns)
      .values({
        id: input.id,
        kind: input.kind,
        accessMethod: input.accessMethod,
        provider: input.provider,
        sourceId: input.sourceId ?? null,
        query: input.query ?? null,
        platformsJson: JSON.stringify(input.platforms ?? []),
        windowFrom: input.windowFrom ?? null,
        windowTo: input.windowTo ?? null,
        status: input.status ?? 'pending',
        filePath: input.filePath ?? null,
        fileHash: input.fileHash ?? null,
        warningsJson: JSON.stringify(input.warnings ?? []),
        errorsJson: JSON.stringify(input.errors ?? []),
        costJson: stringifyJson(input.cost ?? {}),
        startedAt: input.startedAt ?? null,
        completedAt: input.completedAt ?? null,
        createdAt: input.createdAt ?? nowIso(),
      })
      .returning()
      .get();

    return toRecord(row);
  }

  update(id: string, input: UpdateSocialIngestRunInput): SocialIngestRunRecord | undefined {
    const set: Partial<typeof socialIngestRuns.$inferInsert> = {
      ...(input.status !== undefined ? { status: input.status } : {}),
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

function toRecord(row: SocialIngestRunRow): SocialIngestRunRecord {
  return {
    id: row.id,
    kind: row.kind as SocialIngestRunKind,
    accessMethod: row.accessMethod as SocialAccessMethod,
    provider: row.provider,
    ...(row.sourceId === null ? {} : { sourceId: row.sourceId }),
    ...(row.query === null ? {} : { query: row.query }),
    platforms: parseJson<string[]>(row.platformsJson, []),
    ...(row.windowFrom === null ? {} : { windowFrom: row.windowFrom }),
    ...(row.windowTo === null ? {} : { windowTo: row.windowTo }),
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
