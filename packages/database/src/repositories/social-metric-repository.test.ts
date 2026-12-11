import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDatabase } from '../client.ts';
import {
  SocialMetricRepository,
  type InsertSocialMetricInput,
} from './social-metric-repository.ts';

let handle: ReturnType<typeof createDatabase>;
let repository: SocialMetricRepository;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  repository = new SocialMetricRepository(handle.db);
});

afterEach(() => {
  handle.close();
});

function metricInput(overrides: Partial<InsertSocialMetricInput> = {}): InsertSocialMetricInput {
  return {
    id: 'metric-1',
    postId: 'post-1',
    observedAt: '2026-12-02T00:00:00.000Z',
    collectedAt: '2026-12-02T00:05:00.000Z',
    viewCount: 1000,
    likeCount: 80,
    commentCount: 12,
    shareCount: 4,
    saveCount: 6,
    repostCount: 3,
    quoteCount: 1,
    score: 42,
    upvoteRatio: 0.87,
    sourceRunId: 'run-1',
    evidenceId: 'evidence-1',
    ...overrides,
  };
}

describe('SocialMetricRepository', () => {
  it('appends a metric snapshot and keeps absent counters undefined', () => {
    const record = repository.insertOrIgnore(
      metricInput({
        id: 'metric-min',
        observedAt: '2026-12-03T00:00:00.000Z',
        viewCount: undefined,
        likeCount: undefined,
        commentCount: undefined,
        shareCount: undefined,
        saveCount: undefined,
        repostCount: undefined,
        quoteCount: undefined,
        score: undefined,
        upvoteRatio: undefined,
        evidenceId: undefined,
      }),
    );

    expect(record).toMatchObject({
      id: 'metric-min',
      postId: 'post-1',
      observedAt: '2026-12-03T00:00:00.000Z',
      sourceRunId: 'run-1',
    });
    expect(record).not.toHaveProperty('viewCount');
    expect(record).not.toHaveProperty('score');
    expect(record).not.toHaveProperty('evidenceId');
  });

  it('ignores a replay of the same post/observedAt pair', () => {
    expect(repository.insertOrIgnore(metricInput())).toBeDefined();
    expect(
      repository.insertOrIgnore(metricInput({ id: 'metric-2', likeCount: 999 })),
    ).toBeUndefined();
    expect(repository.listForPost('post-1')).toHaveLength(1);
    expect(repository.listForPost('post-1')[0]?.likeCount).toBe(80);
  });

  it('lists newest snapshots first and resolves the latest', () => {
    repository.insertOrIgnore(
      metricInput({ id: 'metric-old', observedAt: '2026-12-01T00:00:00.000Z' }),
    );
    repository.insertOrIgnore(
      metricInput({ id: 'metric-new', observedAt: '2026-12-03T00:00:00.000Z' }),
    );
    repository.insertOrIgnore(
      metricInput({
        id: 'metric-other',
        postId: 'post-2',
        observedAt: '2026-12-04T00:00:00.000Z',
      }),
    );

    expect(repository.listForPost('post-1').map((metric) => metric.id)).toEqual([
      'metric-new',
      'metric-old',
    ]);
    expect(repository.listForPost('post-1', 1).map((metric) => metric.id)).toEqual(['metric-new']);
    expect(repository.latestForPost('post-1')?.id).toBe('metric-new');
  });

  it('returns empty results on an empty database', () => {
    expect(repository.latestForPost('post-1')).toBeUndefined();
    expect(repository.listForPost('post-1')).toEqual([]);
  });
});
