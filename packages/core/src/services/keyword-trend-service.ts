import { createHash } from 'node:crypto';

import type {
  EvidenceSourceType,
  JsonObject,
  Keyword,
  KeywordObservation,
  TrendConsensus,
  TrendConsensusSignal,
  TrendImportRequest,
  TrendImportResult,
  TrendMarketView,
  TrendObservation,
  TrendSourceDescriptor,
  TrendSourceType,
  TrendWriteCounts,
} from '@product-scout/contracts';
import {
  computeSeasonality,
  seasonalityFailureReason,
  type SeasonalityResult,
} from '@product-scout/intelligence';
import type {
  KeywordObservationWrite,
  TrendEvidenceWrite,
  TrendObservationWrite,
  TrendSourceSummaryRow,
  TrendWriteResult,
} from '@product-scout/database';

import {
  computeTrendConsensus,
  directionFromPoints,
  resolveCommonTimeWindow,
} from './trend-consensus.ts';
import { parseTrendImport, sanitizeSourceUrl } from './trend-import.ts';

export interface KeywordTrendServiceDeps {
  keywords: {
    ensureKeyword(term: string, marketId?: string): Keyword;
    findByTerm(term: string, marketId?: string): Keyword | undefined;
    findById(id: string): Keyword | undefined;
    listKeywords(marketId?: string): Keyword[];
    countKeywords(marketId?: string): number;
    listObservations(keywordIds?: readonly string[], limit?: number): KeywordObservation[];
    listTrends(query?: { keywordIds?: readonly string[]; limit?: number }): TrendObservation[];
    findEvidenceSourceTypes(ids: readonly string[]): Record<string, EvidenceSourceType>;
    upsertKeywordObservations(entries: readonly KeywordObservationWrite[]): TrendWriteResult;
    upsertTrendObservations(entries: readonly TrendObservationWrite[]): TrendWriteResult;
    summarizeTrendSources(): TrendSourceSummaryRow[];
  };
  now?: () => string;
}

export interface KeywordSeriesPoint {
  observedAt: string;
  searchVolume?: number | undefined;
  trendIndex?: number | undefined;
  evidenceId?: string | undefined;
}
export interface TrendSeriesPoint {
  periodStart: string;
  periodEnd: string;
  value: number;
  evidenceId?: string | undefined;
}
export interface KeywordSeriesInput {
  keyword: string;
  marketId?: string | undefined;
  sourceId: string;
  sourceType?: TrendSourceType | undefined;
  sourceUrl?: string | undefined;
  methodology?: string | undefined;
  points: readonly KeywordSeriesPoint[];
}
export interface TrendSeriesInput extends Omit<KeywordSeriesInput, 'points'> {
  points: readonly TrendSeriesPoint[];
}
export interface SeriesWriteResult extends TrendWriteCounts {
  observations: KeywordObservation[];
  trendPoints: TrendObservation[];
  errors: string[];
}
export interface SeasonalityReport {
  status: 'ok' | 'insufficient_data';
  result?: SeasonalityResult;
  warnings: string[];
  evidenceIds: string[];
}
export type SeasonalReport = SeasonalityReport;
export interface TrendAnalysisPoint {
  keywordId: string;
  observedAt: string;
  endAt?: string;
  searchVolume?: number;
  trendIndex?: number;
  sourceId: string;
  sourceType: TrendSourceType;
  evidenceIds: string[];
}
export interface KeywordTrendReadResult {
  keyword?: Keyword;
  observations: KeywordObservation[];
  trendPoints: TrendObservation[];
  sources: Array<{
    sourceId: string;
    sourceType?: TrendSourceType;
    unit: 'searchVolume' | 'trendIndex';
    pointCount: number;
    earliest: string;
    latest: string;
  }>;
  directions: TrendConsensusSignal[];
  consensus: TrendConsensus;
}

const sha = (value: string, length = 32): string =>
  createHash('sha256').update(value).digest('hex').slice(0, length);
const keywordIdFor = (keywordId: string, sourceId: string, observedAt: string): string =>
  `kwo-${sha(`${keywordId}\u0000${sourceId}\u0000${observedAt}`)}`;
const trendIdFor = (keywordId: string, sourceId: string, start: string, end: string): string =>
  `tro-${sha(`${keywordId}\u0000${sourceId}\u0000${start}\u0000${end}`)}`;
