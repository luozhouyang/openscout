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
  const evidenceRows = new Map<string, { id: string; sourceType: EvidenceSourceType }>();
  const keywordKey = (term: string, marketId?: string): string => `kw:${term.trim().toLowerCase()}:${marketId ?? 'global'}`;
  const ensureKeyword = (term: string, marketId?: string): Keyword => {
    const id = keywordKey(term, marketId);
    const existing = keywordMap.get(id);
    if (existing !== undefined) return existing;
    const created: Keyword = { id, term, normalizedTerm: term.trim().toLowerCase(), ...(marketId ? { marketId } : {}) };
    keywordMap.set(id, created);
    return created;
  };
  const storeKeyword = (entries: readonly KeywordObservationWrite[]) => {
    const result = { inserted: 0, updated: 0, unchanged: 0 };
    for (const entry of entries) {
      evidenceRows.set(entry.evidence.id, { id: entry.evidence.id, sourceType: entry.evidence.sourceType });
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
      evidenceRows.set(entry.evidence.id, { id: entry.evidence.id, sourceType: entry.evidence.sourceType });
      const { evidence: _evidence, ...observation } = entry;
      const existing = trends.get(entry.id);
      if (existing === undefined) {
        trends.set(entry.id, observation);
        result.inserted += 1;
      } else if (existing.value === observation.value && existing.evidenceId === observation.evidenceId) {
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
      [...keywordMap.values()].filter((row) => marketId === undefined || row.marketId === marketId).length,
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
      [...new Set([...observations.values(), ...trends.values()].map((row) => row.sourceId))].map((sourceId) => ({
        sourceId,
        units: ['trendIndex'],
        keywordCount: 1,
        pointCount: 1,
      })),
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
      keyword: 'ceramic mug', marketId: 'US', sourceId: 'manual', sourceType: 'user_provided',
      points: [{ observedAt: '2026-10-01T00:00:00.000Z', searchVolume: 120 }],
    });
    expect(first).toMatchObject({ inserted: 1, updated: 0, unchanged: 0, skipped: 0 });
    expect([...observations.keys()][0]).toMatch(/^kwo-[0-9a-f]{32}$/);
    expect(evidenceRows.size).toBe(1);
    expect(service.recordKeywordSeries({
      keyword: 'ceramic mug', marketId: 'US', sourceId: 'manual', sourceType: 'user_provided',
      points: [{ observedAt: '2026-10-01T00:00:00.000Z', searchVolume: 120 }],
    })).toMatchObject({ inserted: 0, unchanged: 1 });
  });

  it('imports CSV with partial row errors', () => {
    const { service } = createHarness();
    const result = service.importDocument({
      format: 'csv', source: { id: 'manual', type: 'user_provided' },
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

  it('deduplicates analysis series and rejects mixed-source seasonality', () => {
    const { service } = createHarness();
    service.recordKeywordSeries({ keyword: 'mug', marketId: 'US', sourceId: 'manual', sourceType: 'user_provided',
      points: [{ observedAt: '2026-01-01T00:00:00.000Z', trendIndex: 50 }] });
    service.recordTrendSeries({ keyword: 'mug', marketId: 'US', sourceId: 'manual', sourceType: 'user_provided',
      points: [{ periodStart: '2026-01-01T00:00:00.000Z', periodEnd: '2026-01-07T00:00:00.000Z', value: 50 }] });
    const keyword = service.getKeywordTrends({ keyword: 'mug', marketId: 'US' }).keyword!;
    expect(service.getAnalysisSeries({ keywordIds: [keyword.id] })).toHaveLength(1);
    expect(service.getSeasonality({ keyword: 'mug', marketId: 'US' }).status).toBe('insufficient_data');
  });

  it('computes market view with sources and two-source consensus', () => {
    const { service } = createHarness();
    for (const source of ['src-a', 'src-b']) {
      service.recordTrendSeries({ keyword: 'mug', marketId: 'US', sourceId: source, sourceType: 'third_party',
        points: [
          { periodStart: '2026-01-01T00:00:00.000Z', periodEnd: '2026-01-07T00:00:00.000Z', value: 40 },
          { periodStart: '2026-02-01T00:00:00.000Z', periodEnd: '2026-02-07T00:00:00.000Z', value: 80 },
        ] });
    }
    const view = service.getMarketView({ marketId: 'US' });
    expect(view.sources).toHaveLength(2);
    expect(view.consensus[0]).toMatchObject({ direction: 'rising', agreement: 'unanimous' });
  });
});
