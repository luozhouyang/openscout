import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDatabase } from '../client.ts';
import { KeywordMetricEstimateRepository } from './keyword-metric-estimate-repository.ts';

let handle: ReturnType<typeof createDatabase>;
let metrics: KeywordMetricEstimateRepository;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  metrics = new KeywordMetricEstimateRepository(handle.db, () => '2026-12-06T00:00:00.000Z');
});

afterEach(() => {
  handle.close();
});

const BASE = {
  sourceId: 'manual-export',
  method: 'manual csv',
} as const;

describe('KeywordMetricEstimateRepository', () => {
  it('inserts idempotently, updates changed rows and reports counts', () => {
    const first = metrics.saveMany([
      {
        ...BASE,
        id: 'm1',
        keywordId: 'k1',
        metric: 'search_volume',
        value: 100,
        observedAt: '2026-12-01T00:00:00.000Z',
        createdAt: '2026-12-01T00:00:00.000Z',
      },
      {
        ...BASE,
        id: 'm3',
        keywordId: 'k1',
        metric: 'trend_index',
        value: 55.5,
        unit: 'index',
        observedAt: '2026-12-03T00:00:00.000Z',
        confidence: 0.8,
        evidenceId: 'ev-1',
        createdAt: '2026-12-03T00:00:00.000Z',
      },
    ]);
    expect(first).toEqual({ inserted: 2, updated: 0, unchanged: 0 });

    const replay = metrics.saveMany([
      {
        ...BASE,
        id: 'm1',
        keywordId: 'k1',
        metric: 'search_volume',
        value: 100,
        observedAt: '2026-12-01T00:00:00.000Z',
        createdAt: '2026-12-01T00:00:00.000Z',
      },
      {
        ...BASE,
        id: 'm3',
        keywordId: 'k1',
        metric: 'trend_index',
        value: 55.5,
        unit: 'index',
        observedAt: '2026-12-03T00:00:00.000Z',
        confidence: 0.8,
        evidenceId: 'ev-1',
        createdAt: '2026-12-03T00:00:00.000Z',
      },
    ]);
    expect(replay).toEqual({ inserted: 0, updated: 0, unchanged: 2 });

    const updated = metrics.saveMany([
      {
        ...BASE,
        id: 'm1',
        keywordId: 'k1',
        metric: 'search_volume',
        value: 150,
        observedAt: '2026-12-01T00:00:00.000Z',
        createdAt: '2026-12-01T00:00:00.000Z',
      },
    ]);
    expect(updated).toEqual({ inserted: 0, updated: 1, unchanged: 0 });
    expect(metrics.listByKeyword('k1')[1]).toMatchObject({ id: 'm1', value: 150 });
    expect(metrics.listByKeyword('k1')[0]).toMatchObject({
      id: 'm3',
      value: 55.5,
      unit: 'index',
      confidence: 0.8,
      evidenceId: 'ev-1',
    });
  });

  it('lists by keyword newest first and returns the latest estimate per metric', () => {
    metrics.saveMany([
      {
        ...BASE,
        id: 'm1',
        keywordId: 'k1',
        metric: 'search_volume',
        value: 100,
        observedAt: '2026-12-01T00:00:00.000Z',
        createdAt: '2026-12-01T00:00:00.000Z',
      },
      {
        ...BASE,
        id: 'm2',
        keywordId: 'k1',
        metric: 'search_volume',
        value: 120,
        observedAt: '2026-12-05T00:00:00.000Z',
        createdAt: '2026-12-05T00:00:00.000Z',
      },
      {
        ...BASE,
        id: 'm3',
        keywordId: 'k1',
        metric: 'trend_index',
        value: 55.5,
        observedAt: '2026-12-03T00:00:00.000Z',
        createdAt: '2026-12-03T00:00:00.000Z',
      },
      {
        ...BASE,
        id: 'm4',
        keywordId: 'k2',
        metric: 'competition',
        value: 0.4,
        observedAt: '2026-12-02T00:00:00.000Z',
        createdAt: '2026-12-02T00:00:00.000Z',
      },
    ]);

    expect(metrics.listByKeyword('k1').map((row) => row.id)).toEqual(['m2', 'm3', 'm1']);
    expect(metrics.listByKeyword('k1', 1).map((row) => row.id)).toEqual(['m2']);

    const latest = metrics.latestByKeywordIds(['k1', 'k2']);
    expect(latest.map((row) => row.id)).toEqual(['m2', 'm3', 'm4']);
    expect(metrics.latestByKeywordIds([])).toEqual([]);
  });
});