const evidenceIdFor = (observationId: string, fieldPath: string, normalizedValue: string): string =>
  `ev-${observationId.slice(4)}-${sha(`${observationId}\u0000${fieldPath}\u0000${normalizedValue}`, 12)}`;
const iso = (value: string): string | undefined => {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
};
const upperMarket = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed.length === 0 ? undefined : trimmed.toUpperCase();
};

interface NormalizedRange {
  fromMs?: number;
  toMs?: number;
  includes(value: string): boolean;
}

interface TimeWindow {
  fromMs: number;
  toMs: number;
}

const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;

/**
 * Parse an optional inclusive range once.
 *
 * Date-only upper bounds are inclusive of the whole UTC day so that
 * `to: '2026-12-31'` matches points observed during that day consistently.
 */
function normalizeRange(from: string | undefined, to: string | undefined): NormalizedRange {
  const fromRaw = from?.trim();
  const parsedFrom = fromRaw === undefined || fromRaw === '' ? undefined : Date.parse(fromRaw);
  const fromMs = parsedFrom !== undefined && Number.isFinite(parsedFrom) ? parsedFrom : undefined;
  const toRaw = to?.trim();
  let parsedTo: number | undefined;
  if (toRaw !== undefined && toRaw !== '') {
    if (DATE_ONLY_PATTERN.test(toRaw)) {
      const dayStart = Date.parse(`${toRaw}T00:00:00.000Z`);
      parsedTo = Number.isFinite(dayStart) ? dayStart + 86_400_000 - 1 : undefined;
    } else {
      parsedTo = Date.parse(toRaw);
    }
  }
  const toMs = parsedTo !== undefined && Number.isFinite(parsedTo) ? parsedTo : undefined;
  return {
    ...(fromMs === undefined ? {} : { fromMs }),
    ...(toMs === undefined ? {} : { toMs }),
    includes(value: string): boolean {
      const timestamp = Date.parse(value);
      return (
        Number.isFinite(timestamp) &&
        (fromMs === undefined || timestamp >= fromMs) &&
        (toMs === undefined || timestamp <= toMs)
      );
    },
  };
}

function intersectWindow(
  window: TimeWindow | undefined,
  range: NormalizedRange,
): TimeWindow | undefined {
  if (window === undefined) return undefined;
  const fromMs = range.fromMs === undefined ? window.fromMs : Math.max(window.fromMs, range.fromMs);
  const toMs = range.toMs === undefined ? window.toMs : Math.min(window.toMs, range.toMs);
  return fromMs <= toMs ? { fromMs, toMs } : undefined;
}

function resolveSpanWindow(
  spans: readonly { earliest: string; latest: string }[],
): TimeWindow | undefined {
  const common = resolveCommonTimeWindow(spans);
  if (common === undefined) return undefined;
  const fromMs = Date.parse(common.from);
  const toMs = Date.parse(common.to);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs > toMs) return undefined;
  return { fromMs, toMs };
}

interface ConsensusSeriesInput {
  sourceId: string;
  sourceType?: TrendSourceType | undefined;
  unit: 'searchVolume' | 'trendIndex';
  points: readonly {
    at: string;
    value: number;
    evidenceIds?: readonly string[] | undefined;
  }[];
}

interface KeywordConsensusResult {
  signals: TrendConsensusSignal[];
  consensus: TrendConsensus;
  coverageMismatch: boolean;
}

