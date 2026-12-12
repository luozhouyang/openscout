import { createCoreContainer, type SocialCaptureTransport } from '@product-scout/core';
import type {
  SocialCaptureBatchPayload,
  SocialCaptureComment,
  SocialCaptureRecord,
  SocialCaptureTask,
  SocialPlatform,
} from '@product-scout/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createTestDatabase } from '../fixtures/database/seed.ts';

const NOW = '2026-12-12T00:00:00.000Z';
const POST_URL = 'https://www.reddit.com/r/demo/comments/r-1/';
const SEARCH_URL = 'https://www.reddit.com/r/demo/';

function redditPost(
  externalId = 'r-1',
  overrides: Partial<SocialCaptureRecord> = {},
): SocialCaptureRecord {
  return {
    schemaVersion: 1 as const,
    captureId: `capture-${externalId}`,
    platform: 'reddit' as const,
    externalId,
    kind: 'post' as const,
    url: `https://www.reddit.com/r/demo/comments/${externalId}/`,
    title: 'Stoneware mug',
    text: 'A stoneware mug for slow mornings.',
    author: { externalId: 'author-1', handle: 'demo_user' },
    publishedAt: '2026-12-10T00:00:00.000Z',
    metrics: { score: 120, commentCount: 2, upvoteRatio: 0.91 },
    provenance: {
      accessMethod: 'user-assisted' as const,
      provider: 'chrome-extension',
      sourceUrl: POST_URL,
      capturedAt: NOW,
    },
    ...overrides,
  };
}

function redditComment(
  externalId: string,
  text: string,
  options: { parentExternalId?: string; postExternalId?: string } = {},
): SocialCaptureComment {
  return {
    schemaVersion: 1 as const,
    captureId: `capture-${externalId}`,
    platform: 'reddit' as const,
    postExternalId: options.postExternalId ?? 'r-1',
    externalId,
    ...(options.parentExternalId === undefined
      ? {}
      : { parentExternalId: options.parentExternalId }),
    text,
    provenance: {
      accessMethod: 'user-assisted' as const,
      provider: 'chrome-extension',
      sourceUrl: POST_URL,
      capturedAt: NOW,
    },
  };
}

/** Platforms covered by the capture contract; the loop below shares one fixture. */
const PLATFORMS = ['tiktok', 'pinterest', 'reddit', 'instagram', 'youtube', 'x'] as const;

function platformPageUrl(platform: SocialPlatform): string {
  switch (platform) {
    case 'tiktok':
      return 'https://www.tiktok.com/search?q=ceramic%20mug';
    case 'pinterest':
      return 'https://www.pinterest.com/search/pins/?q=ceramic%20mug';
    case 'reddit':
      return SEARCH_URL;
    case 'instagram':
      return 'https://www.instagram.com/explore/tags/ceramicmug/';
    case 'youtube':
      return 'https://www.youtube.com/results?search_query=ceramic+mug';
    case 'x':
      return 'https://x.com/search?q=ceramic%20mug';
  }
}

function platformPostUrl(platform: SocialPlatform, externalId: string): string {
  switch (platform) {
    case 'tiktok':
      return `https://www.tiktok.com/@demo/video/${externalId}`;
    case 'pinterest':
      return `https://www.pinterest.com/pin/${externalId}/`;
    case 'reddit':
      return `https://www.reddit.com/r/demo/comments/${externalId}/`;
    case 'instagram':
      return `https://www.instagram.com/p/${externalId}/`;
    case 'youtube':
      return `https://www.youtube.com/watch?v=${externalId}`;
    case 'x':
      return `https://x.com/demo/status/${externalId}`;
  }
}

