import type {
  EvidenceSourceType,
  Keyword,
  KeywordObservation,
  TrendObservation,
} from '@product-scout/contracts';
import type { KeywordObservationWrite, TrendObservationWrite } from '@product-scout/database';
import { describe, expect, it } from 'vitest';

import { KeywordTrendService, type KeywordTrendServiceDeps } from './keyword-trend-service.ts';

const NOW = '2026-12-15T00:00:00.000Z';

function createHarness() {
  const keywordMap = new Map<string, Keyword>();
  const observations = new Map<string, KeywordObservation & { evidenceId: string }>();
  const trends = new Map<string, TrendObservation & { evidenceId: string }>();
  const evidenceRows = new Map<
    string,
    { id: string; sourceType: EvidenceSourceType; sourceUrl?: string }
  >();
  const keywordKey = (term: string, marketId?: string): string =>
    `kw:${term.trim().toLowerCase()}:${marketId ?? 'global'}`;
  const ensureKeyword = (term: string, marketId?: string): Keyword => {
    const id = keywordKey(term, marketId);
    const existing = keywordMap.get(id);
    if (existing !== undefined) return existing;
    const created: Keyword = {
      id,
      term,
      normalizedTerm: term.trim().toLowerCase(),
      ...(marketId ? { marketId } : {}),
    };
    keywordMap.set(id, created);
    return created;
  };
  const storeKeyword = (entries: readonly KeywordObservationWrite[]) => {
    const result = { inserted: 0, updated: 0, unchanged: 0 };
    for (const entry of entries) {
      evidenceRows.set(entry.evidence.id, {
        id: entry.evidence.id,
        sourceType: entry.evidence.sourceType,
        ...(entry.evidence.sourceUrl === undefined ? {} : { sourceUrl: entry.evidence.sourceUrl }),
      });
      const { evidence: _evidence, ...observation } = entry;
      const existing = observations.get(entry.id);
      if (existing === undefined) {
        observations.set(entry.id, observation);
        result.inserted += 1;
      } else if (
        existing.searchVolume === observation.searchVolume &&
        existing.trendIndex === observation.trendIndex &&
        existing.evidenceId === observation.evidenceId
      ) {
        result.unchanged += 1;
      } else {
        observations.set(entry.id, { ...existing, ...observation });
        result.updated += 1;
      }
    }
    return result;
  };
  const storeTrend = (entries: readonly TrendObservationWrite[]) => {
    const result = { inserted: 0, updated: 0, unchanged: 0 };
    for (const entry of entries) {
      evidenceRows.set(entry.evidence.id, {
        id: entry.evidence.id,
        sourceType: entry.evidence.sourceType,
        ...(entry.evidence.sourceUrl === undefined ? {} : { sourceUrl: entry.evidence.sourceUrl }),
      });
      const { evidence: _evidence, ...observation } = entry;
      const existing = trends.get(entry.id);
      if (existing === undefined) {
        trends.set(entry.id, observation);
        result.inserted += 1;
      } else if (
        existing.value === observation.value &&
        existing.evidenceId === observation.evidenceId
      ) {
        result.unchanged += 1;
      } else {
        trends.set(entry.id, { ...existing, ...observation });
        result.updated += 1;
      }
    }
    return result;
  };
  const keywords: KeywordTrendServiceDeps['keywords'] = {
    ensureKeyword,
    findByTerm: (term, marketId) => keywordMap.get(keywordKey(term, marketId)),
    findById: (id) => keywordMap.get(id),
    listKeywords: (marketId) =>
      [...keywordMap.values()].filter((row) => marketId === undefined || row.marketId === marketId),
    countKeywords: (marketId) =>
      [...keywordMap.values()].filter((row) => marketId === undefined || row.marketId === marketId)
        .length,
    listObservations: (ids) =>
      [...observations.values()].filter((row) => ids === undefined || ids.includes(row.keywordId)),
    listTrends: (query) =>
      [...trends.values()].filter(
        (row) => query?.keywordIds === undefined || query.keywordIds.includes(row.keywordId),
      ),
    findEvidenceSourceTypes: (ids) =>
      Object.fromEntries(
        ids.flatMap((id) => {
          const row = evidenceRows.get(id);
          return row === undefined ? [] : [[id, row.sourceType]];
        }),
      ),
    upsertKeywordObservations: storeKeyword,
    upsertTrendObservations: storeTrend,
    summarizeTrendSources: () =>
      [...new Set([...observations.values(), ...trends.values()].map((row) => row.sourceId))].map(
        (sourceId) => ({
          sourceId,
          units: ['trendIndex'],
          keywordCount: 1,
          pointCount: 1,
        }),
      ),
  };
  return {
    service: new KeywordTrendService({ keywords, now: () => NOW }),
    observations,
    trends,
    evidenceRows,
  };
}

