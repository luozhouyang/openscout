import { createHash } from 'node:crypto';

import { and, asc, count, desc, eq, inArray, isNull, type SQL } from 'drizzle-orm';

import type {
  EvidenceSourceType,
  JsonObject,
  Keyword,
  KeywordObservation,
  TrendObservation,
} from '@product-scout/contracts';

import type { DatabaseClient } from '../client.ts';
import { evidence, keywordObservations, keywords, trendObservations } from '../schema/index.ts';
import { nowIso } from './json.ts';

export interface KeywordObservationQuery {
  /** Restrict observations to these keyword ids when supplied. */
  keywordIds?: readonly string[] | undefined;
  limit?: number | undefined;
}

export interface TrendObservationQuery {
  /** Restrict trends to these keyword ids when supplied. */
  keywordIds?: readonly string[] | undefined;
  limit?: number | undefined;
}

export interface RecordKeywordObservationInput {
  id: string;
  keywordId: string;
  observedAt: string;
  searchVolume?: number | undefined;
  trendIndex?: number | undefined;
  sourceId: string;
  evidenceId?: string | undefined;
  createdAt?: string | undefined;
}

export interface RecordTrendObservationInput {
  id: string;
  keywordId: string;
  periodStart: string;
  periodEnd: string;
  value: number;
  sourceId: string;
  evidenceId?: string | undefined;
  createdAt?: string | undefined;
}

export interface TrendEvidenceWrite {
  id: string;
  sourceType: EvidenceSourceType;
  sourceId?: string;
  sourceUrl?: string;
  observedAt?: string;
  collectedAt: string;
  fieldPath?: string;
  rawValue?: string;
  normalizedValue?: string;
  methodology?: string;
  confidence?: number;
  metadata?: JsonObject;
}

export interface KeywordObservationWrite extends RecordKeywordObservationInput {
  evidence: TrendEvidenceWrite;
  evidenceId: string;
}

export interface TrendObservationWrite extends RecordTrendObservationInput {
  evidence: TrendEvidenceWrite;
  evidenceId: string;
}

export interface TrendWriteResult {
  inserted: number;
  updated: number;
  unchanged: number;
}

export interface TrendSourceSummaryRow {
  sourceId: string;
  sourceType?: EvidenceSourceType;
  units: Array<'searchVolume' | 'trendIndex'>;
  keywordCount: number;
  pointCount: number;
  earliestAt?: string;
  latestAt?: string;
}

type KeywordRow = typeof keywords.$inferSelect;
type KeywordObservationRow = typeof keywordObservations.$inferSelect;

interface RawKeywordObservationRow {
  id: string;
  keyword_id: string;
  observed_at: string;
  search_volume: number | null;
  trend_index: number | null;
  source_id: string;
  evidence_id: string | null;
  created_at: string;
}
type TrendObservationRow = typeof trendObservations.$inferSelect;

/**
 * Read access to the persisted keyword, keyword-observation and trend tables.
 *
 * Nothing is derived or defaulted here: a missing `searchVolume`, `trendIndex`,
 * `marketId` or `evidenceId` stays `undefined` so callers can distinguish an
 * absent observation from a measured zero.
 */
export class KeywordRepository {
  constructor(private readonly db: DatabaseClient) {}

  findById(id: string): Keyword | undefined {
    const row = this.db.select().from(keywords).where(eq(keywords.id, id)).get();
    return row ? toKeyword(row) : undefined;
  }

  /**
   * Look up the keyword for `(normalizedTerm, marketId)` without creating it.
   * Uses the same trim/whitespace/lowercase normalization and null-market scope
   * as `ensureKeyword`.
   */
  findByTerm(term: string, marketId?: string): Keyword | undefined {
    const normalizedTerm = normalizeKeywordTerm(term);
    if (normalizedTerm.length === 0) {
      return undefined;
    }
    const market = normalizeMarketId(marketId);
    const marketCondition =
      market === undefined ? isNull(keywords.marketId) : eq(keywords.marketId, market);
    const row = this.db
      .select()
      .from(keywords)
      .where(and(eq(keywords.normalizedTerm, normalizedTerm), marketCondition))
      .orderBy(asc(keywords.id))
      .get();
    return row === undefined ? undefined : toKeyword(row);
  }

