import type { Evidence, SocialPlatform } from '@product-scout/contracts';
import { describe, expect, it, vi } from 'vitest';

import type {
  SocialCommentRecord,
  SocialMetricRecord,
  SocialPostRecord,
  SocialServicePort,
  SocialSignalRecord,
  SocialTrendRecord,
} from '../services.ts';
import { createFakeServices, NOW } from '../testing.ts';
import { createToolRegistry } from './index.ts';

const testPostA: SocialPostRecord = {
  id: 'sp-1',
  platform: 'tiktok',
  externalId: 'tt-1',
  kind: 'video',
  url: 'https://example.com/tt-1',
  title: 'Cozy desk setup',
  text: 'A cozy desk setup for small apartments',
  publishedAt: '2026-12-01T00:00:00.000Z',
  firstSeenAt: '2026-12-02T00:00:00.000Z',
  lastSeenAt: '2026-12-02T00:00:00.000Z',
  authorHandle: 'desk.maker',
  attributes: {},
  qualityFlags: [],
  evidenceId: 'soc-ev-post-1',
};

const testPostB: SocialPostRecord = {
  id: 'sp-2',
  platform: 'pinterest',
  externalId: 'pin-1',
  kind: 'pin',
  url: 'https://example.com/pin-1',
  title: 'Botanical wall art pin',
  publishedAt: '2026-12-03T00:00:00.000Z',
  firstSeenAt: '2026-12-03T00:00:00.000Z',
  lastSeenAt: '2026-12-03T00:00:00.000Z',
  attributes: {},
  qualityFlags: [],
  evidenceId: 'soc-ev-post-2',
};

const testMetricA: SocialMetricRecord = {
  id: 'sm-1',
  postId: 'sp-1',
  observedAt: '2026-12-02T00:00:00.000Z',
  collectedAt: '2026-12-02T00:00:00.000Z',
  viewCount: 1000,
  likeCount: 50,
  commentCount: 4,
  sourceRunId: 'run-1',
  evidenceId: 'soc-ev-metric-1',
};

const testCommentA: SocialCommentRecord = {
  id: 'sc-1',
  postId: 'sp-1',
  platform: 'tiktok',
  externalId: 'tt-comment-1',
  authorHandle: 'leaky.lid',
  text: 'The lid leaks after two weeks',
  publishedAt: '2026-12-02T01:00:00.000Z',
  collectedAt: '2026-12-02T02:00:00.000Z',
  evidenceId: 'soc-ev-comment-1',
};

const testCommentB: SocialCommentRecord = {
  id: 'sc-2',
  postId: 'sp-2',
  platform: 'pinterest',
  externalId: 'pin-comment-1',
  parentId: 'pin-comment-0',
  text: 'Mine leaks too',
  collectedAt: '2026-12-02T02:00:00.000Z',
  evidenceId: 'soc-ev-comment-2',
};

const testSignal: SocialSignalRecord = {
  id: 'ss-1',
  subjectType: 'listing',
  subjectId: 'l1',
  platform: 'tiktok',
  signalType: 'demand',
  score: 0.7,
  confidence: 0.8,
  sampleSize: 12,
  windowFrom: '2026-11-01T00:00:00.000Z',
  windowTo: '2026-12-01T00:00:00.000Z',
  methodology: 'social-demand-v1',
  version: 'v1',
  computedAt: '2026-12-08T00:00:00.000Z',
  evidenceIds: ['soc-ev-post-1', 'soc-ev-metric-1'],
  createdAt: NOW,
};

const testTrend: SocialTrendRecord = {
  id: 'tr-1',
  platform: 'tiktok',
  provider: 'chrome-extension',
  term: '#cozydesk',
  termKind: 'hashtag',
  region: 'US',
  granularity: 'day',
  observedAt: '2026-12-01T00:00:00.000Z',
  rank: 3,
  value: 1200,
  changePct: 12.5,
  sourceRunId: 'run-1',
  evidenceId: 'soc-ev-trend-1',
  createdAt: NOW,
};