function buildKeywordConsensus(input: {
  keywordId: string;
  keyword: string;
  rows: readonly ConsensusSeriesInput[];
  range: NormalizedRange;
}): KeywordConsensusResult {
  const spans = input.rows.map((row) => {
    const dates = row.points.map((point) => point.at).sort();
    return { earliest: dates[0]!, latest: dates.at(-1)! };
  });
  const common = intersectWindow(resolveSpanWindow(spans), input.range);
  const coveredRows: Array<{
    row: ConsensusSeriesInput;
    points: Array<ConsensusSeriesInput['points'][number]>;
    sourceLatest: string;
  }> = [];
  for (const row of input.rows) {
    const sourceLatest = row.points
      .map((point) => point.at)
      .sort()
      .at(-1);
    if (sourceLatest === undefined) continue;
    const points =
      common === undefined
        ? []
        : row.points.filter((point) => {
            const timestamp = Date.parse(point.at);
            return timestamp >= common.fromMs && timestamp <= common.toMs;
          });
    coveredRows.push({ row, points, sourceLatest });
  }
  const coverageMismatch =
    coveredRows.length > 1 &&
    (common === undefined ||
      common.fromMs === common.toMs ||
      coveredRows.some((entry) => entry.points.length < 2));
  const signals: TrendConsensusSignal[] = coveredRows.map(({ row, points, sourceLatest }) => ({
    sourceId: row.sourceId,
    ...(row.sourceType === undefined ? {} : { sourceType: row.sourceType }),
    unit: row.unit,
    direction: directionFromPoints(points.map((point) => ({ at: point.at, value: point.value }))),
    pointCount: points.length,
    latestAt:
      points
        .map((point) => point.at)
        .sort((left, right) => left.localeCompare(right))
        .at(-1) ?? sourceLatest,
    evidenceIds: [
      ...new Set(
        points.flatMap((point) => (point.evidenceIds === undefined ? [] : [...point.evidenceIds])),
      ),
    ],
  }));
  const computed = computeTrendConsensus({
    keywordId: input.keywordId,
    keyword: input.keyword,
    signals,
  });
  if (!coverageMismatch) {
    return { signals, consensus: computed, coverageMismatch };
  }
  const warning = `coverage_mismatch:${input.keywordId}`;
  return {
    signals,
    consensus: {
      ...computed,
      warnings: [...new Set([...computed.warnings, warning])],
    },
    coverageMismatch,
  };
}

export class KeywordTrendService {
  private readonly now: () => string;

  constructor(private readonly deps: KeywordTrendServiceDeps) {
    this.now = deps.now ?? (() => new Date().toISOString());
  }

  private resolveKeyword(keyword: string, marketId?: string): Keyword | undefined {
    return this.deps.keywords.findByTerm(keyword, upperMarket(marketId));
  }

  private evidenceFor(
    observationId: string,
    fieldPath: string,
    sourceId: string,
    sourceType: TrendSourceType,
    observedAt: string | undefined,
    normalizedValue: string,
    rawValue: string | undefined,
    metadata: Record<string, unknown>,
    input: { sourceUrl?: string | undefined; methodology?: string | undefined },
  ): { evidenceId: string; evidence: TrendEvidenceWrite } {
    const evidenceId = evidenceIdFor(observationId, fieldPath, normalizedValue);
    const sourceUrl = sanitizeSourceUrl(input.sourceUrl);
    return {
      evidenceId,
      evidence: {
        id: evidenceId,
        sourceType,
        sourceId,
        ...(sourceUrl === undefined ? {} : { sourceUrl }),
        ...(observedAt === undefined ? {} : { observedAt }),
        collectedAt: this.now(),
        fieldPath,
        ...(rawValue === undefined ? {} : { rawValue }),
        normalizedValue,
        ...(input.methodology === undefined ? {} : { methodology: input.methodology }),
        metadata: JSON.parse(JSON.stringify(metadata)) as JsonObject,
      },
    };
  }

  recordKeywordSeries(input: KeywordSeriesInput): SeriesWriteResult {
    const marketId = upperMarket(input.marketId);
    const keyword = this.deps.keywords.ensureKeyword(input.keyword, marketId);
    const sourceType = input.sourceType ?? 'third_party';
    const entries: KeywordObservationWrite[] = [];
    const errors: string[] = [];
    for (const point of input.points) {
      const observedAt = iso(point.observedAt);
      const searchVolume =
        point.searchVolume !== undefined &&
        Number.isInteger(point.searchVolume) &&
        point.searchVolume >= 0
          ? point.searchVolume
          : undefined;
      const trendIndex =
        point.trendIndex !== undefined && Number.isFinite(point.trendIndex) && point.trendIndex >= 0
          ? point.trendIndex
          : undefined;
      if (observedAt === undefined || (searchVolume === undefined && trendIndex === undefined)) {
        errors.push(`invalid keyword observation point: ${JSON.stringify(point)}`);
        continue;
      }
      const id = keywordIdFor(keyword.id, input.sourceId, observedAt);
      const normalized = JSON.stringify({
        ...(searchVolume === undefined ? {} : { searchVolume }),
        ...(trendIndex === undefined ? {} : { trendIndex }),
      });
      const generated = this.evidenceFor(
        id,
        'keyword_observation',
        input.sourceId,
        sourceType,
        observedAt,
        normalized,
        JSON.stringify(point),
        { keyword: keyword.term, marketId, point },
        {
          ...(input.sourceUrl === undefined ? {} : { sourceUrl: input.sourceUrl }),
          ...(input.methodology === undefined ? {} : { methodology: input.methodology }),
        },
      );
      entries.push({
        id,
        keywordId: keyword.id,
        observedAt,
        ...(searchVolume === undefined ? {} : { searchVolume }),
        ...(trendIndex === undefined ? {} : { trendIndex }),
        sourceId: input.sourceId,
        evidenceId: generated.evidenceId,
        evidence: generated.evidence,
        createdAt: this.now(),
      });
    }
    const result = this.deps.keywords.upsertKeywordObservations(entries);
    return {
      ...result,
      skipped: errors.length,
      observations: this.deps.keywords.listObservations([keyword.id]),
      trendPoints: [],
      errors,
    };
  }