  /**
   * Return the keyword for `(normalizedTerm, marketId)`, creating it on first
   * use. The id is derived from the same pair, so a replay returns the row that
   * already exists instead of inserting a duplicate.
   *
   * A missing or blank market is its own scope: SQLite unique indexes treat
   * NULLs as distinct, so the lookup compares `market_id IS NULL` explicitly.
   * The stored `term` keeps the caller's inner spacing (outer space trimmed)
   * while `normalizedTerm` collapses whitespace and lowercases.
   */
  ensureKeyword(term: string, marketId?: string): Keyword {
    const displayTerm = term.trim();
    const normalizedTerm = normalizeKeywordTerm(term);
    if (normalizedTerm.length === 0) {
      throw new Error('keyword term must not be empty');
    }
    const market = normalizeMarketId(marketId);

    const existing = this.findByTerm(term, marketId);
    if (existing !== undefined) {
      return existing;
    }

    const id = `keyword-${createHash('sha256')
      .update(`${normalizedTerm}\u0000${market ?? ''}`)
      .digest('hex')
      .slice(0, 32)}`;
    this.db
      .insert(keywords)
      .values({
        id,
        term: displayTerm,
        normalizedTerm,
        marketId: market ?? null,
        createdAt: nowIso(),
      })
      .onConflictDoNothing()
      .returning()
      .get();

    const created = this.findByTerm(term, marketId);
    if (created === undefined) {
      throw new Error(`keyword ${normalizedTerm} could not be ensured`);
    }
    return created;
  }

  /** Keyword rows by id, ordered by id for deterministic callers. */
  listByIds(ids: readonly string[]): Keyword[] {
    const unique = [...new Set(ids.filter((id) => id.trim().length > 0))];
    if (unique.length === 0) {
      return [];
    }
    return this.db
      .select()
      .from(keywords)
      .where(inArray(keywords.id, unique))
      .orderBy(asc(keywords.id))
      .all()
      .map(toKeyword);
  }

  /**
   * Latest observation per keyword that carries at least one metric value.
   *
   * Observations whose search volume and trend index are both absent are
   * skipped so callers never read a blank row as the latest metric.
   */
  latestObservationsByKeywordIds(
    ids: readonly string[],
    field: 'searchVolume' | 'trendIndex' = 'searchVolume',
  ): KeywordObservation[] {
    const unique = [...new Set(ids.filter((id) => id.trim().length > 0))];
    if (unique.length === 0) {
      return [];
    }
    const column = field === 'searchVolume' ? 'search_volume' : 'trend_index';
    const placeholders = unique.map(() => '?').join(', ');
    return this.db.$client
      .prepare(
        `SELECT * FROM keyword_observations ko
          WHERE ko.keyword_id IN (${placeholders})
            AND ko.${column} IS NOT NULL
            AND ko.id = (
              SELECT ko2.id FROM keyword_observations ko2
               WHERE ko2.keyword_id = ko.keyword_id AND ko2.${column} IS NOT NULL
               ORDER BY ko2.observed_at DESC, ko2.id DESC
               LIMIT 1
            )
          ORDER BY ko.keyword_id ASC`,
      )
      .all(...unique)
      .map((row) => toKeywordObservationFromRaw(row as RawKeywordObservationRow));
  }

  listKeywords(marketId?: string): Keyword[] {
    const condition = marketId === undefined ? undefined : eq(keywords.marketId, marketId);
    let statement = this.db.select().from(keywords).$dynamic();
    if (condition !== undefined) {
      statement = statement.where(condition);
    }
    return statement.orderBy(asc(keywords.normalizedTerm), asc(keywords.id)).all().map(toKeyword);
  }

  countKeywords(marketId?: string): number {
    const condition = marketId === undefined ? undefined : eq(keywords.marketId, marketId);
    let statement = this.db.select({ value: count() }).from(keywords).$dynamic();
    if (condition !== undefined) {
      statement = statement.where(condition);
    }
    const row = statement.get();
    return Number(row?.value ?? 0);
  }

  /** Keyword observations, newest `observedAt` first, then id ascending. */
  listObservations(keywordIds?: readonly string[], limit?: number): KeywordObservation[] {
    return this.selectObservations(conditionFor(keywordObservations.keywordId, keywordIds), limit);
  }

  /** Persisted trend points, newest `periodStart` first, then id ascending. */
  listTrends(query: TrendObservationQuery = {}): TrendObservation[] {
    let statement = this.db.select().from(trendObservations).$dynamic();
    const condition = conditionFor(trendObservations.keywordId, query.keywordIds);
    if (condition !== undefined) {
      statement = statement.where(condition);
    }
    statement = statement.orderBy(desc(trendObservations.periodStart), asc(trendObservations.id));
    if (query.limit !== undefined) {
      statement = statement.limit(query.limit);
    }
    return statement.all().map(toTrendObservation);
  }

