import type { Keyword, KeywordObservation, TrendObservation } from '@product-scout/contracts';
import {
  computeSeasonality,
  seasonalityFailureReason,
  type SeasonalityResult,
} from '@product-scout/intelligence';

import type {
  RecordKeywordObservationInput,
  RecordTrendObservationInput,
} from '@product-scout/database';

export interface KeywordTrendServiceDeps {
  keywords: {
    ensureKeyword(term: string, marketId?: string): Keyword;
    findById(id: string): Keyword | undefined;
    listKeywords(marketId?: string): Keyword[];
    listObservations(keywordIds?: readonly string[], limit?: number): KeywordObservation[];
    listTrends(query?: { keywordIds?: readonly string[]; limit?: number }): TrendObservation[];
  };
  recordKeywordObservation(input: RecordKeywordObservationInput): KeywordObservation;
  recordTrendObservation(input: RecordTrendObservationInput): TrendObservation;
  createId?: () => string;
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
  points: readonly KeywordSeriesPoint[];
}

export interface TrendSeriesInput extends Omit<KeywordSeriesInput, 'points'> {
  points: readonly TrendSeriesPoint[];
}

export interface SeasonalityReport {
  status: 'ok' | 'insufficient_data';
  result?: SeasonalityResult;
  warnings: string[];
  evidenceIds: string[];
}

/**
 * Persisted keyword series for one term.
 *
 * Exposes the named fields (`keyword`, `observations`, `trendPoints`) and is
 * also an array of the observations, so callers that iterate the series
 * directly and callers that read the named fields both work.
 */
export type KeywordTrendsResult = KeywordObservation[] & {
  keyword?: Keyword;
  observations: KeywordObservation[];
  trendPoints: TrendObservation[];
};

export class KeywordTrendService {
  private counter = 0;
  private readonly createId: () => string;
  private readonly now: () => string;

  constructor(private readonly deps: KeywordTrendServiceDeps) {
    this.createId = deps.createId ?? (() => `kw-obs-${++this.counter}`);
    this.now = deps.now ?? (() => new Date().toISOString());
  }

  recordKeywordSeries(input: KeywordSeriesInput): KeywordObservation[] {
    const keyword = this.deps.keywords.ensureKeyword(input.keyword, input.marketId);
    const recorded: KeywordObservation[] = [];
    for (const point of input.points) {
      const hasValidTimestamp = Number.isFinite(Date.parse(point.observedAt));
      const hasEvidence =
        typeof point.evidenceId === 'string' && point.evidenceId.trim().length > 0;
      const validVolume =
        point.searchVolume !== undefined &&
        Number.isInteger(point.searchVolume) &&
        point.searchVolume >= 0;
      const validIndex =
        point.trendIndex !== undefined &&
        Number.isFinite(point.trendIndex) &&
        point.trendIndex >= 0;
      if (!hasValidTimestamp || !hasEvidence || (!validVolume && !validIndex)) continue;
      recorded.push(
        this.deps.recordKeywordObservation({
          id: this.createId(),
          keywordId: keyword.id,
          observedAt: point.observedAt,
          ...(validVolume ? { searchVolume: point.searchVolume } : {}),
          ...(validIndex ? { trendIndex: point.trendIndex } : {}),
          sourceId: input.sourceId,
          evidenceId: point.evidenceId!.trim(),
          createdAt: this.now(),
        }),
      );
    }
    return recorded;
  }