  recordTrendSeries(input: TrendSeriesInput): SeriesWriteResult {
    const marketId = upperMarket(input.marketId);
    const keyword = this.deps.keywords.ensureKeyword(input.keyword, marketId);
    const sourceType = input.sourceType ?? 'third_party';
    const entries: TrendObservationWrite[] = [];
    const errors: string[] = [];
    for (const point of input.points) {
      const periodStart = iso(point.periodStart);
      const periodEnd = iso(point.periodEnd);
      if (
        periodStart === undefined ||
        periodEnd === undefined ||
        periodStart > periodEnd ||
        !Number.isFinite(point.value) ||
        point.value < 0
      ) {
        errors.push(`invalid trend observation point: ${JSON.stringify(point)}`);
        continue;
      }
      const id = trendIdFor(keyword.id, input.sourceId, periodStart, periodEnd);
      const normalized = JSON.stringify({ value: point.value });
      const generated = this.evidenceFor(
        id,
        'trend.value',
        input.sourceId,
        sourceType,
        periodStart,
        normalized,
        JSON.stringify(point),
        { keyword: keyword.term, marketId, point },
        {
          ...(input.sourceUrl === undefined ? {} : { sourceUrl: input.sourceUrl }),
          ...(input.methodology === undefined ? {} : { methodology: input.methodology }),
        },
      );
      entries.push({
        id,
        keywordId: keyword.id,
        periodStart,
        periodEnd,
        value: point.value,
        sourceId: input.sourceId,
        evidenceId: generated.evidenceId,
        evidence: generated.evidence,
        createdAt: this.now(),
      });
    }
    const result = this.deps.keywords.upsertTrendObservations(entries);
    return {
      ...result,
      skipped: errors.length,
      observations: [],
      trendPoints: this.deps.keywords.listTrends({ keywordIds: [keyword.id] }),
      errors,
    };
  }

  importDocument(request: TrendImportRequest): TrendImportResult {
    const parsed = parseTrendImport(request);
    const counts = (): TrendWriteCounts => ({ inserted: 0, updated: 0, unchanged: 0, skipped: 0 });
    const keywordObservations = counts();
    const trendObservations = counts();
    const errors: TrendImportResult['errors'] = [...parsed.errors];
    const warnings = [...parsed.warnings];
    let keywordsCreated = 0;
    for (const series of parsed.series) {
      const marketId = upperMarket(series.marketId);
      if (this.deps.keywords.findByTerm(series.keyword, marketId) === undefined) {
        keywordsCreated += 1;
      }
      const common = {
        keyword: series.keyword,
        ...(marketId === undefined ? {} : { marketId }),
        sourceId: parsed.source.id,
        sourceType: parsed.source.type,
        ...(parsed.source.url === undefined ? {} : { sourceUrl: parsed.source.url }),
        ...(parsed.source.methodology === undefined
          ? {}
          : { methodology: parsed.source.methodology }),
      };
      if (series.kind === 'keyword') {
        const result = this.recordKeywordSeries({
          ...common,
          points: series.points.map((point) => ({
            observedAt: point.observedAt,
            ...(point.searchVolume === undefined ? {} : { searchVolume: point.searchVolume }),
            ...(point.trendIndex === undefined ? {} : { trendIndex: point.trendIndex }),
          })),
        });
        mergeCounts(keywordObservations, result);
        errors.push(...result.errors.map((message) => ({ message })));
      } else {
        const result = this.recordTrendSeries({ ...common, points: series.points });
        mergeCounts(trendObservations, result);
        errors.push(...result.errors.map((message) => ({ message })));
      }
    }
    const accepted =
      keywordObservations.inserted +
      keywordObservations.updated +
      keywordObservations.unchanged +
      trendObservations.inserted +
      trendObservations.updated +
      trendObservations.unchanged;
    if (accepted === 0 && errors.length > 0 && warnings.length === 0) {
      warnings.push('no valid trend points were imported');
    }
    const status: TrendImportResult['status'] =
      accepted === 0 ? 'failed' : errors.length > 0 ? 'partial' : 'ok';
    return {
      status,
      sourceId: parsed.source.id,
      seriesProcessed: parsed.series.length,
      keywordsCreated,
      keywordObservations,
      trendObservations,
      errors,
      warnings,
    };
  }