/** One record shape for every platform; the external ids stay platform-specific. */
function platformPost(
  platform: SocialPlatform,
  externalId: string,
  overrides: Partial<SocialCaptureRecord> = {},
): SocialCaptureRecord {
  const url = platformPostUrl(platform, externalId);
  return {
    schemaVersion: 1 as const,
    captureId: `capture-${platform}-${externalId}`,
    platform,
    externalId,
    kind: 'post' as const,
    url,
    title: 'Stoneware mug',
    text: 'A ceramic mug for slow mornings.',
    author: { externalId: `${platform}-author-1`, handle: 'demo_user' },
    publishedAt: '2026-12-10T00:00:00.000Z',
    metrics: { likeCount: 50, commentCount: 2 },
    provenance: {
      accessMethod: 'user-assisted' as const,
      provider: 'chrome-extension',
      sourceUrl: url,
      capturedAt: NOW,
    },
    ...overrides,
  };
}

/** One wire comment shape for every platform; the parent post stays platform-specific. */
function platformComment(
  platform: SocialPlatform,
  externalId: string,
  text: string,
  options: { postExternalId: string; parentExternalId?: string },
): SocialCaptureComment {
  return {
    schemaVersion: 1 as const,
    captureId: `capture-${platform}-${externalId}`,
    platform,
    postExternalId: options.postExternalId,
    externalId,
    ...(options.parentExternalId === undefined
      ? {}
      : { parentExternalId: options.parentExternalId }),
    text,
    provenance: {
      accessMethod: 'user-assisted' as const,
      provider: 'chrome-extension',
      sourceUrl: platformPostUrl(platform, options.postExternalId),
      capturedAt: NOW,
    },
  };
}

function platformBatch(input: {
  platform: SocialPlatform;
  taskId: string;
  batchId: string;
  batchIndex?: number;
  records?: SocialCaptureRecord[];
  comments?: SocialCaptureComment[];
  done?: boolean;
}): SocialCaptureBatchPayload {
  return {
    platform: input.platform,
    mode: 'task',
    taskId: input.taskId,
    batchId: input.batchId,
    batchIndex: input.batchIndex ?? 0,
    records: input.records ?? [],
    ...(input.comments === undefined ? {} : { comments: input.comments }),
    done: input.done ?? false,
    warnings: [],
    capturedAt: NOW,
    pageUrl: platformPageUrl(input.platform),
  };
}

const batchBase = {
  platform: 'reddit' as const,
  mode: 'task' as const,
  batchIndex: 0,
  done: false,
  warnings: [],
  capturedAt: NOW,
  pageUrl: SEARCH_URL,
};

function fakeTransport(): { transport: SocialCaptureTransport; sent: SocialCaptureTask[] } {
  const sent: SocialCaptureTask[] = [];
  return {
    sent,
    transport: {
      isConnected: () => true,
      startTask: async (task) => {
        sent.push(task);
      },
      cancelTask: async () => undefined,
    },
  };
}

function countRows(table: string): number {
  const row = handle.sqlite.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as {
    count: number;
  };
  return row.count;
}

let handle: ReturnType<typeof createTestDatabase>;

beforeEach(() => {
  handle = createTestDatabase();
});

afterEach(() => {
  handle.close();
});