  /**
   * Idempotently record a keyword observation.
   *
   * A retry with an existing id returns that row. A repeated observation with
   * a new id (same keyword, timestamp, source and evidence) returns the
   * already-persisted row instead of inserting a duplicate.
   */
  recordKeywordObservation(input: RecordKeywordObservationInput): KeywordObservation {
    const existingById = this.db
      .select()
      .from(keywordObservations)
      .where(eq(keywordObservations.id, input.id))
      .get();
    if (existingById !== undefined) {
      return toKeywordObservation(existingById);
    }
    const evidenceCondition =
      input.evidenceId === undefined
        ? isNull(keywordObservations.evidenceId)
        : eq(keywordObservations.evidenceId, input.evidenceId);
    const existingNatural = this.db
      .select()
      .from(keywordObservations)
      .where(
        and(
          eq(keywordObservations.keywordId, input.keywordId),
          eq(keywordObservations.observedAt, input.observedAt),
          eq(keywordObservations.sourceId, input.sourceId),
          evidenceCondition,
        ),
      )
      .orderBy(asc(keywordObservations.id))
      .get();
    if (existingNatural !== undefined) {
      return toKeywordObservation(existingNatural);
    }
    const row = this.db
      .insert(keywordObservations)
      .values({
        id: input.id,
        keywordId: input.keywordId,
        observedAt: input.observedAt,
        searchVolume: input.searchVolume ?? null,
        trendIndex: input.trendIndex ?? null,
        sourceId: input.sourceId,
        evidenceId: input.evidenceId ?? null,
        createdAt: input.createdAt ?? nowIso(),
      })
      .returning()
      .get();
    return toKeywordObservation(row);
  }

  /**
   * Idempotently record a trend observation (same-id retry or duplicate
   * natural key returns the persisted row).
   */
  recordTrendObservation(input: RecordTrendObservationInput): TrendObservation {
    const existingById = this.db
      .select()
      .from(trendObservations)
      .where(eq(trendObservations.id, input.id))
      .get();
    if (existingById !== undefined) {
      return toTrendObservation(existingById);
    }
    const evidenceCondition =
      input.evidenceId === undefined
        ? isNull(trendObservations.evidenceId)
        : eq(trendObservations.evidenceId, input.evidenceId);
    const existingNatural = this.db
      .select()
      .from(trendObservations)
      .where(
        and(
          eq(trendObservations.keywordId, input.keywordId),
          eq(trendObservations.periodStart, input.periodStart),
          eq(trendObservations.periodEnd, input.periodEnd),
          eq(trendObservations.sourceId, input.sourceId),
          evidenceCondition,
        ),
      )
      .orderBy(asc(trendObservations.id))
      .get();
    if (existingNatural !== undefined) {
      return toTrendObservation(existingNatural);
    }
    const row = this.db
      .insert(trendObservations)
      .values({
        id: input.id,
        keywordId: input.keywordId,
        periodStart: input.periodStart,
        periodEnd: input.periodEnd,
        value: input.value,
        sourceId: input.sourceId,
        evidenceId: input.evidenceId ?? null,
        createdAt: input.createdAt ?? nowIso(),
      })
      .returning()
      .get();
    return toTrendObservation(row);
  }

  upsertKeywordObservations(entries: readonly KeywordObservationWrite[]): TrendWriteResult {
    return this.db.transaction((tx) => {
      const result: TrendWriteResult = { inserted: 0, updated: 0, unchanged: 0 };
      for (const entry of entries) {
        tx.insert(evidence)
          .values({
            id: entry.evidence.id,
            sourceType: entry.evidence.sourceType,
            sourceId: entry.evidence.sourceId ?? null,
            sourceUrl: entry.evidence.sourceUrl ?? null,
            observedAt: entry.evidence.observedAt ?? null,
            collectedAt: entry.evidence.collectedAt,
            fieldPath: entry.evidence.fieldPath ?? null,
            rawValue: entry.evidence.rawValue ?? null,
            normalizedValue: entry.evidence.normalizedValue ?? null,
            methodology: entry.evidence.methodology ?? null,
            confidence: entry.evidence.confidence ?? null,
            metadataJson: JSON.stringify(entry.evidence.metadata ?? {}),
          })
          .onConflictDoNothing()
          .run();
        const existing = tx
          .select()
          .from(keywordObservations)
          .where(eq(keywordObservations.id, entry.id))
          .get();
        const next = {
          searchVolume: entry.searchVolume ?? null,
          trendIndex: entry.trendIndex ?? null,
          sourceId: entry.sourceId,
          evidenceId: entry.evidenceId,
        };
        if (existing === undefined) {
          tx.insert(keywordObservations)
            .values({
              id: entry.id,
              keywordId: entry.keywordId,
              observedAt: entry.observedAt,
              ...next,
              createdAt: entry.createdAt ?? nowIso(),
            })
            .run();
          result.inserted += 1;
        } else if (
          existing.searchVolume === next.searchVolume &&
          existing.trendIndex === next.trendIndex &&
          existing.sourceId === next.sourceId &&
          existing.evidenceId === next.evidenceId
        ) {
          result.unchanged += 1;
        } else {
          tx.update(keywordObservations)
            .set(next)
            .where(eq(keywordObservations.id, entry.id))
            .run();
          result.updated += 1;
        }
      }
      return result;
    });
  }