  getAnalysisSeries(input: {
    keywordIds: readonly string[];
    from?: string | undefined;
    to?: string | undefined;
  }): TrendAnalysisPoint[] {
    const ids = [...new Set(input.keywordIds.filter((id) => id.trim().length > 0))];
    if (ids.length === 0) return [];
    const range = normalizeRange(input.from, input.to);
    const observations = this.deps.keywords
      .listObservations(ids)
      .filter((row) => range.includes(row.observedAt));
    const trends = this.deps.keywords
      .listTrends({ keywordIds: ids })
      .filter((row) => range.includes(row.periodStart));
    const evidenceIds = [
      ...new Set(
        [
          ...observations.map((row) => row.evidenceId),
          ...trends.map((row) => row.evidenceId),
        ].filter((id): id is string => id !== undefined && id.length > 0),
      ),
    ];
    const sourceTypes = this.deps.keywords.findEvidenceSourceTypes(evidenceIds);
    const sourceTypeOf = (evidenceId: string | undefined): TrendSourceType =>
      evidenceId !== undefined && sourceTypes[evidenceId] === 'user_provided'
        ? 'user_provided'
        : 'third_party';
    const points = new Map<string, TrendAnalysisPoint>();
    for (const row of observations) {
      points.set(`${row.keywordId}\u0000${row.sourceId}\u0000${row.observedAt}`, {
        keywordId: row.keywordId,
        observedAt: row.observedAt,
        ...(row.searchVolume === undefined ? {} : { searchVolume: row.searchVolume }),
        ...(row.trendIndex === undefined ? {} : { trendIndex: row.trendIndex }),
        sourceId: row.sourceId,
        sourceType: sourceTypeOf(row.evidenceId),
        evidenceIds: row.evidenceId === undefined ? [] : [row.evidenceId],
      });
    }
    for (const row of trends) {
      const key = `${row.keywordId}\u0000${row.sourceId}\u0000${row.periodStart}`;
      if (points.has(key)) continue;
      points.set(key, {
        keywordId: row.keywordId,
        observedAt: row.periodStart,
        endAt: row.periodEnd,
        trendIndex: row.value,
        sourceId: row.sourceId,
        sourceType: sourceTypeOf(row.evidenceId),
        evidenceIds: row.evidenceId === undefined ? [] : [row.evidenceId],
      });
    }
    return [...points.values()].sort((a, b) => a.observedAt.localeCompare(b.observedAt));
  }

