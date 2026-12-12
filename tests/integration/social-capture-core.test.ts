import { createCoreContainer, type SocialCaptureTransport } from '@product-scout/core';
import type {
  SocialCaptureBatchPayload,
  SocialCaptureComment,
  SocialCaptureRecord,
  SocialCaptureTask,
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
    expect(container.repositories.socialTrends.listLatest({ term: 'stoneware mug' })).toHaveLength(
      1,
    );

    // Replaying an already-admitted batch is acknowledged without rewriting rows.
    const beforeReplay = {
      links: countRows('social_post_listings'),
      signals: signals.length,
      trends: container.repositories.socialTrends.listLatest({ term: 'stoneware mug' }).length,
    };
    const replay = await container.socialCaptureService.handleBatch(firstBatch);
    expect(replay).toMatchObject({ batchId: 'b1', status: 'accepted' });

    const replayedRun = container.repositories.socialIngestRuns.findById(started.runId);
    expect(replayedRun?.status).toBe('completed');
    expect(replayedRun?.postCount).toBe(1);
    expect(replayedRun?.commentCount).toBe(2);
    expect(countRows('social_post_listings')).toBe(beforeReplay.links);
    expect(container.repositories.socialSignals.listBySubject('listing', listing.id)).toHaveLength(
      beforeReplay.signals,
    );
    expect(container.repositories.socialTrends.listLatest({ term: 'stoneware mug' })).toHaveLength(
      beforeReplay.trends,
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
});