  recordTrendSeries(input: TrendSeriesInput): TrendObservation[] {
    const keyword = this.deps.keywords.ensureKeyword(input.keyword, input.marketId);
    const recorded: TrendObservation[] = [];
    for (const point of input.points) {
      const hasValidPeriod =
        Number.isFinite(Date.parse(point.periodStart)) &&
        Number.isFinite(Date.parse(point.periodEnd)) &&
        Date.parse(point.periodStart) <= Date.parse(point.periodEnd);
      const hasEvidence =
        typeof point.evidenceId === 'string' && point.evidenceId.trim().length > 0;
      const validValue = Number.isFinite(point.value) && point.value >= 0;
      if (!hasValidPeriod || !hasEvidence || !validValue) continue;
      recorded.push(
        this.deps.recordTrendObservation({
          id: this.createId(),
          keywordId: keyword.id,
          periodStart: point.periodStart,
          periodEnd: point.periodEnd,
          value: point.value,
          sourceId: input.sourceId,
          evidenceId: point.evidenceId!.trim(),
          createdAt: this.now(),
        }),
      );
    }
    return recorded;
  }

  private resolveKeyword(keyword: string, marketId?: string): Keyword | undefined {
    const normalized = keyword.trim().toLowerCase();
    const keywords = this.deps.keywords.listKeywords(marketId);
    return keywords
      .filter((entry) => entry.normalizedTerm === normalized)
      .sort((left, right) => left.id.localeCompare(right.id))[0];
  }

  getKeywordTrends(input: {
    keyword: string;
    marketId?: string | undefined;
    from?: string | undefined;
    to?: string | undefined;
  }): KeywordTrendsResult {
    const keyword = this.resolveKeyword(input.keyword, input.marketId);
    const observations: KeywordObservation[] = [];
    const trendPoints: TrendObservation[] = [];
    if (keyword !== undefined) {
      const from = input.from === undefined ? undefined : Date.parse(input.from);
      const to = input.to === undefined ? undefined : Date.parse(input.to);
      const inRange = (value: string): boolean => {
        const timestamp = Date.parse(value);
        return (
          Number.isFinite(timestamp) &&
          (from === undefined || timestamp >= from) &&
          (to === undefined || timestamp <= to)
        );
      };
      observations.push(
        ...this.deps.keywords
          .listObservations([keyword.id])
          .filter((row) => inRange(row.observedAt)),
      );
      trendPoints.push(
        ...this.deps.keywords
          .listTrends({ keywordIds: [keyword.id] })
          .filter((row) => inRange(row.periodStart)),
      );
    }
    const result = [...observations] as KeywordTrendsResult;
    result.observations = observations;
    result.trendPoints = trendPoints;
    if (keyword !== undefined) {
      result.keyword = keyword;
    }
    return result;
  }

  getSeasonality(input: { keyword: string; marketId?: string | undefined }): SeasonalityReport {
    const keyword = this.resolveKeyword(input.keyword, input.marketId);
    if (keyword === undefined) {
      return {
        status: 'insufficient_data',
        warnings: ['keyword has no persisted observations'],
        evidenceIds: [],
      };
    }
    const observations = this.deps.keywords.listObservations([keyword.id]);
    const trendPoints = this.deps.keywords.listTrends({ keywordIds: [keyword.id] });
    const useVolume = observations.some((row) => row.searchVolume !== undefined);
    const volumeObservations = observations.filter((row) => row.searchVolume !== undefined);
    const trendIndexObservations = observations.filter(
      (row) => row.searchVolume === undefined && row.trendIndex !== undefined,
    );
    const seasonalInput = useVolume
      ? volumeObservations.map((row) => ({
          observedAt: row.observedAt,
          value: row.searchVolume!,
          kind: 'searchVolume',
          sourceType: 'third_party',
          ...(row.evidenceId === undefined ? {} : { evidenceIds: [row.evidenceId] }),
        }))
      : trendIndexObservations.length > 0
        ? trendIndexObservations.map((row) => ({
            observedAt: row.observedAt,
            value: row.trendIndex!,
            kind: 'trendIndex',
            sourceType: 'third_party',
            ...(row.evidenceId === undefined ? {} : { evidenceIds: [row.evidenceId] }),
          }))
        : trendPoints.map((row) => ({
            observedAt: row.periodStart,
            value: row.value,
            kind: 'trendIndex',
            sourceType: 'third_party',
            ...(row.evidenceId === undefined ? {} : { evidenceIds: [row.evidenceId] }),
          }));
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
}