  getKeywordTrends(input: {
    keyword: string;
    marketId?: string | undefined;
    from?: string | undefined;
    to?: string | undefined;
  }): KeywordTrendReadResult {
    const keyword = this.resolveKeyword(input.keyword, input.marketId);
    if (keyword === undefined) {
      return {
        observations: [],
        trendPoints: [],
        sources: [],
        directions: [],
        consensus: computeTrendConsensus({
          keywordId: 'unknown',
          keyword: input.keyword,
          signals: [],
        }),
      };
    }
    const range = normalizeRange(input.from, input.to);
    const observations = this.deps.keywords
      .listObservations([keyword.id])
      .filter((row) => range.includes(row.observedAt));
    const trendPoints = this.deps.keywords
      .listTrends({ keywordIds: [keyword.id] })
      .filter((row) => range.includes(row.periodStart));
    const series = this.getAnalysisSeries({
      keywordIds: [keyword.id],
      ...(input.from === undefined ? {} : { from: input.from }),
      ...(input.to === undefined ? {} : { to: input.to }),
    });
    const groups = new Map<string, TrendAnalysisPoint[]>();
    for (const point of series) {
      const units: Array<'searchVolume' | 'trendIndex'> = [
        ...(point.searchVolume === undefined ? [] : (['searchVolume'] as const)),
        ...(point.trendIndex === undefined ? [] : (['trendIndex'] as const)),
      ];
      for (const unit of units) {
        const key = `${point.sourceId}\u0000${unit}`;
        groups.set(key, [...(groups.get(key) ?? []), point]);
      }
    }
    const consensusRows: ConsensusSeriesInput[] = [];
    const sources: KeywordTrendReadResult['sources'] = [];
    for (const [key, rows] of groups) {
      const [sourceId, unit] = key.split('\u0000') as [string, 'searchVolume' | 'trendIndex'];
      const points = rows.flatMap((row) => {
        const value = unit === 'searchVolume' ? row.searchVolume : row.trendIndex;
        return value === undefined
          ? []
          : [{ at: row.observedAt, value, evidenceIds: row.evidenceIds }];
      });
      if (points.length === 0) continue;
      const sourceType = rows[0]!.sourceType;
      consensusRows.push({ sourceId, sourceType, unit, points });
      const dates = points.map((point) => point.at).sort();
      sources.push({
        sourceId,
        sourceType,
        unit,
        pointCount: points.length,
        earliest: dates[0]!,
        latest: dates.at(-1)!,
      });
    }
    const { signals, consensus } = buildKeywordConsensus({
      keywordId: keyword.id,
      keyword: keyword.term,
      rows: consensusRows,
      range,
    });
    return { keyword, observations, trendPoints, sources, directions: signals, consensus };
  }

  getSeasonality(input: {
    keyword: string;
    marketId?: string | undefined;
    from?: string | undefined;
    to?: string | undefined;
    sourceId?: string | undefined;
  }): SeasonalityReport {
    const keyword = this.resolveKeyword(input.keyword, input.marketId);
    if (keyword === undefined) {
      return {
        status: 'insufficient_data',
        warnings: ['keyword has no persisted observations'],
        evidenceIds: [],
      };
    }
    let series = this.getAnalysisSeries({
      keywordIds: [keyword.id],
      ...(input.from === undefined ? {} : { from: input.from }),
      ...(input.to === undefined ? {} : { to: input.to }),
    });
    const sourceIds = [...new Set(series.map((row) => row.sourceId))];
    if (sourceIds.length > 1 && input.sourceId === undefined) {
      return {
        status: 'insufficient_data',
        warnings: ['seasonality unavailable: mixed_sources'],
        evidenceIds: [],
      };
    }
    if (input.sourceId !== undefined) {
      series = series.filter((row) => row.sourceId === input.sourceId);
    }
    if (series.length === 0) {
      return {
        status: 'insufficient_data',
        warnings: ['keyword has no persisted observations'],
        evidenceIds: [],
      };
    }
    const kinds = new Set(
      series.map((row) => (row.searchVolume !== undefined ? 'searchVolume' : 'trendIndex')),
    );
    if (kinds.size > 1) {
      return {
        status: 'insufficient_data',
        warnings: ['seasonality unavailable: mixed_value_kinds'],
        evidenceIds: [],
      };
    }
    const seasonalInput: Array<{
      observedAt: string;
      value: number;
      kind: 'searchVolume' | 'trendIndex';
      sourceType: TrendSourceType;
      evidenceIds: string[];
    }> = series.flatMap(
      (
        row,
      ): Array<{
        observedAt: string;
        value: number;
        kind: 'searchVolume' | 'trendIndex';
        sourceType: TrendSourceType;
        evidenceIds: string[];
      }> => {
        if (row.searchVolume !== undefined) {
          return [
            {
              observedAt: row.observedAt,
              value: row.searchVolume,
              kind: 'searchVolume' as const,
              sourceType: row.sourceType,
              evidenceIds: row.evidenceIds,
            },
          ];
        }
        if (row.trendIndex === undefined) return [];
        return [
          {
            observedAt: row.observedAt,
            value: row.trendIndex,
            kind: 'trendIndex' as const,
            sourceType: row.sourceType,
            evidenceIds: row.evidenceIds,
          },
        ];
      },
    );
    const result = computeSeasonality(seasonalInput);
    if (result === undefined) {
      const reason = seasonalityFailureReason(seasonalInput) ?? 'insufficient_months';
      return {
        status: 'insufficient_data',
        warnings: [`seasonality unavailable: ${reason}`],
        evidenceIds: [],
      };
    }
    return { status: 'ok', result, warnings: [], evidenceIds: result.evidenceIds };
  }

