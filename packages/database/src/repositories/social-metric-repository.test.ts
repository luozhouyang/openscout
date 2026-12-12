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

  it('inserts a metric batch, skips replays, and returns only inserted rows', () => {
    const first = repository.insertMany([
      metricInput(),
      metricInput({ id: 'metric-2', observedAt: '2026-12-03T00:00:00.000Z' }),
    ]);
    expect(first.map((metric) => metric.id)).toEqual(['metric-1', 'metric-2']);

    const replay = repository.insertMany([
      metricInput({ id: 'metric-1-retry', likeCount: 999 }),
      metricInput({
        id: 'metric-3',
        observedAt: '2026-12-04T00:00:00.000Z',
        likeCount: 200,
      }),
    ]);
    expect(replay.map((metric) => metric.id)).toEqual(['metric-3']);
    expect(repository.listForPost('post-1').map((metric) => metric.id)).toEqual([
      'metric-3',
      'metric-2',
      'metric-1',
    ]);
    expect(
      repository.listForPost('post-1').find((metric) => metric.id === 'metric-1')?.likeCount,
    ).toBe(80);
  });

  it('deduplicates a metric batch by post/observedAt, keeping the last input', () => {
    const records = repository.insertMany([
      metricInput({ id: 'metric-first', likeCount: 10 }),
      metricInput({ id: 'metric-second', likeCount: 99 }),
      metricInput({ id: 'metric-other', observedAt: '2026-12-03T00:00:00.000Z' }),
    ]);

    expect(records.map((metric) => metric.id)).toEqual(['metric-second', 'metric-other']);
    expect(records[0]?.likeCount).toBe(99);
    expect(repository.listForPost('post-1')).toHaveLength(2);
    expect(
      repository.listForPost('post-1').find((metric) => metric.id === 'metric-second')?.likeCount,
    ).toBe(99);
  });

  it('lists metrics for a set of posts grouped by post id and newest first', () => {
    repository.insertMany([
      metricInput({ id: 'm-a-old', postId: 'post-a', observedAt: '2026-12-01T00:00:00.000Z' }),
      metricInput({ id: 'm-a-new', postId: 'post-a', observedAt: '2026-12-03T00:00:00.000Z' }),
      metricInput({ id: 'm-b', postId: 'post-b', observedAt: '2026-12-02T00:00:00.000Z' }),
      metricInput({ id: 'm-c', postId: 'post-c', observedAt: '2026-12-02T00:00:00.000Z' }),
    ]);

    expect(
      repository.listByPostIds(['post-b', 'post-a', 'post-a']).map((metric) => metric.id),
    ).toEqual(['m-a-new', 'm-a-old', 'm-b']);
    expect(repository.listByPostIds([])).toEqual([]);
  });

  it('joins a caller transaction when inserting a metric batch', () => {
    expect(() =>
      handle.db.transaction((tx) => {
        repository.insertMany([metricInput()], tx);
        throw new Error('rollback');
      }),
    ).toThrow('rollback');
    expect(repository.listForPost('post-1')).toEqual([]);
  });

  it('returns empty results on an empty database', () => {
    expect(repository.latestForPost('post-1')).toBeUndefined();
    expect(repository.listForPost('post-1')).toEqual([]);
    expect(repository.insertMany([])).toEqual([]);
    expect(repository.listByPostIds([])).toEqual([]);
  });
});