  upsertTrendObservations(entries: readonly TrendObservationWrite[]): TrendWriteResult {
    return this.db.transaction((tx) => {
      const result: TrendWriteResult = { inserted: 0, updated: 0, unchanged: 0 };
      for (const entry of entries) {
        tx.insert(evidence)
          .values({
            id: entry.evidence.id,
            sourceType: entry.evidence.sourceType,
            sourceId: entry.evidence.sourceId ?? null,
            sourceUrl: entry.evidence.sourceUrl ?? null,
            observedAt: entry.evidence.observedAt ?? null,
            collectedAt: entry.evidence.collectedAt,
            fieldPath: entry.evidence.fieldPath ?? null,
            rawValue: entry.evidence.rawValue ?? null,
            normalizedValue: entry.evidence.normalizedValue ?? null,
            methodology: entry.evidence.methodology ?? null,
            confidence: entry.evidence.confidence ?? null,
            metadataJson: JSON.stringify(entry.evidence.metadata ?? {}),
          })
          .onConflictDoNothing()
          .run();
        const existing = tx
          .select()
          .from(trendObservations)
          .where(eq(trendObservations.id, entry.id))
          .get();
        const next = {
          periodStart: entry.periodStart,
          periodEnd: entry.periodEnd,
          value: entry.value,
          sourceId: entry.sourceId,
          evidenceId: entry.evidenceId,
        };
        if (existing === undefined) {
          tx.insert(trendObservations)
            .values({
              id: entry.id,
              keywordId: entry.keywordId,
              ...next,
              createdAt: entry.createdAt ?? nowIso(),
            })
            .run();
          result.inserted += 1;
        } else if (
          existing.periodStart === next.periodStart &&
          existing.periodEnd === next.periodEnd &&
          existing.value === next.value &&
          existing.sourceId === next.sourceId &&
          existing.evidenceId === next.evidenceId
        ) {
          result.unchanged += 1;
        } else {
          tx.update(trendObservations).set(next).where(eq(trendObservations.id, entry.id)).run();
          result.updated += 1;
        }
      }
      return result;
    });
  }

  findEvidenceSourceTypes(ids: readonly string[]): Record<string, EvidenceSourceType> {
    const unique = [...new Set(ids.filter((id) => id.trim().length > 0))];
    if (unique.length === 0) return {};
    const rows = this.db
      .select({ id: evidence.id, sourceType: evidence.sourceType })
      .from(evidence)
      .where(inArray(evidence.id, unique))
      .all();
    return Object.fromEntries(rows.map((row) => [row.id, row.sourceType as EvidenceSourceType]));
  }