  getMarketView(input: {
    marketId: string;
    keywordIds?: readonly string[] | undefined;
    from?: string | undefined;
    to?: string | undefined;
    limit?: number | undefined;
  }): TrendMarketView {
    const marketId = upperMarket(input.marketId) ?? input.marketId;
    const keywords = this.deps.keywords.listKeywords(marketId);
    const allowed = new Set(keywords.map((keyword) => keyword.id));
    const keywordIds =
      input.keywordIds === undefined
        ? [...allowed]
        : input.keywordIds.filter((id) => allowed.has(id));
    const warnings: string[] = [];
    if (keywords.length === 0) warnings.push('no keywords tagged with this market');
    const range = normalizeRange(input.from, input.to);
    const seriesRows = this.getAnalysisSeries({
      keywordIds,
      ...(input.from === undefined ? {} : { from: input.from }),
      ...(input.to === undefined ? {} : { to: input.to }),
    });
    const keywordById = new Map(keywords.map((keyword) => [keyword.id, keyword]));
    const grouped = new Map<
      string,
      {
        keywordId: string;
        keyword: string;
        sourceId: string;
        sourceType: TrendSourceType;
        unit: 'searchVolume' | 'trendIndex';
        points: Array<{ at: string; endAt?: string; value: number; evidenceId?: string }>;
      }
    >();
    for (const row of seriesRows) {
      const units: Array<{ unit: 'searchVolume' | 'trendIndex'; value: number }> = [
        ...(row.searchVolume === undefined
          ? []
          : [{ unit: 'searchVolume' as const, value: row.searchVolume }]),
        ...(row.trendIndex === undefined
          ? []
          : [{ unit: 'trendIndex' as const, value: row.trendIndex }]),
      ];
      for (const entry of units) {
        const key = `${row.keywordId}\u0000${row.sourceId}\u0000${entry.unit}`;
        const existing = grouped.get(key) ?? {
          keywordId: row.keywordId,
          keyword: keywordById.get(row.keywordId)?.term ?? row.keywordId,
          sourceId: row.sourceId,
          sourceType: row.sourceType,
          unit: entry.unit,
          points: [],
        };
        existing.points.push({
          at: row.observedAt,
          ...(row.endAt === undefined ? {} : { endAt: row.endAt }),
          value: entry.value,
          ...(row.evidenceIds[0] === undefined ? {} : { evidenceId: row.evidenceIds[0] }),
        });
        grouped.set(key, existing);
      }
    }
    const series = [...grouped.values()].sort(
      (a, b) =>
        a.keyword.localeCompare(b.keyword) ||
        a.sourceId.localeCompare(b.sourceId) ||
        a.unit.localeCompare(b.unit),
    );
    const limited = input.limit === undefined ? series : series.slice(0, input.limit);
    const summary = new Map<
      string,
      {
        sourceId: string;
        sourceType?: TrendSourceType;
        units: Array<'searchVolume' | 'trendIndex'>;
        keywordCount: number;
        pointCount: number;
        earliestAt?: string;
        latestAt?: string;
      }
    >();
    for (const row of limited) {
      const existing = summary.get(row.sourceId) ?? {
        sourceId: row.sourceId,
        sourceType: row.sourceType,
        units: [],
        keywordCount: 0,
        pointCount: 0,
      };
      if (!existing.units.includes(row.unit)) existing.units.push(row.unit);
      existing.pointCount += row.points.length;
      existing.keywordCount = new Set(
        limited.filter((entry) => entry.sourceId === row.sourceId).map((entry) => entry.keywordId),
      ).size;
      for (const point of row.points) {
        if (existing.earliestAt === undefined || point.at < existing.earliestAt) {
          existing.earliestAt = point.at;
        }
        if (existing.latestAt === undefined || point.at > existing.latestAt) {
          existing.latestAt = point.at;
        }
      }
      summary.set(row.sourceId, existing);
    }
    const consensus: TrendConsensus[] = [];
    for (const keyword of keywords) {
      const rows = limited.filter((row) => row.keywordId === keyword.id);
      if (rows.length === 0) continue;
      const result = buildKeywordConsensus({
        keywordId: keyword.id,
        keyword: keyword.term,
        rows: rows.map((row) => ({
          sourceId: row.sourceId,
          sourceType: row.sourceType,
          unit: row.unit,
          points: row.points.map((point) => ({
            at: point.at,
            value: point.value,
            evidenceIds: point.evidenceId === undefined ? [] : [point.evidenceId],
          })),
        })),
        range,
      });
      if (result.coverageMismatch) warnings.push(`coverage_mismatch:${keyword.id}`);
      consensus.push(result.consensus);
    }
    const allPoints = limited.flatMap((row) => row.points);
    return {
      status: limited.length === 0 ? 'insufficient_data' : 'ok',
      marketId,
      series: limited,
      sources: [...summary.values()].sort((a, b) => a.sourceId.localeCompare(b.sourceId)),
      consensus,
      coverage: {
        keywordCount: new Set(limited.map((row) => row.keywordId)).size,
        seriesCount: limited.length,
        pointCount: allPoints.length,
        ...(allPoints.length === 0
          ? {}
          : {
              earliestAt: allPoints.map((point) => point.at).sort()[0]!,
              latestAt: allPoints
                .map((point) => point.at)
                .sort()
                .at(-1)!,
            }),
      },
      warnings: [
        ...new Set([
          ...warnings,
          ...(limited.length === 0
            ? ['no persisted keyword trend data; import JSON/CSV first']
            : []),
        ]),
      ],
    };
  }