function createFakeSocial(overrides: Partial<SocialServicePort> = {}): SocialServicePort {
  const metricsByPost: Record<string, SocialMetricRecord[]> = { 'sp-1': [testMetricA] };
  return {
    posts: {
      // Mirrors the repository: platform narrows the match set in SQL, so the
      // limit applies to posts of that platform only.
      search: (query, limit = 20, platform) =>
        [testPostA, testPostB]
          .filter((post) =>
            `${post.title ?? ''}\n${post.text ?? ''}`.toLowerCase().includes(query.toLowerCase()),
          )
          .filter((post) => platform === undefined || post.platform === platform)
          .slice(0, limit),
      listByPlatform: (platform, limit = 20) =>
        [testPostA, testPostB].filter((post) => post.platform === platform).slice(0, limit),
      findByPlatformExternalId: (platform, externalId) =>
        [testPostA, testPostB].find(
          (post) => post.platform === platform && post.externalId === externalId,
        ),
    },
    comments: {
      // Same contract as the post search: platform narrows before the limit.
      search: (query, limit = 20, platform) =>
        [testCommentA, testCommentB]
          .filter((comment) => (comment.text ?? '').toLowerCase().includes(query.toLowerCase()))
          .filter((comment) => platform === undefined || comment.platform === platform)
          .slice(0, limit),
      listByPost: (postId, limit = 20) =>
        [testCommentA, testCommentB].filter((comment) => comment.postId === postId).slice(0, limit),
    },
    metrics: {
      latestForPost: (postId) => metricsByPost[postId]?.[0],
      listForPost: (postId, limit = 100) => (metricsByPost[postId] ?? []).slice(0, limit),
    },
    signals: {
      listLatestForSubject: (subjectType, subjectId, options = {}) =>
        [testSignal].filter(
          (signal) =>
            signal.subjectType === subjectType &&
            signal.subjectId === subjectId &&
            (options.platform === undefined || signal.platform === options.platform),
        ),
    },
    trends: {
      listLatest: (query = {}) =>
        [testTrend]
          .filter(
            (point) =>
              (query.platform === undefined || point.platform === query.platform) &&
              (query.provider === undefined || point.provider === query.provider) &&
              (query.term === undefined || point.term === query.term) &&
              (query.region === undefined || point.region === query.region) &&
              (query.granularity === undefined || point.granularity === query.granularity),
          )
          .slice(0, query.limit ?? 200),
    },
    ...overrides,
  };
}

function servicesWithSocial(overrides: Partial<SocialServicePort> = {}) {
  return createFakeServices({ social: createFakeSocial(overrides) });
}

/** Comment A also has a metrics evidence row keyed by its platform-native id. */
const testCommentMetricEvidence: Evidence = {
  id: 'soc-ev-comment-metric-1',
  sourceType: 'user_provided',
  sourceId: 'comment:tiktok:tt-comment-1',
  collectedAt: '2026-12-02T02:00:00.000Z',
  metadata: {},
};

function servicesWithCommentMetricEvidence() {
  return createFakeServices({
    social: createFakeSocial(),
    evidence: {
      findById: () => undefined,
      findByIds: () => [],
      listBySource: (sourceType, sourceId) =>
        sourceType === 'user_provided' && sourceId === testCommentMetricEvidence.sourceId
          ? [testCommentMetricEvidence]
          : [],
    },
  });
}