describe('KeywordTrendService', () => {
  it('generates evidence and deterministic ids, and is idempotent', () => {
    const { service, observations, evidenceRows } = createHarness();
    const first = service.recordKeywordSeries({
      keyword: 'ceramic mug',
      marketId: 'US',
      sourceId: 'manual',
      sourceType: 'user_provided',
      points: [{ observedAt: '2026-10-01T00:00:00.000Z', searchVolume: 120 }],
    });
    expect(first).toMatchObject({ inserted: 1, updated: 0, unchanged: 0, skipped: 0 });
    expect([...observations.keys()][0]).toMatch(/^kwo-[0-9a-f]{32}$/);
    expect(evidenceRows.size).toBe(1);
    expect(
      service.recordKeywordSeries({
        keyword: 'ceramic mug',
        marketId: 'US',
        sourceId: 'manual',
        sourceType: 'user_provided',
        points: [{ observedAt: '2026-10-01T00:00:00.000Z', searchVolume: 120 }],
      }),
    ).toMatchObject({ inserted: 0, unchanged: 1 });
  });

  it('imports CSV with partial row errors', () => {
    const { service } = createHarness();
    const result = service.importDocument({
      format: 'csv',
      source: { id: 'manual', type: 'user_provided' },
      content: [
        'kind,keyword,market,observedAt,periodStart,periodEnd,searchVolume,trendIndex,value',
        'keyword,mug,US,2026-01-01T00:00:00.000Z,,,,120,',
        'keyword,mug,US,bad,,,,120,',
      ].join('\n'),
    });
    expect(result.status).toBe('partial');
    expect(result.keywordObservations.inserted).toBe(1);
    expect(result.errors).toEqual([expect.objectContaining({ row: 3 })]);
  });

  it('imports JSON with partial point errors and keeps valid points', () => {
    const { service } = createHarness();
    const result = service.importDocument({
      format: 'json',
      source: { id: 'manual', type: 'user_provided' },
      content: JSON.stringify({
        version: 1,
        series: [
          {
            kind: 'keyword',
            keyword: 'mug',
            marketId: 'US',
            points: [
              { observedAt: '2026-01-01T00:00:00.000Z', searchVolume: 120 },
              { observedAt: '2026-01-02T00:00:00.000Z' },
            ],
          },
        ],
      }),
    });
    expect(result.status).toBe('partial');
    expect(result.keywordObservations.inserted).toBe(1);
    expect(result.errors).toEqual([expect.objectContaining({ seriesIndex: 0, field: 'points.1' })]);
  });

  it('deduplicates analysis series and rejects mixed-source seasonality', () => {
    const { service } = createHarness();
    service.recordKeywordSeries({
      keyword: 'mug',
      marketId: 'US',
      sourceId: 'manual',
      sourceType: 'user_provided',
      points: [{ observedAt: '2026-01-01T00:00:00.000Z', trendIndex: 50 }],
    });
    service.recordTrendSeries({
      keyword: 'mug',
      marketId: 'US',
      sourceId: 'manual',
      sourceType: 'user_provided',
      points: [
        {
          periodStart: '2026-01-01T00:00:00.000Z',
          periodEnd: '2026-01-07T00:00:00.000Z',
          value: 50,
        },
      ],
    });
    const keyword = service.getKeywordTrends({ keyword: 'mug', marketId: 'US' }).keyword!;
    expect(service.getAnalysisSeries({ keywordIds: [keyword.id] })).toHaveLength(1);
    expect(service.getSeasonality({ keyword: 'mug', marketId: 'US' }).status).toBe(
      'insufficient_data',
    );
  });

  it('computes market view with sources and two-source consensus', () => {
    const { service } = createHarness();
    for (const source of ['src-a', 'src-b']) {
      service.recordTrendSeries({
        keyword: 'mug',
        marketId: 'US',
        sourceId: source,
        sourceType: 'third_party',
        points: [
          {
            periodStart: '2026-01-01T00:00:00.000Z',
            periodEnd: '2026-01-07T00:00:00.000Z',
            value: 40,
          },
          {
            periodStart: '2026-02-01T00:00:00.000Z',
            periodEnd: '2026-02-07T00:00:00.000Z',
            value: 80,
          },
        ],
      });
    }
    const view = service.getMarketView({ marketId: 'US' });
    expect(view.sources).toHaveLength(2);
    expect(view.consensus[0]).toMatchObject({ direction: 'rising', agreement: 'unanimous' });
  });

  it('creates new evidence for changed values while preserving prior evidence', () => {
    const { service, observations, evidenceRows } = createHarness();
    service.recordKeywordSeries({
      keyword: 'ceramic mug',
      marketId: 'US',
      sourceId: 'manual',
      sourceType: 'user_provided',
      points: [{ observedAt: '2026-10-01T00:00:00.000Z', searchVolume: 120 }],
    });
    const firstEvidence = [...observations.values()][0]!.evidenceId;
    service.recordKeywordSeries({
      keyword: 'ceramic mug',
      marketId: 'US',
      sourceId: 'manual',
      sourceType: 'user_provided',
      points: [{ observedAt: '2026-10-01T00:00:00.000Z', searchVolume: 180 }],
    });
    const updated = [...observations.values()][0]!;
    expect(updated).toMatchObject({ searchVolume: 180 });
    expect(updated.evidenceId).not.toBe(firstEvidence);
    expect(observations.size).toBe(1);
    expect(evidenceRows.has(firstEvidence)).toBe(true);
    expect(evidenceRows.has(updated.evidenceId)).toBe(true);
    expect(evidenceRows.size).toBe(2);
  });

  it('sanitizes source urls before persisting evidence imported through the service', () => {
    const { service, evidenceRows } = createHarness();
    const result = service.importDocument({
      format: 'json',
      source: {
        id: 'manual',
        type: 'user_provided',
        url: ['https://', 'user', ':cred', '@example.test/path?token=secret#x'].join(''),
      },
      content: JSON.stringify({
        version: 1,
        series: [
          {
            kind: 'keyword',
            keyword: 'mug',
            marketId: 'US',
            points: [{ observedAt: '2026-01-01T00:00:00.000Z', searchVolume: 120 }],
          },
        ],
      }),
    });
    expect(result.status).toBe('ok');
    expect(evidenceRows.size).toBe(1);
    for (const evidence of evidenceRows.values()) {
      expect(evidence.sourceUrl).toBe('https://example.test/path');
      expect(JSON.stringify(evidence)).not.toContain('secret');
      expect(JSON.stringify(evidence)).not.toContain('cred');
    }
  });

  it('rejects consensus across disjoint source windows with a coverage mismatch warning', () => {
    const { service } = createHarness();
    service.recordTrendSeries({
      keyword: 'mug',
      marketId: 'US',
      sourceId: 'src-a',
      sourceType: 'third_party',
      points: [
        {
          periodStart: '2026-01-01T00:00:00.000Z',
          periodEnd: '2026-01-07T00:00:00.000Z',
          value: 40,
        },
        {
          periodStart: '2026-01-08T00:00:00.000Z',
          periodEnd: '2026-01-14T00:00:00.000Z',
          value: 80,
        },
      ],
    });
    service.recordTrendSeries({
      keyword: 'mug',
      marketId: 'US',
      sourceId: 'src-b',
      sourceType: 'third_party',
      points: [
        {
          periodStart: '2026-03-01T00:00:00.000Z',
          periodEnd: '2026-03-07T00:00:00.000Z',
          value: 40,
        },
        {
          periodStart: '2026-03-08T00:00:00.000Z',
          periodEnd: '2026-03-14T00:00:00.000Z',
          value: 80,
        },
      ],
    });
    const view = service.getMarketView({ marketId: 'US' });
    const consensus = view.consensus[0]!;
    expect(consensus).toMatchObject({ direction: 'unknown', agreement: 'insufficient_data' });
    expect(consensus.warnings).toContain(`coverage_mismatch:${consensus.keywordId}`);
    expect(view.warnings).toContain(`coverage_mismatch:${consensus.keywordId}`);
    expect(consensus.signals.every((signal) => signal.direction === 'unknown')).toBe(true);
    expect(consensus.signals.every((signal) => signal.pointCount === 0)).toBe(true);
    expect(consensus.signals.map((signal) => signal.latestAt).sort()).toEqual([
      '2026-01-08T00:00:00.000Z',
      '2026-03-08T00:00:00.000Z',
    ]);
    expect(consensus.signals.some((signal) => signal.latestAt.startsWith('1970-'))).toBe(false);
  });

  it('warns when a source has fewer than two points inside the common window', () => {
    const { service } = createHarness();
    service.recordTrendSeries({
      keyword: 'mug',
      marketId: 'US',
      sourceId: 'src-a',
      sourceType: 'third_party',
      points: [
        {
          periodStart: '2026-01-01T00:00:00.000Z',
          periodEnd: '2026-01-07T00:00:00.000Z',
          value: 40,
        },
        {
          periodStart: '2026-01-15T00:00:00.000Z',
          periodEnd: '2026-01-21T00:00:00.000Z',
          value: 60,
        },
        {
          periodStart: '2026-03-01T00:00:00.000Z',
          periodEnd: '2026-03-07T00:00:00.000Z',
          value: 80,
        },
      ],
    });
    service.recordTrendSeries({
      keyword: 'mug',
      marketId: 'US',
      sourceId: 'src-b',
      sourceType: 'third_party',
      points: [
        {
          periodStart: '2026-02-01T00:00:00.000Z',
          periodEnd: '2026-02-07T00:00:00.000Z',
          value: 40,
        },
        {
          periodStart: '2026-03-01T00:00:00.000Z',
          periodEnd: '2026-03-07T00:00:00.000Z',
          value: 80,
        },
      ],
    });
    const view = service.getMarketView({ marketId: 'US' });
    const consensus = view.consensus[0]!;
    expect(consensus.agreement).toBe('insufficient_data');
    expect(consensus.warnings).toContain(`coverage_mismatch:${consensus.keywordId}`);
    expect(view.warnings).toContain(`coverage_mismatch:${consensus.keywordId}`);
    const srcA = consensus.signals.find((signal) => signal.sourceId === 'src-a')!;
    expect(srcA).toMatchObject({
      direction: 'unknown',
      pointCount: 1,
      latestAt: '2026-03-01T00:00:00.000Z',
    });
    expect(srcA.latestAt.startsWith('1970-')).toBe(false);
  });

  it('rejects keyword trends consensus across disjoint source windows', () => {
    const { service } = createHarness();
    service.recordTrendSeries({
      keyword: 'mug',
      marketId: 'US',
      sourceId: 'src-a',
      sourceType: 'third_party',
      points: [
        {
          periodStart: '2026-01-01T00:00:00.000Z',
          periodEnd: '2026-01-07T00:00:00.000Z',
          value: 40,
        },
        {
          periodStart: '2026-01-08T00:00:00.000Z',
          periodEnd: '2026-01-14T00:00:00.000Z',
          value: 80,
        },
      ],
    });
    service.recordTrendSeries({
      keyword: 'mug',
      marketId: 'US',
      sourceId: 'src-b',
      sourceType: 'third_party',
      points: [
        {
          periodStart: '2026-03-01T00:00:00.000Z',
          periodEnd: '2026-03-07T00:00:00.000Z',
          value: 40,
        },
        {
          periodStart: '2026-03-08T00:00:00.000Z',
          periodEnd: '2026-03-14T00:00:00.000Z',
          value: 80,
        },
      ],
    });
    const result = service.getKeywordTrends({ keyword: 'mug', marketId: 'US' });
    expect(result.consensus).toMatchObject({
      direction: 'unknown',
      agreement: 'insufficient_data',
    });
    expect(result.consensus.warnings).toContain(`coverage_mismatch:${result.keyword!.id}`);
    expect(result.directions).toHaveLength(2);
    expect(result.directions.every((signal) => signal.direction === 'unknown')).toBe(true);
    expect(result.directions.every((signal) => signal.pointCount === 0)).toBe(true);
    expect(result.sources.map((source) => source.pointCount)).toEqual([2, 2]);
    expect(result.sources.map((source) => source.earliest).sort()).toEqual([
      '2026-01-01T00:00:00.000Z',
      '2026-03-01T00:00:00.000Z',
    ]);
    expect(result.sources.map((source) => source.latest).sort()).toEqual([
      '2026-01-08T00:00:00.000Z',
      '2026-03-08T00:00:00.000Z',
    ]);
  });

  it('warns when a keyword trends source has fewer than two points in the common window', () => {
    const { service } = createHarness();
    service.recordTrendSeries({
      keyword: 'mug',
      marketId: 'US',
      sourceId: 'src-a',
      sourceType: 'third_party',
      points: [
        {
          periodStart: '2026-01-01T00:00:00.000Z',
          periodEnd: '2026-01-07T00:00:00.000Z',
          value: 40,
        },
        {
          periodStart: '2026-01-15T00:00:00.000Z',
          periodEnd: '2026-01-21T00:00:00.000Z',
          value: 60,
        },
        {
          periodStart: '2026-03-01T00:00:00.000Z',
          periodEnd: '2026-03-07T00:00:00.000Z',
          value: 80,
        },
      ],
    });
    service.recordTrendSeries({
      keyword: 'mug',
      marketId: 'US',
      sourceId: 'src-b',
      sourceType: 'third_party',
      points: [
        {
          periodStart: '2026-02-01T00:00:00.000Z',
          periodEnd: '2026-02-07T00:00:00.000Z',
          value: 40,
        },
        {
          periodStart: '2026-03-01T00:00:00.000Z',
          periodEnd: '2026-03-07T00:00:00.000Z',
          value: 80,
        },
      ],
    });
    const result = service.getKeywordTrends({ keyword: 'mug', marketId: 'US' });
    expect(result.consensus.agreement).toBe('insufficient_data');
    expect(result.consensus.warnings).toContain(`coverage_mismatch:${result.keyword!.id}`);
    const srcA = result.directions.find((signal) => signal.sourceId === 'src-a')!;
    expect(srcA).toMatchObject({
      direction: 'unknown',
      pointCount: 1,
      latestAt: '2026-03-01T00:00:00.000Z',
    });
  });

  it('applies date-only range bounds consistently to analysis series and market view', () => {
    const { service } = createHarness();
    service.recordKeywordSeries({
      keyword: 'mug',
      marketId: 'US',
      sourceId: 'manual',
      sourceType: 'user_provided',
      points: [
        { observedAt: '2026-12-30T12:00:00.000Z', searchVolume: 40 },
        { observedAt: '2026-12-31T12:00:00.000Z', searchVolume: 80 },
        { observedAt: '2027-01-01T00:00:00.000Z', searchVolume: 100 },
      ],
    });
    const keyword = service.getKeywordTrends({ keyword: 'mug', marketId: 'US' }).keyword!;
    const series = service.getAnalysisSeries({
      keywordIds: [keyword.id],
      from: '2026-12-01',
      to: '2026-12-31',
    });
    expect(series.map((point) => point.observedAt)).toEqual([
      '2026-12-30T12:00:00.000Z',
      '2026-12-31T12:00:00.000Z',
    ]);
    const view = service.getMarketView({
      marketId: 'US',
      from: '2026-12-01',
      to: '2026-12-31',
    });
    expect(view.coverage.pointCount).toBe(2);
    expect(view.series[0]?.points.map((point) => point.at)).toEqual([
      '2026-12-30T12:00:00.000Z',
      '2026-12-31T12:00:00.000Z',
    ]);
  });

  it('carries trend period ends as endAt on market view points', () => {
    const { service } = createHarness();
    service.recordTrendSeries({
      keyword: 'mug',
      marketId: 'US',
      sourceId: 'manual',
      sourceType: 'user_provided',
      points: [
        {
          periodStart: '2026-01-01T00:00:00.000Z',
          periodEnd: '2026-01-07T00:00:00.000Z',
          value: 50,
        },
      ],
    });
    const view = service.getMarketView({ marketId: 'US' });
    expect(view.series[0]?.points[0]).toMatchObject({
      at: '2026-01-01T00:00:00.000Z',
      endAt: '2026-01-07T00:00:00.000Z',
      value: 50,
    });
  });
});