  getDiscoveryInput(input: {
    marketId: string;
    from?: string | undefined;
    to?: string | undefined;
  }): {
    keywordObservations: Array<{
      keyword: string;
      observedAt: string;
      value: number;
      evidenceId?: string;
    }>;
    trendObservations: Array<{
      keyword: string;
      observedAt: string;
      value: number;
      evidenceId?: string;
    }>;
    warnings: string[];
  } {
    const marketId = upperMarket(input.marketId) ?? input.marketId;
    const range = normalizeRange(input.from, input.to);
    const keywords = this.deps.keywords.listKeywords(marketId);
    const keywordObservations = keywords.flatMap((keyword) =>
      this.deps.keywords
        .listObservations([keyword.id])
        .filter((row) => range.includes(row.observedAt))
        .flatMap((row) => {
          const value = row.searchVolume ?? row.trendIndex;
          return value === undefined || row.evidenceId === undefined
            ? []
            : [
                {
                  keyword: keyword.term,
                  observedAt: row.observedAt,
                  value,
                  evidenceId: row.evidenceId,
                },
              ];
        }),
    );
    const trendObservations = keywords.flatMap((keyword) =>
      this.deps.keywords
        .listTrends({ keywordIds: [keyword.id] })
        .filter((row) => range.includes(row.periodStart))
        .flatMap((row) =>
          row.evidenceId === undefined
            ? []
            : [
                {
                  keyword: keyword.term,
                  observedAt: row.periodStart,
                  value: row.value,
                  evidenceId: row.evidenceId,
                },
              ],
        ),
    );
    return {
      keywordObservations,
      trendObservations,
      warnings: keywords.length === 0 ? ['no keywords tagged with this market'] : [],
    };
  }

  listSources(): TrendSourceDescriptor[] {
    const descriptors: TrendSourceDescriptor[] = this.deps.keywords
      .summarizeTrendSources()
      .map((row) => ({
        id: row.sourceId,
        label: row.sourceId,
        kind: 'import',
        subjectKinds: ['keyword'],
        capabilities: { search: false, history: true, refresh: false },
        authRequired: false,
        units: row.units,
        status: 'available',
      }));
    if (!descriptors.some((descriptor) => descriptor.id === 'manual')) {
      descriptors.unshift({
        id: 'manual',
        label: 'Manual import',
        kind: 'import',
        subjectKinds: ['keyword'],
        capabilities: { search: false, history: true, refresh: false },
        authRequired: false,
        units: ['searchVolume', 'trendIndex'],
        status: 'available',
      });
    }
    return descriptors;
  }
}

function mergeCounts(target: TrendWriteCounts, source: TrendWriteCounts): void {
  target.inserted += source.inserted;
  target.updated += source.updated;
  target.unchanged += source.unchanged;
  target.skipped += source.skipped;
}
