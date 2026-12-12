import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDatabase } from '../client.ts';
import {
  SocialTrendRepository,
  type UpsertSocialTrendPointInput,
} from './social-trend-repository.ts';

let handle: ReturnType<typeof createDatabase>;
let repository: SocialTrendRepository;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  repository = new SocialTrendRepository(handle.db);
});

afterEach(() => {
  handle.close();
});

function trendInput(
  overrides: Partial<UpsertSocialTrendPointInput> = {},
): UpsertSocialTrendPointInput {
  return {
    id: 'trend-1',
    platform: 'tiktok',
    provider: 'chrome-extension',
    term: 'linen tote',
    termKind: 'keyword',
    observedAt: '2026-12-02T00:00:00.000Z',
    rank: 3,
    value: 72.5,
    changePct: 12.4,
    sourceRunId: 'run-1',
    evidenceId: 'evidence-1',
    createdAt: '2026-12-02T00:05:00.000Z',
    ...overrides,
  };
}

describe('SocialTrendRepository', () => {
  it('inserts points with region and granularity defaults', () => {
    const [record] = repository.upsertPoints([trendInput()]);

    expect(record).toMatchObject({
      id: 'trend-1',
      platform: 'tiktok',
      provider: 'chrome-extension',
      term: 'linen tote',
      termKind: 'keyword',
      region: '*',
      granularity: 'day',
      observedAt: '2026-12-02T00:00:00.000Z',
      rank: 3,
      value: 72.5,
    });
    expect(repository.listLatest()).toHaveLength(1);
  });

  it('returns the stored row when the identity is replayed', () => {
    repository.upsertPoints([trendInput()]);
    const [replay] = repository.upsertPoints([
      trendInput({ id: 'trend-new-id', rank: 1, value: 99, createdAt: '2026-12-09T00:00:00.000Z' }),
    ]);

    expect(replay?.id).toBe('trend-1');
    expect(replay?.rank).toBe(3);
    expect(replay?.value).toBe(72.5);
    expect(repository.listLatest()).toHaveLength(1);
  });

  it('finds a stored point by id for an idempotent retry', () => {
    const [record] = repository.upsertPoints([trendInput()]);

    expect(repository.findById('trend-1')).toEqual(record);
    expect(repository.findById('trend-missing')).toBeUndefined();
  });

  it('treats region and granularity as part of the identity', () => {
    repository.upsertPoints([trendInput()]);
    repository.upsertPoints([
      trendInput({ id: 'trend-region', region: 'US' }),
      trendInput({ id: 'trend-week', granularity: 'week' }),
    ]);

    expect(
      repository
        .listLatest()
        .map((point) => point.id)
        .sort(),
    ).toEqual(['trend-1', 'trend-region', 'trend-week']);
  });

  it('lists newest observed first with deterministic filters and limit', () => {
    repository.upsertPoints([
      trendInput({ id: 'trend-b', observedAt: '2026-12-03T00:00:00.000Z', term: 'mug' }),
      trendInput({ id: 'trend-a', observedAt: '2026-12-03T00:00:00.000Z', term: 'tote' }),
      trendInput({ id: 'trend-old', observedAt: '2026-12-01T00:00:00.000Z' }),
      trendInput({
        id: 'trend-pinterest',
        platform: 'pinterest',
        provider: 'pinterest-trends',
        termKind: 'hashtag',
        observedAt: '2026-12-04T00:00:00.000Z',
      }),
    ]);

    expect(repository.listLatest().map((point) => point.id)).toEqual([
      'trend-pinterest',
      'trend-b',
      'trend-a',
      'trend-old',
    ]);
    expect(repository.listLatest({ platform: 'tiktok' })).toHaveLength(3);
    expect(repository.listLatest({ provider: 'pinterest-trends' })).toHaveLength(1);
    expect(repository.listLatest({ termKind: 'hashtag' })).toHaveLength(1);
    expect(repository.listLatest({ term: 'mug' }).map((point) => point.id)).toEqual(['trend-b']);
    expect(repository.listLatest({ granularity: 'day' })).toHaveLength(4);
    expect(repository.listLatest({ granularity: 'week' })).toEqual([]);
    expect(repository.listLatest({ limit: 2 }).map((point) => point.id)).toEqual([
      'trend-pinterest',
      'trend-b',
    ]);
  });

  it('returns an empty list for an empty batch or database', () => {
    expect(repository.upsertPoints([])).toEqual([]);
    expect(repository.listLatest()).toEqual([]);
  });
});