  summarizeTrendSources(): TrendSourceSummaryRow[] {
    const summaries = new Map<string, TrendSourceSummaryRow>();
    const observe = (
      sourceId: string,
      sourceType: EvidenceSourceType | undefined,
      unit: 'searchVolume' | 'trendIndex',
      at: string,
    ): void => {
      const existing = summaries.get(sourceId) ?? {
        sourceId,
        ...(sourceType === undefined ? {} : { sourceType }),
        units: [],
        keywordCount: 0,
        pointCount: 0,
      };
      if (!existing.units.includes(unit)) existing.units.push(unit);
      existing.pointCount += 1;
      if (existing.earliestAt === undefined || at < existing.earliestAt) existing.earliestAt = at;
      if (existing.latestAt === undefined || at > existing.latestAt) existing.latestAt = at;
      summaries.set(sourceId, existing);
    };
    const keywordIdsBySource = new Map<string, Set<string>>();
    const addKeyword = (sourceId: string, keywordId: string): void => {
      const set = keywordIdsBySource.get(sourceId) ?? new Set<string>();
      set.add(keywordId);
      keywordIdsBySource.set(sourceId, set);
    };
    const keywordRows = this.db
      .select({
        keywordId: keywordObservations.keywordId,
        observedAt: keywordObservations.observedAt,
        sourceId: keywordObservations.sourceId,
        searchVolume: keywordObservations.searchVolume,
        trendIndex: keywordObservations.trendIndex,
        sourceType: evidence.sourceType,
      })
      .from(keywordObservations)
      .leftJoin(evidence, eq(keywordObservations.evidenceId, evidence.id))
      .all();
    for (const row of keywordRows) {
      const sourceType = row.sourceType as EvidenceSourceType | null;
      if (row.searchVolume !== null) {
        observe(row.sourceId, sourceType ?? undefined, 'searchVolume', row.observedAt);
      }
      if (row.trendIndex !== null) {
        observe(row.sourceId, sourceType ?? undefined, 'trendIndex', row.observedAt);
      }
      addKeyword(row.sourceId, row.keywordId);
    }
    const trendRows = this.db
      .select({
        keywordId: trendObservations.keywordId,
        periodStart: trendObservations.periodStart,
        sourceId: trendObservations.sourceId,
        sourceType: evidence.sourceType,
      })
      .from(trendObservations)
      .leftJoin(evidence, eq(trendObservations.evidenceId, evidence.id))
      .all();
    for (const row of trendRows) {
      observe(
        row.sourceId,
        (row.sourceType as EvidenceSourceType | null) ?? undefined,
        'trendIndex',
        row.periodStart,
      );
      addKeyword(row.sourceId, row.keywordId);
    }
    for (const [sourceId, summary] of summaries) {
      summary.keywordCount = keywordIdsBySource.get(sourceId)?.size ?? 0;
    }
    return [...summaries.values()].sort((a, b) => a.sourceId.localeCompare(b.sourceId));
  }

  private selectObservations(
    condition: SQL | undefined,
    limit: number | undefined,
  ): KeywordObservation[] {
    let statement = this.db.select().from(keywordObservations).$dynamic();
    if (condition !== undefined) {
      statement = statement.where(condition);
    }
    statement = statement.orderBy(
      desc(keywordObservations.observedAt),
      asc(keywordObservations.id),
    );
    if (limit !== undefined) {
      statement = statement.limit(limit);
    }
    return statement.all().map(toKeywordObservation);
  }
}

function normalizeKeywordTerm(term: string): string {
  return term.trim().replace(/\s+/gu, ' ').toLowerCase();
}

function normalizeMarketId(marketId: string | undefined): string | undefined {
  const trimmed = marketId?.trim();
  return trimmed === undefined || trimmed.length === 0 ? undefined : trimmed;
}

function conditionFor(
  column: typeof keywordObservations.keywordId | typeof trendObservations.keywordId,
  keywordIds: readonly string[] | undefined,
): SQL | undefined {
  if (keywordIds === undefined) {
    return undefined;
  }
  const ids = [...new Set(keywordIds.filter((id) => id.trim().length > 0))];
  return ids.length === 0 ? undefined : inArray(column, ids);
}

function toKeyword(row: KeywordRow): Keyword {
  return {
    id: row.id,
    term: row.term,
    normalizedTerm: row.normalizedTerm,
    ...(row.marketId === null ? {} : { marketId: row.marketId }),
  };
}

function toKeywordObservationFromRaw(row: RawKeywordObservationRow): KeywordObservation {
  return {
    id: row.id,
    keywordId: row.keyword_id,
    observedAt: row.observed_at,
    ...(row.search_volume === null ? {} : { searchVolume: row.search_volume }),
    ...(row.trend_index === null ? {} : { trendIndex: row.trend_index }),
    sourceId: row.source_id,
    ...(row.evidence_id === null ? {} : { evidenceId: row.evidence_id }),
  };
}

function toKeywordObservation(row: KeywordObservationRow): KeywordObservation {
  return {
    id: row.id,
    keywordId: row.keywordId,
    observedAt: row.observedAt,
    ...(row.searchVolume === null ? {} : { searchVolume: row.searchVolume }),
    ...(row.trendIndex === null ? {} : { trendIndex: row.trendIndex }),
    sourceId: row.sourceId,
    ...(row.evidenceId === null ? {} : { evidenceId: row.evidenceId }),
  };
}

function toTrendObservation(row: TrendObservationRow): TrendObservation {
  return {
    id: row.id,
    keywordId: row.keywordId,
    periodStart: row.periodStart,
    periodEnd: row.periodEnd,
    value: row.value,
    sourceId: row.sourceId,
    ...(row.evidenceId === null ? {} : { evidenceId: row.evidenceId }),
  };
}
