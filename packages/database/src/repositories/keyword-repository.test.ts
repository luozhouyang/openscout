import {
  KeywordObservationSchema,
  KeywordSchema,
  TrendObservationSchema,
} from '@product-scout/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDatabase } from '../client.ts';
import { KeywordRepository } from './keyword-repository.ts';

let handle: ReturnType<typeof createDatabase>;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
});

afterEach(() => {
  handle.close();
});

interface KeywordSeed {
  id: string;
  term: string;
  normalizedTerm: string;
  marketId?: string;
}

function insertKeyword(seed: KeywordSeed): void {
  handle.sqlite
    .prepare(
      `INSERT INTO keywords (id, term, normalized_term, market_id, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(
      seed.id,
      seed.term,
      seed.normalizedTerm,
      seed.marketId ?? null,
      '2026-12-01T00:00:00.000Z',
    );
}

interface ObservationSeed {
  id: string;
  keywordId: string;
  observedAt: string;
  searchVolume?: number;
  trendIndex?: number;
  evidenceId?: string;
}

function insertObservation(seed: ObservationSeed): void {
  handle.sqlite
    .prepare(
      `INSERT INTO keyword_observations
         (id, keyword_id, observed_at, search_volume, trend_index, source_id, evidence_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      seed.id,
      seed.keywordId,
      seed.observedAt,
      seed.searchVolume ?? null,
      seed.trendIndex ?? null,
      'google_trends',
      seed.evidenceId ?? null,
      '2026-12-01T00:00:00.000Z',
    );
}

interface TrendSeed {
  id: string;
  keywordId: string;
  periodStart: string;
  periodEnd: string;
  value: number;
  evidenceId?: string;
}

function insertTrend(seed: TrendSeed): void {
  handle.sqlite
    .prepare(
      `INSERT INTO trend_observations
         (id, keyword_id, period_start, period_end, value, source_id, evidence_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      seed.id,
      seed.keywordId,
      seed.periodStart,
      seed.periodEnd,
      seed.value,
      'google_trends',
      seed.evidenceId ?? null,
      '2026-12-01T00:00:00.000Z',
    );
}

function seedCorpus(): void {
  insertKeyword({ id: 'kw-us-1', term: 'Wall Art', normalizedTerm: 'wall art', marketId: 'US' });
  insertKeyword({ id: 'kw-us-2', term: 'Desk Lamp', normalizedTerm: 'desk lamp', marketId: 'US' });
  insertKeyword({ id: 'kw-de-1', term: 'Wandkunst', normalizedTerm: 'wandkunst', marketId: 'DE' });
  insertKeyword({ id: 'kw-untagged', term: 'Mug', normalizedTerm: 'mug' });

  insertObservation({
    id: 'obs-us-1-old',
    keywordId: 'kw-us-1',
    observedAt: '2026-11-01T00:00:00.000Z',
    searchVolume: 1200,
    trendIndex: 41.5,
    evidenceId: 'ev-1',
  });
  insertObservation({
    id: 'obs-us-1-new',
    keywordId: 'kw-us-1',
    observedAt: '2026-12-01T00:00:00.000Z',
  });
  insertObservation({
    id: 'obs-de-1',
    keywordId: 'kw-de-1',
    observedAt: '2026-12-02T00:00:00.000Z',
    trendIndex: 12,
  });

  insertTrend({
    id: 'trend-us-1-old',
    keywordId: 'kw-us-1',
    periodStart: '2026-10-01T00:00:00.000Z',
    periodEnd: '2026-10-31T00:00:00.000Z',
    value: 30,
    evidenceId: 'ev-2',
  });
  insertTrend({
    id: 'trend-us-1-new',
    keywordId: 'kw-us-1',
    periodStart: '2026-12-01T00:00:00.000Z',
    periodEnd: '2026-12-31T00:00:00.000Z',
    value: 55.5,
  });
  insertTrend({
    id: 'trend-de-1',
    keywordId: 'kw-de-1',
    periodStart: '2026-12-01T00:00:00.000Z',
    periodEnd: '2026-12-31T00:00:00.000Z',
    value: 10,
  });
}

describe('KeywordRepository', () => {
  it('lists keywords deterministically and filters by market', () => {
    seedCorpus();
    const repository = new KeywordRepository(handle.db);

    const all = repository.listKeywords();
    expect(all.map((keyword) => keyword.id)).toEqual([
      'kw-us-2',
      'kw-untagged',
      'kw-us-1',
      'kw-de-1',
    ]);
    for (const keyword of all) {
      expect(KeywordSchema.parse(keyword)).toEqual(keyword);
    }

    expect(repository.listKeywords('US').map((keyword) => keyword.id)).toEqual([
      'kw-us-2',
      'kw-us-1',
    ]);
    expect(repository.listKeywords('unknown')).toEqual([]);
    expect(repository.listKeywords()).toHaveLength(4);
  });

  it('counts keywords nationally and per market', () => {
    seedCorpus();
    const repository = new KeywordRepository(handle.db);

    expect(repository.countKeywords()).toBe(4);
    expect(repository.countKeywords('US')).toBe(2);
    expect(repository.countKeywords('DE')).toBe(1);
    expect(repository.countKeywords('FR')).toBe(0);
  });

  it('lists observations newest first and omits unmeasured fields', () => {
    seedCorpus();
    const repository = new KeywordRepository(handle.db);

    const observations = repository.listObservations();
    expect(observations.map((observation) => observation.id)).toEqual([
      'obs-de-1',
      'obs-us-1-new',
      'obs-us-1-old',
    ]);
    for (const observation of observations) {
      expect(KeywordObservationSchema.parse(observation)).toEqual(observation);
    }
    expect(observations[0]).not.toHaveProperty('searchVolume');
    expect(observations[1]).not.toHaveProperty('searchVolume');
    expect(observations[1]).not.toHaveProperty('trendIndex');
    expect(observations[2]).toMatchObject({ searchVolume: 1200, trendIndex: 41.5 });
  });

  it('filters observations and trends by keyword ids and limit', () => {
    seedCorpus();
    const repository = new KeywordRepository(handle.db);

    expect(repository.listObservations(['kw-us-1']).map((observation) => observation.id)).toEqual([
      'obs-us-1-new',
      'obs-us-1-old',
    ]);
    expect(
      repository.listObservations(['kw-us-1'], 1).map((observation) => observation.id),
    ).toEqual(['obs-us-1-new']);
    expect(repository.listObservations(['   '])).toHaveLength(3);

    const trends = repository.listTrends();
    expect(trends.map((trend) => trend.id)).toEqual([
      'trend-de-1',
      'trend-us-1-new',
      'trend-us-1-old',
    ]);
    for (const trend of trends) {
      expect(TrendObservationSchema.parse(trend)).toEqual(trend);
    }
    expect(trends[1]).not.toHaveProperty('evidenceId');
    expect(repository.listTrends({ keywordIds: ['kw-us-1'] })).toHaveLength(2);
    expect(repository.listTrends({ keywordIds: ['kw-us-1'], limit: 1 })).toEqual([
      expect.objectContaining({ id: 'trend-us-1-new' }),
    ]);
    expect(repository.listTrends({ keywordIds: ['missing'] })).toEqual([]);
  });

  it('ensures one keyword per normalized term and market', () => {
    const repository = new KeywordRepository(handle.db);

    const first = repository.ensureKeyword('  Stoneware   Mug ', 'US');
    const second = repository.ensureKeyword('stoneware mug', 'US');

    expect(second.id).toBe(first.id);
    expect(first.normalizedTerm).toBe('stoneware mug');
    expect(second.normalizedTerm).toBe('stoneware mug');
    expect(repository.findById(first.id)?.term).toBe('Stoneware   Mug');
    expect(repository.countKeywords('US')).toBe(1);
    expect(repository.findById('missing')).toBeUndefined();
  });

  it('treats a missing market as its own keyword scope', () => {
    const repository = new KeywordRepository(handle.db);

    const us = repository.ensureKeyword('stoneware mug', 'US');
    const untagged = repository.ensureKeyword('  STONEWARE   MUG  ');
    const replay = repository.ensureKeyword('stoneware mug');

    expect(untagged.id).not.toBe(us.id);
    expect(replay.id).toBe(untagged.id);
    expect(untagged.marketId).toBeUndefined();
    expect(repository.countKeywords()).toBe(2);
  });

  it('treats a blank market as the untagged keyword scope', () => {
    const repository = new KeywordRepository(handle.db);

    const untagged = repository.ensureKeyword('stoneware mug');
    const blank = repository.ensureKeyword('stoneware mug', '   ');
    const us = repository.ensureKeyword('stoneware mug', 'US');

    expect(blank.id).toBe(untagged.id);
    expect(blank.marketId).toBeUndefined();
    expect(blank.id).not.toBe(us.id);
    expect(repository.countKeywords()).toBe(2);
  });

  it('returns an existing keyword row instead of its derived id', () => {
    insertKeyword({ id: 'kw-us-1', term: 'Wall Art', normalizedTerm: 'wall art', marketId: 'US' });
    const repository = new KeywordRepository(handle.db);

    expect(repository.ensureKeyword('wall art', 'US').id).toBe('kw-us-1');
    expect(repository.countKeywords('US')).toBe(1);
  });

  it('rejects an empty keyword term', () => {
    const repository = new KeywordRepository(handle.db);
    expect(() => repository.ensureKeyword('   ', 'US')).toThrow(/must not be empty/i);
  });

  it('returns empty collections on an empty database', () => {
    const repository = new KeywordRepository(handle.db);

    expect(repository.listKeywords()).toEqual([]);
    expect(repository.countKeywords()).toBe(0);
    expect(repository.listObservations()).toEqual([]);
    expect(repository.listTrends()).toEqual([]);
  });

  it('records keyword observations and omits unmeasured optional fields', () => {
    const keyword = new KeywordRepository(handle.db).ensureKeyword('ceramic mug', 'US');
    const repository = new KeywordRepository(handle.db);

    const full = repository.recordKeywordObservation({
      id: 'obs-full',
      keywordId: keyword.id,
      observedAt: '2026-11-01T00:00:00.000Z',
      searchVolume: 120,
      trendIndex: 41.5,
      sourceId: 'google_trends',
      evidenceId: 'ev-1',
      createdAt: '2026-12-01T00:00:00.000Z',
    });
    expect(KeywordObservationSchema.parse(full)).toEqual(full);
    expect(full).toMatchObject({
      id: 'obs-full',
      searchVolume: 120,
      trendIndex: 41.5,
      evidenceId: 'ev-1',
    });

    const sparse = repository.recordKeywordObservation({
      id: 'obs-sparse',
      keywordId: keyword.id,
      observedAt: '2026-10-01T00:00:00.000Z',
      sourceId: 'manual',
    });
    expect(KeywordObservationSchema.parse(sparse)).toEqual(sparse);
    expect(sparse).not.toHaveProperty('searchVolume');
    expect(sparse).not.toHaveProperty('trendIndex');
    expect(sparse).not.toHaveProperty('evidenceId');
    expect(sparse.sourceId).toBe('manual');

    expect(repository.listObservations([keyword.id]).map((row) => row.id)).toEqual([
      'obs-full',
      'obs-sparse',
    ]);
  });

  it('records trend observations with and without evidence', () => {
    const keyword = new KeywordRepository(handle.db).ensureKeyword('ceramic mug', 'US');
    const repository = new KeywordRepository(handle.db);

    const full = repository.recordTrendObservation({
      id: 'trend-full',
      keywordId: keyword.id,
      periodStart: '2026-10-01T00:00:00.000Z',
      periodEnd: '2026-10-31T00:00:00.000Z',
      value: 55.5,
      sourceId: 'google_trends',
      evidenceId: 'ev-2',
      createdAt: '2026-12-01T00:00:00.000Z',
    });
    expect(TrendObservationSchema.parse(full)).toEqual(full);
    expect(full).toMatchObject({ id: 'trend-full', value: 55.5, evidenceId: 'ev-2' });

    const sparse = repository.recordTrendObservation({
      id: 'trend-sparse',
      keywordId: keyword.id,
      periodStart: '2026-11-01T00:00:00.000Z',
      periodEnd: '2026-11-30T00:00:00.000Z',
      value: 0,
      sourceId: 'manual',
    });
    expect(TrendObservationSchema.parse(sparse)).toEqual(sparse);
    expect(sparse).not.toHaveProperty('evidenceId');

    expect(repository.listTrends({ keywordIds: [keyword.id] }).map((row) => row.id)).toEqual([
      'trend-sparse',
      'trend-full',
    ]);
  });

  it('treats repeated keyword observation writes as idempotent', () => {
    const keyword = new KeywordRepository(handle.db).ensureKeyword('ceramic mug', 'US');
    const repository = new KeywordRepository(handle.db);
    const first = repository.recordKeywordObservation({
      id: 'obs-1',
      keywordId: keyword.id,
      observedAt: '2026-11-01T00:00:00.000Z',
      searchVolume: 120,
      sourceId: 'google_trends',
      evidenceId: 'ev-1',
      createdAt: '2026-12-01T00:00:00.000Z',
    });

    const repeated = repository.recordKeywordObservation({
      id: 'obs-2',
      keywordId: keyword.id,
      observedAt: '2026-11-01T00:00:00.000Z',
      searchVolume: 120,
      sourceId: 'google_trends',
      evidenceId: 'ev-1',
      createdAt: '2026-12-02T00:00:00.000Z',
    });
    expect(repeated).toEqual(first);

    const sameIdRetry = repository.recordKeywordObservation({
      id: 'obs-1',
      keywordId: keyword.id,
      observedAt: '2026-11-01T00:00:00.000Z',
      searchVolume: 999,
      sourceId: 'google_trends',
      evidenceId: 'ev-1',
    });
    expect(sameIdRetry).toEqual(first);
    expect(repository.listObservations([keyword.id])).toHaveLength(1);
  });

  it('treats repeated trend observation writes as idempotent', () => {
    const keyword = new KeywordRepository(handle.db).ensureKeyword('ceramic mug', 'US');
    const repository = new KeywordRepository(handle.db);
    const first = repository.recordTrendObservation({
      id: 'trend-1',
      keywordId: keyword.id,
      periodStart: '2026-10-01T00:00:00.000Z',
      periodEnd: '2026-10-31T00:00:00.000Z',
      value: 55,
      sourceId: 'google_trends',
      evidenceId: 'ev-2',
      createdAt: '2026-12-01T00:00:00.000Z',
    });

    const repeated = repository.recordTrendObservation({
      id: 'trend-2',
      keywordId: keyword.id,
      periodStart: '2026-10-01T00:00:00.000Z',
      periodEnd: '2026-10-31T00:00:00.000Z',
      value: 55,
      sourceId: 'google_trends',
      evidenceId: 'ev-2',
    });
    expect(repeated).toEqual(first);

    const sameIdRetry = repository.recordTrendObservation({
      id: 'trend-1',
      keywordId: keyword.id,
      periodStart: '2026-10-01T00:00:00.000Z',
      periodEnd: '2026-10-31T00:00:00.000Z',
      value: 99,
      sourceId: 'google_trends',
      evidenceId: 'ev-2',
    });
    expect(sameIdRetry).toEqual(first);
    expect(repository.listTrends({ keywordIds: [keyword.id] })).toHaveLength(1);
  });
});

describe('KeywordRepository trend upsert and evidence', () => {
  it('writes evidence + observation atomically and is idempotent/updates on changed value', () => {
    const localHandle = createDatabase({ path: ':memory:', runMigrations: true });
    try {
      const repository = new KeywordRepository(localHandle.db);
      const keyword = repository.ensureKeyword('ceramic mug', 'US');
      const base = {
        id: 'kwo-1',
        keywordId: keyword.id,
        observedAt: '2026-01-01T00:00:00.000Z',
        searchVolume: 120,
        sourceId: 'manual',
        createdAt: '2026-01-01T00:00:00.000Z',
        evidence: {
          id: 'ev-kwo-1',
          sourceType: 'user_provided' as const,
          sourceId: 'manual',
          observedAt: '2026-01-01T00:00:00.000Z',
          collectedAt: '2026-01-01T00:00:00.000Z',
          fieldPath: 'keyword_observation',
          normalizedValue: '{"searchVolume":120}',
          methodology: 'manual import',
          metadata: { keyword: 'ceramic mug', marketId: 'US' },
        },
      };
      expect(repository.upsertKeywordObservations([{ ...base, evidenceId: 'ev-kwo-1' }])).toEqual({
        inserted: 1,
        updated: 0,
        unchanged: 0,
      });
      expect(repository.findEvidenceSourceTypes(['ev-kwo-1'])).toEqual({
        'ev-kwo-1': 'user_provided',
      });
      expect(repository.upsertKeywordObservations([{ ...base, evidenceId: 'ev-kwo-1' }])).toEqual({
        inserted: 0,
        updated: 0,
        unchanged: 1,
      });
      const changed = repository.upsertKeywordObservations([
        {
          ...base,
          searchVolume: 180,
          evidenceId: 'ev-kwo-2',
          evidence: { ...base.evidence, id: 'ev-kwo-2', normalizedValue: '{"searchVolume":180}' },
        },
      ]);
      expect(changed).toEqual({ inserted: 0, updated: 1, unchanged: 0 });
      const rows = repository.listObservations([keyword.id]);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ id: 'kwo-1', searchVolume: 180, evidenceId: 'ev-kwo-2' });
    } finally {
      localHandle.close();
    }
  });

  it('summarizes observed keyword trend sources for the source catalog', () => {
    const repository = new KeywordRepository(handle.db);
    const keyword = repository.ensureKeyword('mug', 'US');
    repository.recordTrendObservation({
      id: 'tro-1',
      keywordId: keyword.id,
      periodStart: '2026-01-01T00:00:00.000Z',
      periodEnd: '2026-01-07T00:00:00.000Z',
      value: 42,
      sourceId: 'manual',
      evidenceId: 'ev-1',
    });
    expect(repository.summarizeTrendSources()).toEqual([
      expect.objectContaining({
        sourceId: 'manual',
        keywordCount: 1,
        pointCount: 1,
        units: ['trendIndex'],
      }),
    ]);
  });
});
