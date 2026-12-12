import { and, desc, eq, inArray } from 'drizzle-orm';

import type { Evidence, JsonObject } from '@product-scout/contracts';

import type { DatabaseClient, DatabaseExecutor } from '../client.ts';
import { evidence } from '../schema/index.ts';
import { parseJson, stringifyJson } from './json.ts';

export interface EvidenceInput {
  id: string;
  sourceType: Evidence['sourceType'];
  sourceId?: string | undefined;
  sourceUrl?: string | undefined;
  observedAt?: string | undefined;
  collectedAt: string;
  fieldPath?: string | undefined;
  rawValue?: string | undefined;
  normalizedValue?: string | undefined;
  methodology?: string | undefined;
  confidence?: number | undefined;
  metadata?: JsonObject | undefined;
}

type EvidenceRow = typeof evidence.$inferSelect;

export class EvidenceRepository {
  constructor(private readonly db: DatabaseClient) {}

  insert(input: EvidenceInput): Evidence {
    const row = this.db.insert(evidence).values(toValues(input)).returning().get();
    return toEvidence(row);
  }

  /**
   * Insert a batch of evidence rows in one statement, deduplicated by id.
   *
   * Pass `executor` to join the caller's transaction so post, metric and
   * evidence rows commit or roll back together. Existing ids are skipped and
   * only inserted rows are returned, in input order.
   */
  insertMany(inputs: readonly EvidenceInput[], executor: DatabaseExecutor = this.db): Evidence[] {
    const unique = uniqueByKey(inputs, (input) => input.id);
    if (unique.length === 0) {
      return [];
    }

    const rows = executor
      .insert(evidence)
      .values(unique.map(toValues))
      .onConflictDoNothing()
      .returning()
      .all();

    const byId = new Map(rows.map((row) => [row.id, row]));
    return unique
      .map((input) => byId.get(input.id))
      .filter((row): row is EvidenceRow => row !== undefined)
      .map(toEvidence);
  }

  findById(id: string): Evidence | undefined {
    const row = this.db.select().from(evidence).where(eq(evidence.id, id)).get();
    return row ? toEvidence(row) : undefined;
  }

  findByIds(ids: string[]): Evidence[] {
    if (ids.length === 0) {
      return [];
    }
    return this.db.select().from(evidence).where(inArray(evidence.id, ids)).all().map(toEvidence);
  }

  listBySource(sourceType: string, sourceId: string): Evidence[] {
    return this.db
      .select()
      .from(evidence)
      .where(and(eq(evidence.sourceType, sourceType), eq(evidence.sourceId, sourceId)))
      .orderBy(desc(evidence.collectedAt))
      .all()
      .map(toEvidence);
  }
}

function toValues(input: EvidenceInput) {
  return {
    id: input.id,
    sourceType: input.sourceType,
    sourceId: input.sourceId ?? null,
    sourceUrl: input.sourceUrl ?? null,
    observedAt: input.observedAt ?? null,
    collectedAt: input.collectedAt,
    fieldPath: input.fieldPath ?? null,
    rawValue: input.rawValue ?? null,
    normalizedValue: input.normalizedValue ?? null,
    methodology: input.methodology ?? null,
    confidence: input.confidence ?? null,
    metadataJson: stringifyJson(input.metadata ?? {}),
  };
}

function uniqueByKey<T>(items: readonly T[], key: (item: T) => string): T[] {
  const byKey = new Map<string, T>();
  for (const item of items) {
    byKey.set(key(item), item);
  }
  return [...byKey.values()];
}

function toEvidence(row: EvidenceRow): Evidence {
  return {
    id: row.id,
    sourceType: row.sourceType as Evidence['sourceType'],
    sourceId: row.sourceId ?? undefined,
    sourceUrl: row.sourceUrl ?? undefined,
    observedAt: row.observedAt ?? undefined,
    collectedAt: row.collectedAt,
    fieldPath: row.fieldPath ?? undefined,
    rawValue: row.rawValue ?? undefined,
    normalizedValue: row.normalizedValue ?? undefined,
    methodology: row.methodology ?? undefined,
    confidence: row.confidence ?? undefined,
    metadata: parseJson<JsonObject>(row.metadataJson, {}),
  };
}