describe('social tools', () => {
  it('searches posts by query and returns engagement plus evidence', async () => {
    const registry = createToolRegistry(servicesWithSocial());
    const result = (await registry.call('search_social_posts', { query: 'desk' }, {})) as {
      status: string;
      items: Array<{
        id: string;
        engagement?: { viewCount?: number };
        evidenceIds: string[];
      }>;
      evidenceIds: string[];
      total: number;
    };

    expect(result.status).toBe('ok');
    expect(result.total).toBe(1);
    expect(result.items[0]).toMatchObject({
      id: testPostA.id,
      engagement: { viewCount: 1000 },
      evidenceIds: ['soc-ev-post-1', 'soc-ev-metric-1'],
    });
    expect(result.evidenceIds).toEqual(['soc-ev-post-1', 'soc-ev-metric-1']);
  });

  it('lists platform posts and applies the kind filter', async () => {
    const registry = createToolRegistry(servicesWithSocial());
    const result = (await registry.call(
      'search_social_posts',
      { platform: 'pinterest', kind: 'pin' },
      {},
    )) as { status: string; items: Array<{ id: string }> };

    expect(result.status).toBe('ok');
    expect(result.items.map((item) => item.id)).toEqual([testPostB.id]);
  });

  it('applies the platform filter before the post limit', async () => {
    const leakyTiktok: SocialPostRecord = {
      ...testPostA,
      id: 'sp-leak-tt',
      externalId: 'tt-leak-1',
      title: 'Leaky travel mug',
      text: 'The travel mug leaks after one trip',
      evidenceId: 'soc-ev-leak-tt',
    };
    const leakyPinterest: SocialPostRecord = {
      ...testPostB,
      id: 'sp-leak-pin',
      externalId: 'pin-leak-1',
      title: 'Leaky travel mug pin',
      text: 'The travel mug leaks after one trip',
      evidenceId: 'soc-ev-leak-pin',
    };
    const search = vi.fn((query: string, limit = 20, platform?: SocialPlatform) =>
      [leakyTiktok, leakyPinterest]
        .filter((post) =>
          `${post.title ?? ''}\n${post.text ?? ''}`.toLowerCase().includes(query.toLowerCase()),
        )
        .filter((post) => platform === undefined || post.platform === platform)
        .slice(0, limit),
    );
    const registry = createToolRegistry(
      servicesWithSocial({ posts: { ...createFakeSocial().posts, search } }),
    );

    // The TikTok post ranks first; filtering after a limit of 1 would hide the
    // Pinterest post even though it is the only one on the requested platform.
    const result = (await registry.call(
      'search_social_posts',
      { query: 'leaks', platform: 'pinterest', limit: 1 },
      {},
    )) as { status: string; items: Array<{ id: string }> };

    expect(result.status).toBe('ok');
    expect(result.items.map((item) => item.id)).toEqual([leakyPinterest.id]);
    expect(search).toHaveBeenCalledWith('leaks', 1, 'pinterest');
  });

  it('reports a tombstoned post as not_found without fabricating it', async () => {
    const registry = createToolRegistry(
      servicesWithSocial({
        posts: { ...createFakeSocial().posts, search: () => [] },
      }),
    );

    const result = (await registry.call('search_social_posts', { query: 'removed' }, {})) as {
      status: string;
      items: unknown[];
      total: number;
      evidenceIds: string[];
    };

    expect(result).toMatchObject({ status: 'not_found', items: [], total: 0, evidenceIds: [] });
  });

  it('returns not_found with a warning when filters match nothing', async () => {
    const registry = createToolRegistry(servicesWithSocial());
    const result = (await registry.call(
      'search_social_posts',
      { platform: 'pinterest', kind: 'video' },
      {},
    )) as { status: string; warnings: string[]; evidenceIds: string[] };

    expect(result).toMatchObject({ status: 'not_found', evidenceIds: [] });
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it('is unsupported when the social repositories are absent', async () => {
    const registry = createToolRegistry(createFakeServices());
    const result = (await registry.call('search_social_posts', { query: 'desk' }, {})) as {
      status: string;
      warnings: string[];
      evidenceIds: string[];
      items: unknown[];
    };

    expect(result).toMatchObject({ status: 'unsupported', evidenceIds: [], items: [] });
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it('returns the latest signals per platform and signal type', async () => {
    const registry = createToolRegistry(servicesWithSocial());
    const result = (await registry.call(
      'get_product_social_signals',
      { subjectType: 'listing', subjectId: 'l1' },
      {},
    )) as {
      status: string;
      signals: Array<{
        id: string;
        platform: string;
        signalType: string;
        score?: number;
        window: { from: string; to: string };
        evidenceIds: string[];
      }>;
      evidenceIds: string[];
      count: number;
    };

    expect(result.status).toBe('ok');
    expect(result.count).toBe(1);
    expect(result.signals[0]).toMatchObject({
      id: testSignal.id,
      platform: 'tiktok',
      signalType: 'demand',
      score: 0.7,
      window: { from: testSignal.windowFrom, to: testSignal.windowTo },
    });
    expect(result.evidenceIds).toEqual(testSignal.evidenceIds);
  });

  it('reports missing product signals as not_found', async () => {
    const registry = createToolRegistry(servicesWithSocial());
    const result = (await registry.call(
      'get_product_social_signals',
      { subjectType: 'keyword', subjectId: 'unknown' },
      {},
    )) as { status: string; warnings: string[]; count: number };

    expect(result).toMatchObject({ status: 'not_found', count: 0 });
    expect(result.warnings[0]).toContain('unknown');
  });

  it('returns persisted social trend points', async () => {
    const registry = createToolRegistry(servicesWithSocial());
    const result = (await registry.call(
      'get_social_trends',
      { platform: 'tiktok', term: '#cozydesk', granularity: 'day' },
      {},
    )) as {
      status: string;
      points: Array<{ id: string; term: string; evidenceIds: string[] }>;
      evidenceIds: string[];
    };

    expect(result.status).toBe('ok');
    expect(result.points[0]).toMatchObject({
      id: testTrend.id,
      term: '#cozydesk',
      evidenceIds: ['soc-ev-trend-1'],
    });
    expect(result.evidenceIds).toEqual(['soc-ev-trend-1']);
  });

  it('reports missing trend points as not_found', async () => {
    const registry = createToolRegistry(servicesWithSocial());
    const result = (await registry.call('get_social_trends', { term: '#missing' }, {})) as {
      status: string;
      warnings: string[];
      count: number;
    };

    expect(result).toMatchObject({ status: 'not_found', count: 0 });
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it('is unsupported for signals and trends without the social service', async () => {
    const registry = createToolRegistry(createFakeServices());
    const signals = (await registry.call(
      'get_product_social_signals',
      { subjectType: 'listing', subjectId: 'l1' },
      {},
    )) as { status: string; warnings: string[] };
    const trends = (await registry.call('get_social_trends', {}, {})) as {
      status: string;
      warnings: string[];
    };

    expect(signals.status).toBe('unsupported');
    expect(signals.warnings.length).toBeGreaterThan(0);
    expect(trends.status).toBe('unsupported');
    expect(trends.warnings.length).toBeGreaterThan(0);
  });

  it('searches comments and returns every evidence id behind each one', async () => {
    const registry = createToolRegistry(servicesWithCommentMetricEvidence());
    const result = (await registry.call(
      'search_social_comments',
      { query: 'leaks', limit: 10 },
      {},
    )) as {
      status: string;
      comments: Array<{ id: string; postId: string; evidenceIds: string[] }>;
      evidenceIds: string[];
      count: number;
    };

    expect(result.status).toBe('ok');
    expect(result.count).toBe(2);
    expect(result.comments[0]).toMatchObject({
      id: testCommentA.id,
      postId: testPostA.id,
      evidenceIds: ['soc-ev-comment-1', 'soc-ev-comment-metric-1'],
    });
    expect(result.comments[1]?.evidenceIds).toEqual(['soc-ev-comment-2']);
    expect(result.evidenceIds).toEqual([
      'soc-ev-comment-1',
      'soc-ev-comment-metric-1',
      'soc-ev-comment-2',
    ]);
  });

  it('applies the platform filter before the comment limit', async () => {
    const search = vi.fn((query: string, limit = 20, platform?: SocialPlatform) =>
      [testCommentA, testCommentB]
        .filter((comment) => (comment.text ?? '').toLowerCase().includes(query.toLowerCase()))
        .filter((comment) => platform === undefined || comment.platform === platform)
        .slice(0, limit),
    );
    const registry = createToolRegistry(
      servicesWithSocial({
        comments: { ...createFakeSocial().comments, search },
      }),
    );

    // Comment A (TikTok) ranks first; filtering after the limit would return no
    // Pinterest comment even though one matches.
    const result = (await registry.call(
      'search_social_comments',
      { query: 'leaks', platform: 'pinterest', limit: 1 },
      {},
    )) as { status: string; comments: Array<{ id: string }> };

    expect(result.status).toBe('ok');
    expect(result.comments.map((comment) => comment.id)).toEqual([testCommentB.id]);
    expect(search).toHaveBeenCalledWith('leaks', 1, 'pinterest');
  });

  it('fetches one post first and applies the text query locally', async () => {
    const listByPost = vi.fn((postId: string, limit = 20) =>
      [testCommentA, testCommentB].filter((comment) => comment.postId === postId).slice(0, limit),
    );
    const search = vi.fn(() => [testCommentB]);
    const registry = createToolRegistry(servicesWithSocial({ comments: { search, listByPost } }));

    const result = (await registry.call(
      'search_social_comments',
      { postId: testPostA.id, query: 'leaks', limit: 10 },
      {},
    )) as { status: string; comments: Array<{ id: string }> };

    expect(result.status).toBe('ok');
    expect(result.comments.map((comment) => comment.id)).toEqual([testCommentA.id]);
    expect(listByPost).toHaveBeenCalledWith(testPostA.id, 10);
    expect(search).not.toHaveBeenCalled();
  });

  it('omits comment text when the capture has none', async () => {
    const textlessComment: SocialCommentRecord = {
      id: 'sc-textless',
      postId: testPostA.id,
      platform: 'tiktok',
      externalId: 'tt-comment-textless',
      collectedAt: '2026-12-02T02:00:00.000Z',
      evidenceId: 'soc-ev-comment-textless',
    };
    const registry = createToolRegistry(
      servicesWithSocial({
        comments: {
          search: () => [textlessComment],
          listByPost: () => [textlessComment],
        },
      }),
    );

    const result = (await registry.call(
      'search_social_comments',
      { postId: testPostA.id },
      {},
    )) as { status: string; comments: Array<Record<string, unknown>> };

    expect(result.status).toBe('ok');
    expect(result.comments[0]).not.toHaveProperty('text');
    expect(result.comments[0]?.['evidenceIds']).toEqual(['soc-ev-comment-textless']);
  });

  it('warns when a comment has no evidence at all', async () => {
    const bareComment: SocialCommentRecord = {
      id: 'sc-bare',
      postId: testPostA.id,
      platform: 'tiktok',
      externalId: 'tt-comment-bare',
      text: 'Captured without provenance',
      collectedAt: '2026-12-02T02:00:00.000Z',
    };
    const registry = createToolRegistry(
      servicesWithSocial({
        comments: {
          search: () => [bareComment],
          listByPost: () => [bareComment],
        },
      }),
    );

    const result = (await registry.call(
      'search_social_comments',
      { postId: testPostA.id },
      {},
    )) as { status: string; warnings: string[]; evidenceIds: string[] };

    expect(result.status).toBe('ok');
    expect(result.evidenceIds).toEqual([]);
    expect(result.warnings).toContain(`social comment ${bareComment.id} has no evidence`);
  });

  it('lists the comments of one post and filters by platform', async () => {
    const registry = createToolRegistry(servicesWithSocial());
    const byPost = (await registry.call(
      'search_social_comments',
      { postId: testPostB.id },
      {},
    )) as { status: string; comments: Array<{ id: string }> };

    expect(byPost.status).toBe('ok');
    expect(byPost.comments.map((comment) => comment.id)).toEqual([testCommentB.id]);

    const filtered = (await registry.call(
      'search_social_comments',
      { query: 'leaks', platform: 'pinterest' },
      {},
    )) as { comments: Array<{ id: string }> };

    expect(filtered.comments.map((comment) => comment.id)).toEqual([testCommentB.id]);
  });

  it('reports missing comments as not_found', async () => {
    const registry = createToolRegistry(servicesWithSocial());
    const result = (await registry.call(
      'search_social_comments',
      { query: 'no-such-comment' },
      {},
    )) as { status: string; warnings: string[]; comments: unknown[]; evidenceIds: string[] };

    expect(result).toMatchObject({ status: 'not_found', comments: [], evidenceIds: [] });
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it('requires a query or post id for comment search', async () => {
    const registry = createToolRegistry(servicesWithSocial());
    await expect(registry.call('search_social_comments', {}, {})).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('is unsupported for comments without the social service', async () => {
    const registry = createToolRegistry(createFakeServices());
    const result = (await registry.call('search_social_comments', { query: 'leaks' }, {})) as {
      status: string;
      warnings: string[];
      comments: unknown[];
    };

    expect(result).toMatchObject({ status: 'unsupported', comments: [] });
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it('does not expose import_social_export', async () => {
    const registry = createToolRegistry(servicesWithSocial());
    await expect(registry.call('import_social_export', {})).rejects.toThrow(/unknown tool/i);
  });

  it('keeps the social tools out of the core budget', () => {
    const registry = createToolRegistry(servicesWithSocial(), { toolset: 'core' });
    expect(registry.get('search_social_posts')).toBeUndefined();
    expect(registry.get('search_social_comments')).toBeUndefined();
    expect(registry.get('get_product_social_signals')).toBeUndefined();
    expect(registry.get('get_social_trends')).toBeUndefined();
  });
});