describe('social capture core integration', () => {
  it('captures a listing cohort, comments, product link, signal and trend point', async () => {
    const { transport, sent } = fakeTransport();
    const container = createCoreContainer({
      database: handle,
      socialCaptureTransport: transport,
    });
    const listing = container.repositories.listings.upsert({
      id: 'listing-1',
      platformId: 'etsy',
      externalId: '123',
      url: 'https://www.etsy.com/listing/123/ceramic-mug',
      title: 'Ceramic Mug',
      firstSeenAt: NOW,
      lastSeenAt: NOW,
    });

    const started = await container.socialCaptureService.startTask({
      platform: 'reddit',
      target: { kind: 'search', query: 'stoneware mug' },
      depth: 'posts_metrics_comments',
      subject: { type: 'listing', id: listing.id },
      query: 'stoneware mug',
    });
    expect(sent[0]?.taskId).toBe(started.runId);

    const firstBatch = {
      ...batchBase,
      taskId: started.runId,
      batchId: 'b1',
      records: [
        redditPost('r-1', {
          productLinks: ['https://www.etsy.com/listing/123/ceramic-mug'],
        }),
      ],
      comments: [
        redditComment('c1', 'The lid is weak after a week.'),
        redditComment('c2', 'The seal is weak too.'),
      ],
    } satisfies SocialCaptureBatchPayload;

    expect(await container.socialCaptureService.handleBatch(firstBatch)).toMatchObject({
      batchId: 'b1',
      status: 'accepted',
    });

    const done = await container.socialCaptureService.handleBatch({
      ...batchBase,
      taskId: started.runId,
      batchId: 'b2',
      batchIndex: 1,
      records: [],
      comments: [],
      done: true,
    } satisfies SocialCaptureBatchPayload);
    expect(done.status).toBe('accepted');

    const run = container.repositories.socialIngestRuns.findById(started.runId);
    expect(run?.status).toBe('completed');
    expect(run?.postCount).toBe(1);
    expect(run?.commentCount).toBe(2);
    expect(container.repositories.socialComments.listByRun(started.runId)).toHaveLength(2);
    const links = container.repositories.socialPostListings.listByListing(listing.id);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({
      mentionType: 'product_link',
      method: 'url',
      confidence: 1,
    });
    const signals = container.repositories.socialSignals.listBySubject('listing', listing.id);
    expect(signals.some((signal) => signal.signalType === 'pain_point')).toBe(true);

    const trendPoints = container.repositories.socialTrends.listLatest({
      term: 'stoneware mug',
    });
    expect(trendPoints).toHaveLength(1);
    const trendPoint = trendPoints[0];
    expect(trendPoint).toMatchObject({
      platform: 'reddit',
      provider: 'chrome-extension',
      term: 'stoneware mug',
      termKind: 'keyword',
      value: 1,
      sourceRunId: started.runId,
    });
    expect(trendPoint?.evidenceId).toBeDefined();
    const trendEvidence =
      trendPoint?.evidenceId === undefined
        ? undefined
        : container.repositories.evidence.findById(trendPoint.evidenceId);
    expect(trendEvidence).toMatchObject({
      sourceType: 'inferred',
      sourceId: started.runId,
      methodology: 'capture-run mention volume; not search demand or sales',
      normalizedValue: '1',
    });

    // Replaying an already-admitted batch is acknowledged without rewriting a
    // row or inflating a count: posts, metrics, comments, links, evidence,
    // signals and trend points all stay exactly as first written.
    const replayTables = [
      'social_posts',
      'social_post_metrics',
      'social_comments',
      'social_post_listings',
      'social_signals',
      'social_trend_points',
      'evidence',
    ] as const;
    const beforeReplay = replayTables.map((table) => [table, countRows(table)] as const);

    const replay = await container.socialCaptureService.handleBatch(firstBatch);
    expect(replay).toMatchObject({ batchId: 'b1', status: 'accepted' });

    const replayedRun = container.repositories.socialIngestRuns.findById(started.runId);
    expect(replayedRun?.status).toBe('completed');
    expect(replayedRun?.postCount).toBe(1);
    expect(replayedRun?.commentCount).toBe(2);
    for (const [table, count] of beforeReplay) {
      expect(countRows(table)).toBe(count);
    }
    expect(container.repositories.socialSignals.listBySubject('listing', listing.id)).toHaveLength(
      signals.length,
    );
  });

  it('scopes a keyword run to the captured posts and never links a listing', async () => {
    const { transport } = fakeTransport();
    const container = createCoreContainer({
      database: handle,
      socialCaptureTransport: transport,
    });
    const keyword = container.repositories.keywords.ensureKeyword('stoneware mug');
    const unrelated = container.repositories.listings.upsert({
      id: 'listing-keyword',
      platformId: 'etsy',
      externalId: '777',
      url: 'https://www.etsy.com/listing/777/unrelated-mug',
      title: 'Unrelated Mug',
      firstSeenAt: NOW,
      lastSeenAt: NOW,
    });

    const started = await container.socialCaptureService.startTask({
      platform: 'reddit',
      target: { kind: 'search', query: 'stoneware mug' },
      depth: 'posts_metrics_comments',
      subject: { type: 'keyword', id: keyword.id },
      query: 'stoneware mug',
    });

    await container.socialCaptureService.handleBatch({
      ...batchBase,
      taskId: started.runId,
      batchId: 'kw-b1',
      records: [redditPost('r-1')],
      comments: [
        redditComment('kw-c1', 'The lid is weak after a week.'),
        redditComment('kw-c2', 'The seal is weak too.'),
      ],
    } satisfies SocialCaptureBatchPayload);
    await container.socialCaptureService.handleBatch({
      ...batchBase,
      taskId: started.runId,
      batchId: 'kw-b2',
      batchIndex: 1,
      records: [],
      comments: [],
      done: true,
    } satisfies SocialCaptureBatchPayload);

    const run = container.repositories.socialIngestRuns.findById(started.runId);
    expect(run?.status).toBe('completed');
    const signals = container.repositories.socialSignals.listBySubject('keyword', keyword.id);
    expect(signals.length).toBeGreaterThan(0);
    expect(
      signals.every(
        (signal) => signal.subjectType === 'keyword' && signal.subjectId === keyword.id,
      ),
    ).toBe(true);
    expect(signals.some((signal) => signal.signalType === 'pain_point')).toBe(true);
    expect(container.repositories.socialPostListings.listByListing(unrelated.id)).toEqual([]);
    expect(countRows('social_post_listings')).toBe(0);
    expect(container.repositories.socialTrends.listLatest({ term: 'stoneware mug' })).toHaveLength(
      1,
    );
  });

  it('computes product signals across every listing of the product', async () => {
    const { transport } = fakeTransport();
    const container = createCoreContainer({
      database: handle,
      socialCaptureTransport: transport,
    });
    const first = container.repositories.listings.upsert({
      id: 'listing-product-1',
      platformId: 'etsy',
      externalId: '201',
      productId: 'product-1',
      url: 'https://www.etsy.com/listing/201/stoneware-mug',
      title: 'Stoneware Mug — Sand',
      firstSeenAt: NOW,
      lastSeenAt: NOW,
    });
    const second = container.repositories.listings.upsert({
      id: 'listing-product-2',
      platformId: 'etsy',
      externalId: '202',
      productId: 'product-1',
      url: 'https://www.etsy.com/listing/202/stoneware-mug',
      title: 'Stoneware Mug — Clay',
      firstSeenAt: NOW,
      lastSeenAt: NOW,
    });

    const started = await container.socialCaptureService.startTask({
      platform: 'reddit',
      target: { kind: 'search', query: 'stoneware mug' },
      depth: 'posts_metrics_comments',
      subject: { type: 'product', id: 'product-1' },
      query: 'stoneware mug',
    });

    await container.socialCaptureService.handleBatch({
      ...batchBase,
      taskId: started.runId,
      batchId: 'product-b1',
      records: [
        redditPost('r-1', {
          productLinks: ['https://www.etsy.com/listing/201/stoneware-mug'],
        }),
        redditPost('r-2', {
          productLinks: ['https://www.etsy.com/listing/202/stoneware-mug'],
        }),
        // Captured by the run but linked to no listing: excluded from the cohort.
        redditPost('r-3'),
      ],
      comments: [redditComment('product-c1', 'The lid is weak after a week.')],
    } satisfies SocialCaptureBatchPayload);
    await container.socialCaptureService.handleBatch({
      ...batchBase,
      taskId: started.runId,
      batchId: 'product-b2',
      batchIndex: 1,
      records: [],
      comments: [],
      done: true,
    } satisfies SocialCaptureBatchPayload);

    const run = container.repositories.socialIngestRuns.findById(started.runId);
    expect(run?.status).toBe('completed');
    expect(container.repositories.socialPostListings.listByListing(first.id)).toHaveLength(1);
    expect(container.repositories.socialPostListings.listByListing(second.id)).toHaveLength(1);
    // The unlinked post was stored by the run but is not part of the product cohort.
    expect(
      container.repositories.socialPosts.findByPlatformExternalId('reddit', 'r-3'),
    ).toBeDefined();

    const signals = container.repositories.socialSignals.listBySubject('product', 'product-1');
    expect(signals.length).toBeGreaterThan(0);
    expect(
      signals.every(
        (signal) => signal.subjectType === 'product' && signal.subjectId === 'product-1',
      ),
    ).toBe(true);
    const demand = signals.find((signal) => signal.signalType === 'demand');
    expect(demand).toBeDefined();
    expect(demand?.sampleSize).toBe(2);
    expect(demand?.evidenceIds).toHaveLength(2);
  });

  it('keeps social_post_listings empty for an unknown product URL', async () => {
    const { transport } = fakeTransport();
    const container = createCoreContainer({
      database: handle,
      socialCaptureTransport: transport,
    });
    const listing = container.repositories.listings.upsert({
      id: 'listing-unknown',
      platformId: 'etsy',
      externalId: '123',
      url: 'https://www.etsy.com/listing/123/ceramic-mug',
      title: 'Ceramic Mug',
      firstSeenAt: NOW,
      lastSeenAt: NOW,
    });

    const started = await container.socialCaptureService.startTask({
      platform: 'reddit',
      target: { kind: 'search', query: 'stoneware mug' },
      depth: 'posts_metrics',
      subject: { type: 'listing', id: listing.id },
    });

    await container.socialCaptureService.handleBatch({
      ...batchBase,
      taskId: started.runId,
      batchId: 'unknown-b1',
      records: [
        redditPost('r-unknown', {
          productLinks: ['https://www.etsy.com/listing/999/not-in-the-catalogue'],
        }),
      ],
      done: true,
    } satisfies SocialCaptureBatchPayload);

    expect(container.repositories.socialIngestRuns.findById(started.runId)?.status).toBe(
      'completed',
    );
    expect(countRows('social_post_listings')).toBe(0);
    expect(container.repositories.socialPostListings.listByListing(listing.id)).toEqual([]);
    expect(container.repositories.socialSignals.listBySubject('listing', listing.id)).toEqual([]);
    const stored = container.repositories.socialPosts.findByPlatformExternalId(
      'reddit',
      'r-unknown',
    );
    expect(stored?.attributes?.['productLinks']).toEqual([
      'https://www.etsy.com/listing/999/not-in-the-catalogue',
    ]);
  });

  it('ingests simulated extension batches for all six platforms', async () => {
    const { transport, sent } = fakeTransport();
    const container = createCoreContainer({
      database: handle,
      socialCaptureTransport: transport,
    });
    const keyword = container.repositories.keywords.ensureKeyword('stoneware mug');
    const listing = container.repositories.listings.upsert({
      id: 'listing-six-platforms',
      platformId: 'etsy',
      externalId: '123',
      url: 'https://www.etsy.com/listing/123/ceramic-mug',
      title: 'Ceramic Mug',
      firstSeenAt: NOW,
      lastSeenAt: NOW,
    });

    for (const platform of PLATFORMS) {
      const postToken = `sixplatform${platform}mug`;
      const commentToken = `sixplatform${platform}comment`;
      const started = await container.socialCaptureService.startTask({
        platform,
        target: { kind: 'search', query: 'stoneware mug' },
        depth: 'posts_metrics_comments',
        subject: { type: 'keyword', id: keyword.id },
        query: 'stoneware mug',
      });
      expect(sent[sent.length - 1]?.taskId).toBe(started.runId);

      const posts = [
        platformPost(platform, `${platform}-p1`, {
          title: `Stoneware mug ${postToken}`,
          text: `A ceramic mug for slow mornings. ${postToken}`,
          ...(platform === 'reddit'
            ? { productLinks: ['https://www.etsy.com/listing/123/ceramic-mug'] }
            : {}),
        }),
        platformPost(platform, `${platform}-p2`, {
          title: `Travel mug ${postToken}`,
          text: `Keeps drinks hot for hours. ${postToken}`,
        }),
      ];
      const comments = [
        platformComment(
          platform,
          `${platform}-c1`,
          `The lid is weak after a week. ${commentToken}`,
          { postExternalId: `${platform}-p1` },
        ),
        platformComment(platform, `${platform}-c2`, `The seal is weak too. ${commentToken}`, {
          postExternalId: `${platform}-p1`,
        }),
      ];

      expect(
        await container.socialCaptureService.handleBatch(
          platformBatch({
            platform,
            taskId: started.runId,
            batchId: `${platform}-b1`,
            records: posts,
            comments,
          }),
        ),
      ).toMatchObject({ status: 'accepted' });
      expect(
        await container.socialCaptureService.handleBatch(
          platformBatch({
            platform,
            taskId: started.runId,
            batchId: `${platform}-b2`,
            batchIndex: 1,
            done: true,
          }),
        ),
      ).toMatchObject({ status: 'accepted' });

      const run = container.repositories.socialIngestRuns.findById(started.runId);
      expect(run?.status).toBe('completed');
      expect(run?.platforms).toEqual([platform]);
      expect(run?.postCount).toBe(2);
      expect(run?.commentCount).toBe(2);

      for (const post of posts) {
        const stored = container.repositories.socialPosts.findByPlatformExternalId(
          platform,
          post.externalId,
        );
        expect(stored).toBeDefined();
        if (stored === undefined) {
          continue;
        }
        const metrics = container.repositories.socialMetrics.listForPost(stored.id);
        expect(metrics).toHaveLength(1);
        expect(metrics[0]).toMatchObject({
          likeCount: 50,
          commentCount: 2,
          sourceRunId: started.runId,
        });
      }

      expect(container.repositories.socialComments.listByRun(started.runId)).toHaveLength(2);
      expect(
        container.repositories.socialComments.findByPlatformExternalIds(
          platform,
          comments.map((comment) => comment.externalId),
        ),
      ).toHaveLength(2);

      const postHits = container.repositories.socialPosts.search(postToken);
      expect(postHits.map((post) => post.externalId).sort()).toEqual(
        posts.map((post) => post.externalId).sort(),
      );
      expect(postHits.every((post) => post.platform === platform)).toBe(true);
      const commentHits = container.repositories.socialComments.search(commentToken);
      expect(commentHits.map((comment) => comment.externalId).sort()).toEqual(
        comments.map((comment) => comment.externalId).sort(),
      );

      const platformSignals = container.repositories.socialSignals
        .listBySubject('keyword', keyword.id)
        .filter((signal) => signal.platform === platform);
      expect(platformSignals.length).toBeGreaterThan(0);
      expect(platformSignals.some((signal) => signal.signalType === 'demand')).toBe(true);
      expect(platformSignals.every((signal) => signal.evidenceIds.length > 0)).toBe(true);

      const points = container.repositories.socialTrends.listLatest({
        term: 'stoneware mug',
        platform,
      });
      expect(points).toHaveLength(1);
      expect(points[0]).toMatchObject({
        platform,
        provider: 'chrome-extension',
        termKind: 'keyword',
        value: 2,
        sourceRunId: started.runId,
      });
    }

    // Only the reddit post pointed at a stored listing; it yields one exact link.
    const links = container.repositories.socialPostListings.listByListing(listing.id);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({
      mentionType: 'product_link',
      method: 'url',
      confidence: 1,
    });
    const redditPostRecord = container.repositories.socialPosts.findByPlatformExternalId(
      'reddit',
      'reddit-p1',
    );
    expect(redditPostRecord).toBeDefined();
    expect(links[0]?.postId).toBe(redditPostRecord?.id);
  });

  it('skips a comment whose post was never captured and creates no orphan row', async () => {
    const { transport } = fakeTransport();
    const container = createCoreContainer({
      database: handle,
      socialCaptureTransport: transport,
    });
    const keyword = container.repositories.keywords.ensureKeyword('orphan comment mug');
    const started = await container.socialCaptureService.startTask({
      platform: 'pinterest',
      target: { kind: 'search', query: 'orphan comment mug' },
      depth: 'posts_metrics_comments',
      subject: { type: 'keyword', id: keyword.id },
    });

    const ack = await container.socialCaptureService.handleBatch(
      platformBatch({
        platform: 'pinterest',
        taskId: started.runId,
        batchId: 'orphan-b1',
        records: [
          platformPost('pinterest', 'pin-orphan-parent', {
            title: 'Orphan parent pin',
            text: 'A mug with no comments attached.',
          }),
        ],
        comments: [
          platformComment(
            'pinterest',
            'orphan-comment-1',
            'This comment points at a post that was never captured.',
            { postExternalId: 'pin-missing-parent' },
          ),
        ],
      }),
    );
    // The batch is acknowledged, not retried: the bad comment is a data issue.
    expect(ack).toMatchObject({ batchId: 'orphan-b1', status: 'accepted' });

    await container.socialCaptureService.handleBatch(
      platformBatch({
        platform: 'pinterest',
        taskId: started.runId,
        batchId: 'orphan-b2',
        batchIndex: 1,
        done: true,
      }),
    );

    const run = container.repositories.socialIngestRuns.findById(started.runId);
    // The valid post keeps the run partial; the missing post is a recorded error.
    expect(run?.status).toBe('partial');
    expect(run?.postCount).toBe(1);
    expect(run?.commentCount).toBe(0);
    expect(run?.errorCount).toBe(1);
    const errorCodes = (run?.errors ?? []).map((error) =>
      typeof error === 'object' && error !== null && !Array.isArray(error)
        ? (error as { code?: unknown })['code']
        : undefined,
    );
    expect(errorCodes).toContain('COMMENT_POST_NOT_FOUND');
    const warnings = (run?.warnings ?? []).filter(
      (warning): warning is string => typeof warning === 'string',
    );
    expect(
      warnings.some(
        (warning) =>
          warning.includes('orphan-comment-1') &&
          warning.includes('pin-missing-parent') &&
          warning.includes('skipped'),
      ),
    ).toBe(true);

    expect(
      container.repositories.socialComments.findByPlatformExternalIds('pinterest', [
        'orphan-comment-1',
      ]),
    ).toEqual([]);
    expect(container.repositories.socialComments.listByRun(started.runId)).toEqual([]);
    expect(countRows('social_comments')).toBe(0);
  });

  it('completes a listing run without a trend point when the captured post is unlinked', async () => {
    const { transport } = fakeTransport();
    const container = createCoreContainer({
      database: handle,
      socialCaptureTransport: transport,
    });
    const listing = container.repositories.listings.upsert({
      id: 'listing-unlinked-run',
      platformId: 'etsy',
      externalId: '321',
      url: 'https://www.etsy.com/listing/321/unlinked-mug',
      title: 'Unlinked Mug',
      firstSeenAt: NOW,
      lastSeenAt: NOW,
    });

    // A URL target has no search term, so the run can complete and still write
    // no trend point: its linked cohort (and therefore its trend value) is 0.
    const started = await container.socialCaptureService.startTask({
      platform: 'youtube',
      target: { kind: 'url', url: 'https://www.etsy.com/listing/321/unlinked-mug' },
      depth: 'posts_metrics',
      subject: { type: 'listing', id: listing.id },
    });
    await container.socialCaptureService.handleBatch(
      platformBatch({
        platform: 'youtube',
        taskId: started.runId,
        batchId: 'unlinked-trend-b1',
        records: [
          platformPost('youtube', 'yt-unlinked-trend', {
            title: 'A mug with no product link',
            text: 'No marketplace URL in this post.',
          }),
        ],
        done: true,
      }),
    );

    const run = container.repositories.socialIngestRuns.findById(started.runId);
    expect(run?.status).toBe('completed');
    expect(run?.postCount).toBe(1);
    expect(run?.query).toBeUndefined();
    expect(container.repositories.socialTrends.listLatest()).toEqual([]);
    expect(countRows('social_trend_points')).toBe(0);
    expect(countRows('social_post_listings')).toBe(0);
    expect(container.repositories.socialPostListings.listByListing(listing.id)).toEqual([]);
  });
});
