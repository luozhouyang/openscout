import { describe, expect, it } from 'vitest';

import { KeywordTrendService } from './keyword-trend-service.ts';

function createRepo() {
  const keywords = new Map<string, any>();
  const observations: any[] = [];
  const trends: any[] = [];
  return {
    keywords: new Map(keywords),
    observations,
    trends,
    repo: {
      ensureKeyword: (term: string, marketId?: string) => {
        const id = `kw:${term}:${marketId ?? 'global'}`;
        const record = {
          id,
          term,
          normalizedTerm: term.toLowerCase(),
          ...(marketId ? { marketId } : {}),
        };
        keywords.set(id, record);
        return record;
      },
      findById: (id: string) => keywords.get(id),
      listKeywords: () => [...keywords.values()],
      listObservations: (ids?: readonly string[]) =>
        ids === undefined
          ? observations
          : observations.filter((row) => ids.includes(row.keywordId)),
      listTrends: () => trends,
    } as never,
  };
}

const NOW = '2026-12-15T00:00:00.000Z';

describe('KeywordTrendService', () => {
  it('records evidence-backed keyword observations and returns them by term', () => {
    const { repo, observations } = createRepo();
    const service = new KeywordTrendService({
      keywords: repo,
      recordKeywordObservation: (input) => {
        const row = { ...input, id: input.id ?? `obs-${observations.length + 1}` };
        observations.push(row);
        return row;
      },
      recordTrendObservation: () => {
        throw new Error('not used');
      },
      createId: () => `id-${observations.length + 1}`,
      now: () => NOW,
    });

    const recorded = service.recordKeywordSeries({
      keyword: 'ceramic mug',
      marketId: 'US',
      sourceId: 'google_trends',
      points: [
        { observedAt: '2026-10-01T00:00:00.000Z', searchVolume: 120, evidenceId: 'ev-1' },
        { observedAt: '2026-11-01T00:00:00.000Z', searchVolume: 180, evidenceId: 'ev-2' },
      ],
    });

    expect(recorded).toHaveLength(2);
    const result = service.getKeywordTrends({ keyword: 'ceramic mug', marketId: 'US' });
    expect(Array.isArray(result)).toBe(false);
    expect(result.keyword).toMatchObject({ term: 'ceramic mug', marketId: 'US' });
    expect(result.observations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ observedAt: '2026-10-01T00:00:00.000Z', searchVolume: 120 }),
      ]),
    );
    expect(result.trendPoints).toEqual([]);
    expect(JSON.parse(JSON.stringify(result))).toMatchObject({
      keyword: expect.objectContaining({ term: 'ceramic mug' }),
      observations: expect.arrayContaining([expect.objectContaining({ searchVolume: 120 })]),
      trendPoints: [],
    });
  });

  it('skips points without evidence or finite values instead of writing ungrounded data', () => {
    const { repo, observations } = createRepo();
    const service = new KeywordTrendService({
      keywords: repo,
      recordKeywordObservation: (input) => {
        observations.push(input);
        return input as never;
      },
      recordTrendObservation: () => {
        throw new Error('not used');
      },
      createId: () => 'id-1',
    });
    const recorded = service.recordKeywordSeries({
      keyword: 'mug',
      sourceId: 'manual',
      points: [
        { observedAt: '2026-10-01T00:00:00.000Z', searchVolume: 10 },
        { observedAt: '2026-11-01T00:00:00.000Z', searchVolume: Number.NaN, evidenceId: 'ev-2' },
      ],
    });
    expect(recorded).toEqual([]);
    expect(observations).toEqual([]);
  });

  it('returns seasonality only when 12 months of observations exist', () => {
    const { repo, observations } = createRepo();
    const service = new KeywordTrendService({
      keywords: repo,
      recordKeywordObservation: (input) => {
        observations.push(input);
        return input as never;
      },
      recordTrendObservation: () => {
        throw new Error('not used');
      },
      createId: () => `id-${observations.length + 1}`,
      now: () => NOW,
    });
    for (let month = 0; month < 12; month += 1) {
      service.recordKeywordSeries({
        keyword: 'mug',
        marketId: 'US',
        sourceId: 'google_trends',
        points: [
          {
            observedAt: new Date(Date.UTC(2026, month, 15)).toISOString(),
            trendIndex: 40 + month,
            evidenceId: `ev-${month}`,
          },
        ],
      });
    }
    const seasonality = service.getSeasonality({ keyword: 'mug', marketId: 'US' });
    expect(seasonality.status).toBe('ok');
    expect(seasonality.result?.monthsObserved).toBe(12);

    const partial = service.getSeasonality({
      keyword: 'mug',
      marketId: 'US',
      from: '2026-02-01T00:00:00.000Z',
      to: '2026-12-31T00:00:00.000Z',
    });
    expect(partial.status).toBe('insufficient_data');
    expect(partial.warnings).toEqual(['seasonality unavailable: insufficient_months']);
  });

  it('records valid trend series points and skips invalid ones', () => {
    const { repo, trends } = createRepo();
    const service = new KeywordTrendService({
      keywords: repo,
      recordKeywordObservation: () => {
        throw new Error('not used');
      },
      recordTrendObservation: (input) => {
        trends.push(input);
        return input as never;
      },
      createId: () => `trend-${trends.length + 1}`,
      now: () => NOW,
    });

    const recorded = service.recordTrendSeries({
      keyword: 'mug',
      marketId: 'US',
      sourceId: 'google_trends',
      points: [
        {
          periodStart: '2026-10-01T00:00:00.000Z',
          periodEnd: '2026-10-31T00:00:00.000Z',
          value: 55,
          evidenceId: '  ev-valid  ',
        },
        {
          periodStart: '2026-11-30T00:00:00.000Z',
          periodEnd: '2026-11-01T00:00:00.000Z',
          value: 40,
          evidenceId: 'ev-inverted',
        },
        {
          periodStart: 'not-a-date',
          periodEnd: '2026-11-30T00:00:00.000Z',
          value: 40,
          evidenceId: 'ev-invalid-date',
        },
        {
          periodStart: '2026-10-01T00:00:00.000Z',
          periodEnd: '2026-10-31T00:00:00.000Z',
          value: Number.NaN,
          evidenceId: 'ev-nan',
        },
        {
          periodStart: '2026-10-01T00:00:00.000Z',
          periodEnd: '2026-10-31T00:00:00.000Z',
          value: -1,
          evidenceId: 'ev-negative',
        },
        {
          periodStart: '2026-10-01T00:00:00.000Z',
          periodEnd: '2026-10-31T00:00:00.000Z',
          value: 30,
        },
        {
          periodStart: '2026-10-01T00:00:00.000Z',
          periodEnd: '2026-10-31T00:00:00.000Z',
          value: 30,
          evidenceId: '   ',
        },
      ],
    });

    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      keywordId: 'kw:mug:US',
      periodStart: '2026-10-01T00:00:00.000Z',
      periodEnd: '2026-10-31T00:00:00.000Z',
      value: 55,
      evidenceId: 'ev-valid',
      sourceId: 'google_trends',
      createdAt: NOW,
    });
    expect(trends).toHaveLength(1);
  });

  it('filters keyword trends and seasonality observations by from/to range', () => {
    const { repo, observations, trends } = createRepo();
    const service = new KeywordTrendService({
      keywords: repo,
      recordKeywordObservation: (input) => {
        observations.push(input);
        return input as never;
      },
      recordTrendObservation: (input) => {
        trends.push(input);
        return input as never;
      },
      createId: () => `id-${observations.length + trends.length + 1}`,
      now: () => NOW,
    });
    service.recordKeywordSeries({
      keyword: 'mug',
      marketId: 'US',
      sourceId: 'google_trends',
      points: [
        { observedAt: '2026-10-01T00:00:00.000Z', searchVolume: 10, evidenceId: 'ev-oct' },
        { observedAt: '2026-11-01T00:00:00.000Z', searchVolume: 20, evidenceId: 'ev-nov' },
        { observedAt: '2026-12-01T00:00:00.000Z', searchVolume: 30, evidenceId: 'ev-dec' },
      ],
    });
    service.recordTrendSeries({
      keyword: 'mug',
      marketId: 'US',
      sourceId: 'google_trends',
      points: [
        {
          periodStart: '2026-10-01T00:00:00.000Z',
          periodEnd: '2026-10-31T00:00:00.000Z',
          value: 40,
          evidenceId: 'ev-trend-oct',
        },
        {
          periodStart: '2026-11-01T00:00:00.000Z',
          periodEnd: '2026-11-30T00:00:00.000Z',
          value: 50,
          evidenceId: 'ev-trend-nov',
        },
      ],
    });

    const ranged = service.getKeywordTrends({
      keyword: 'mug',
      marketId: 'US',
      from: '2026-11-01T00:00:00.000Z',
      to: '2026-11-30T00:00:00.000Z',
    });
    expect(ranged.observations.map((row) => row.id)).toHaveLength(1);
    expect(ranged.observations[0]).toMatchObject({
      searchVolume: 20,
      evidenceId: 'ev-nov',
    });
    expect(ranged.trendPoints).toHaveLength(1);
    expect(ranged.trendPoints[0]).toMatchObject({ value: 50, evidenceId: 'ev-trend-nov' });
  });

  it('deduplicates repeated keyword series writes through the repository', async () => {
    const { createDatabase, KeywordRepository } = await import('@product-scout/database');
    const handle = createDatabase({ path: ':memory:', runMigrations: true });
    try {
      const repository = new KeywordRepository(handle.db);
      const service = new KeywordTrendService({
        keywords: repository,
        recordKeywordObservation: (input) => repository.recordKeywordObservation(input),
        recordTrendObservation: (input) => repository.recordTrendObservation(input),
        now: () => NOW,
      });
      const input = {
        keyword: 'ceramic mug',
        marketId: 'US',
        sourceId: 'google_trends',
        points: [
          { observedAt: '2026-10-01T00:00:00.000Z', searchVolume: 120, evidenceId: 'ev-1' },
          { observedAt: '2026-11-01T00:00:00.000Z', searchVolume: 180, evidenceId: 'ev-2' },
        ],
      };
      const first = service.recordKeywordSeries(input);
      const second = service.recordKeywordSeries(input);
      expect(first).toHaveLength(2);
      expect(second.map((row) => row.id)).toEqual(first.map((row) => row.id));
      expect(
        service.getKeywordTrends({ keyword: 'ceramic mug', marketId: 'US' }).observations,
      ).toHaveLength(2);

      const trendInput = {
        keyword: 'ceramic mug',
        marketId: 'US',
        sourceId: 'google_trends',
        points: [
          {
            periodStart: '2026-10-01T00:00:00.000Z',
            periodEnd: '2026-10-31T00:00:00.000Z',
            value: 55,
            evidenceId: 'ev-trend-1',
          },
        ],
      };
      const firstTrend = service.recordTrendSeries(trendInput);
      const secondTrend = service.recordTrendSeries(trendInput);
      expect(secondTrend.map((row) => row.id)).toEqual(firstTrend.map((row) => row.id));
      expect(
        service.getKeywordTrends({ keyword: 'ceramic mug', marketId: 'US' }).trendPoints,
      ).toHaveLength(1);
    } finally {
      handle.close();
    }
  });
});
