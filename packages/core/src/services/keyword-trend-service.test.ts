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
    expect(service.getKeywordTrends({ keyword: 'ceramic mug', marketId: 'US' })).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ observedAt: '2026-10-01T00:00:00.000Z', searchVolume: 120 }),
      ]),
    );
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
  });
});
