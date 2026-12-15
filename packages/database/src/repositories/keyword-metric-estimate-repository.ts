import { eq } from 'drizzle-orm';

import type { KeywordMetricName } from '@product-scout/contracts';

import type { DatabaseClient } from '../client.ts';
import { keywordMetricEstimates } from '../schema/index.ts';
import { nowIso } from './json.ts';

export interface KeywordMetricEstimateRecord {
  id: string;
  keywordId: string;
  platformId?: string | undefined;
  marketId?: string | undefined;
  metric: KeywordMetricName;
  value: number;
  unit?: string | undefined;
  periodStart?: string | undefined;
  periodEnd?: string | undefined;
  observedAt?: string | undefined;
  sourceId: string;
  method: string;
  confidence?: number | undefined;
  evidenceId?: string | undefined;
  createdAt: string;
}

export interface SaveKeywordMetricEstimateInput {
  id: string;
  keywordId: string;
  platformId?: string | undefined;
  marketId?: string | undefined;
  metric: KeywordMetricName;
  value: number;
  unit?: string | undefined;
  periodStart?: string | undefined;
  periodEnd?: string | undefined;
  observedAt?: string | undefined;
  sourceId: string;
  method: string;
  confidence?: number | undefined;
  evidenceId?: string | undefined;
  createdAt?: string | undefined;
}

export interface KeywordMetricWriteResult {
  inserted: number;
  updated: number;
  unchanged: number;
}

type MetricRow = typeof keywordMetricEstimates.$inferSelect;

interface RawMetricRow {
  id: string;
  keyword_id: string;
  platform_id: string | null;
  market_id: string | null;
  metric: string;
  value: number;
  unit: string | null;
  period_start: string | null;
  period_end: string | null;
  observed_at: string | null;
  source_id: string;
  method: string;
  confidence: number | null;
  evidence_id: string | null;
  created_at: string;
}

/**
 * Persistence for sourced keyword metric estimates.
 *
 * `saveMany` is idempotent by estimate id: replaying the same row with the same
 * values reports it as unchanged instead of rewriting it. Evidence rows are
 * created by the caller; this repository only stores the evidence id.
 */
export class KeywordMetricEstimateRepository {
  constructor(
    private readonly db: DatabaseClient,
    private readonly now: () => string = nowIso,
  ) {}

  saveMany(inputs: readonly SaveKeywordMetricEstimateInput[]): KeywordMetricWriteResult {
    const result: KeywordMetricWriteResult = { inserted: 0, updated: 0, unchanged: 0 };
    if (inputs.length === 0) {
      return result;
    }

    this.db.transaction((tx) => {
      for (const input of inputs) {
        const existing = tx
          .select()
          .from(keywordMetricEstimates)
          .where(eq(keywordMetricEstimates.id, input.id))
          .get();
        const values = toValues(input, input.createdAt ?? existing?.createdAt ?? this.now());

        if (existing === undefined) {
          tx.insert(keywordMetricEstimates).values(values).run();
          result.inserted += 1;
          continue;
        }

        if (sameValues(existing, values)) {
          result.unchanged += 1;
          continue;
        }

        tx.update(keywordMetricEstimates)
          .set(values)
          .where(eq(keywordMetricEstimates.id, input.id))
          .run();
        result.updated += 1;
      }
    });

    return result;
  }

  /** Keyword estimates, newest observation or period first. */
  listByKeyword(keywordId: string, limit = 50): KeywordMetricEstimateRecord[] {
    return this.db.$client
      .prepare(
        `SELECT * FROM keyword_metric_estimates
          WHERE keyword_id = ?
          ORDER BY COALESCE(observed_at, period_end, period_start, created_at) DESC,
                   created_at DESC,
                   id ASC
          LIMIT ?`,
      )
      .all(keywordId, Math.max(1, limit))
      .map((row) => toRecordFromRaw(row as RawMetricRow));
  }

  /**
   * Latest estimate per `(keywordId, metric)` for the supplied keywords.
   *
   * Returning one row per metric lets callers read search volume and trend
   * index independently without inventing a value for a metric that was never
   * recorded.
   */
  latestByKeywordIds(keywordIds: readonly string[]): KeywordMetricEstimateRecord[] {
    const ids = [...new Set(keywordIds.filter((id) => id.trim().length > 0))];
    if (ids.length === 0) {
      return [];
    }

    const placeholders = ids.map(() => '?').join(', ');
    return this.db.$client
      .prepare(
        `SELECT * FROM keyword_metric_estimates e
          WHERE e.keyword_id IN (${placeholders})
            AND e.id = (
              SELECT e2.id FROM keyword_metric_estimates e2
               WHERE e2.keyword_id = e.keyword_id AND e2.metric = e.metric
               ORDER BY COALESCE(e2.observed_at, e2.period_end, e2.period_start, e2.created_at) DESC,
                        e2.created_at DESC,
                        e2.id DESC
               LIMIT 1
            )
          ORDER BY e.keyword_id ASC, e.metric ASC`,
      )
      .all(...ids)
      .map((row) => toRecordFromRaw(row as RawMetricRow));
  }
}

function toValues(input: SaveKeywordMetricEstimateInput, createdAt: string) {
  return {
    id: input.id,
    keywordId: input.keywordId,
    platformId: input.platformId ?? null,
    marketId: input.marketId ?? null,
    metric: input.metric,
    value: input.value,
    unit: input.unit ?? null,
    periodStart: input.periodStart ?? null,
    periodEnd: input.periodEnd ?? null,
    observedAt: input.observedAt ?? null,
    sourceId: input.sourceId,
    method: input.method,
    confidence: input.confidence ?? null,
    evidenceId: input.evidenceId ?? null,
    createdAt,
  };
}

function sameValues(existing: MetricRow, values: ReturnType<typeof toValues>): boolean {
  return (
    existing.keywordId === values.keywordId &&
    existing.platformId === values.platformId &&
    existing.marketId === values.marketId &&
    existing.metric === values.metric &&
    existing.value === values.value &&
    existing.unit === values.unit &&
    existing.periodStart === values.periodStart &&
    existing.periodEnd === values.periodEnd &&
    existing.observedAt === values.observedAt &&
    existing.sourceId === values.sourceId &&
    existing.method === values.method &&
    existing.confidence === values.confidence &&
    existing.evidenceId === values.evidenceId &&
    existing.createdAt === values.createdAt
  );
}

function toRecordFromRaw(row: RawMetricRow): KeywordMetricEstimateRecord {
  return {
    id: row.id,
    keywordId: row.keyword_id,
    ...(row.platform_id === null ? {} : { platformId: row.platform_id }),
    ...(row.market_id === null ? {} : { marketId: row.market_id }),
    metric: row.metric as KeywordMetricName,
    value: row.value,
    ...(row.unit === null ? {} : { unit: row.unit }),
    ...(row.period_start === null ? {} : { periodStart: row.period_start }),
    ...(row.period_end === null ? {} : { periodEnd: row.period_end }),
    ...(row.observed_at === null ? {} : { observedAt: row.observed_at }),
    sourceId: row.source_id,
    method: row.method,
    ...(row.confidence === null ? {} : { confidence: row.confidence }),
    ...(row.evidence_id === null ? {} : { evidenceId: row.evidence_id }),
    createdAt: row.created_at,
  };
}
