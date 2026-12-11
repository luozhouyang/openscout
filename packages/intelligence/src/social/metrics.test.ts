import type { SocialEngagement, SocialPost } from '@product-scout/contracts';
import { describe, expect, it } from 'vitest';

import { computeEngagementSummary } from './metrics.ts';

function post(id: string, overrides: Partial<SocialPost> = {}): SocialPost {
  return {
    id,
    platform: 'tiktok',
    externalId: id,
    kind: 'video',
    url: `https://example.com/post/${id}`,
    hashtags: [],
    mentions: [],
    media: [],
    productLinks: [],
    engagement: {},
    provenance: {
      accessMethod: 'user-assisted',
      collectedAt: '2026-12-01T00:00:00.000Z',
    },
    qualityFlags: [],
    attributes: {},
    ...overrides,
  };
}

function withAuthor(id: string, authorId: string): SocialPost {
  return post(id, { author: { platform: 'tiktok', externalId: authorId } });
}

describe('computeEngagementSummary', () => {
  it('returns an empty summary when there is nothing to measure', () => {
    expect(computeEngagementSummary({})).toEqual({});
    expect(computeEngagementSummary({ posts: [], snapshots: [] })).toEqual({});
  });

  it('computes the pooled interaction rate over posts with views', () => {
    const summary = computeEngagementSummary({
      posts: [
        post('p1', {
          engagement: {
            viewCount: 1000,
            likeCount: 100,
            commentCount: 20,
            shareCount: 10,
            saveCount: 5,
          },
        }),
      ],
    });

    expect(summary.engagementRate).toBe(0.135);
  });

  it('does not invent a rate when views are missing or zero', () => {
    expect(
      computeEngagementSummary({
        posts: [post('p1', { engagement: { likeCount: 10, commentCount: 2 } })],
      }).engagementRate,
    ).toBeUndefined();

    expect(
      computeEngagementSummary({
        posts: [post('p1', { engagement: { viewCount: 0, likeCount: 10 } })],
      }).engagementRate,
    ).toBeUndefined();
  });

  it('does not turn missing interactions into a zero rate', () => {
    expect(
      computeEngagementSummary({
        posts: [post('p1', { engagement: { viewCount: 1000 } })],
      }).engagementRate,
    ).toBeUndefined();
  });

  it('uses only the interaction counters that were observed', () => {
    const summary = computeEngagementSummary({
      posts: [post('p1', { engagement: { viewCount: 1000, likeCount: 50 } })],
    });

    expect(summary.engagementRate).toBe(0.05);
  });

  it('keeps the numerator and denominator on the same posts', () => {
    const summary = computeEngagementSummary({
      posts: [
        // Views but no interaction counters: its views must not dilute the rate.
        post('p1', { engagement: { viewCount: 1000 } }),
        post('p2', { engagement: { viewCount: 500, likeCount: 50 } }),
      ],
    });

    expect(summary.engagementRate).toBe(0.1);
  });

  it('prefers the latest snapshot over the embedded engagement', () => {
    const summary = computeEngagementSummary({
      posts: [post('p1', { engagement: { viewCount: 10_000, likeCount: 1 } })],
      snapshots: [
        {
          postId: 'p1',
          observedAt: '2026-12-02T00:00:00.000Z',
          engagement: { viewCount: 1000, likeCount: 100 },
        },
      ],
    });

    expect(summary.engagementRate).toBe(0.1);
  });

  it('can compute a rate from snapshots alone', () => {
    const summary = computeEngagementSummary({
      snapshots: [
        {
          postId: 'p1',
          observedAt: '2026-12-02T00:00:00.000Z',
          engagement: { viewCount: 200, likeCount: 20 },
        },
      ],
    });

    expect(summary.engagementRate).toBe(0.1);
  });

  it('computes velocity per hour from the first and last snapshot of each post', () => {
    const summary = computeEngagementSummary({
      snapshots: [
        {
          postId: 'p1',
          observedAt: '2026-12-02T04:00:00.000Z',
          engagement: { likeCount: 70 },
        },
        {
          postId: 'p1',
          observedAt: '2026-12-02T02:00:00.000Z',
          engagement: { likeCount: 50 },
        },
        {
          postId: 'p2',
          observedAt: '2026-12-02T00:00:00.000Z',
          engagement: { likeCount: 10, commentCount: 2 },
        },
        {
          postId: 'p2',
          observedAt: '2026-12-02T01:00:00.000Z',
          engagement: { likeCount: 16, commentCount: 2 },
        },
      ],
    });

    // p1: (70-50)/2h = 10/h; p2: (18-12)/1h = 6/h.
    expect(summary.velocityPerHour).toBe(16);
  });

  it('reports zero velocity for a flat series instead of omitting it', () => {
    const summary = computeEngagementSummary({
      snapshots: [
        {
          postId: 'p1',
          observedAt: '2026-12-02T00:00:00.000Z',
          engagement: { likeCount: 10 },
        },
        {
          postId: 'p1',
          observedAt: '2026-12-02T02:00:00.000Z',
          engagement: { likeCount: 10 },
        },
      ],
    });

    expect(summary.velocityPerHour).toBe(0);
  });

  it('omits velocity without two usable snapshots', () => {
    expect(
      computeEngagementSummary({
        snapshots: [
          {
            postId: 'p1',
            observedAt: '2026-12-02T00:00:00.000Z',
            engagement: { likeCount: 10 },
          },
        ],
      }).velocityPerHour,
    ).toBeUndefined();

    expect(
      computeEngagementSummary({
        snapshots: [
          {
            postId: 'p1',
            observedAt: '2026-12-02T00:00:00.000Z',
            engagement: { likeCount: 10 },
          },
          {
            postId: 'p1',
            observedAt: '2026-12-02T00:00:00.000Z',
            engagement: { likeCount: 20 },
          },
        ],
      }).velocityPerHour,
    ).toBeUndefined();
  });

  it('skips snapshots without a usable timestamp or interaction total', () => {
    const summary = computeEngagementSummary({
      snapshots: [
        {
          postId: 'p1',
          observedAt: 'not-a-date',
          engagement: { likeCount: 100 },
        },
        {
          postId: 'p1',
          observedAt: '2026-12-02T00:00:00.000Z',
          engagement: { viewCount: 1000 },
        },
        {
          postId: 'p1',
          observedAt: '2026-12-02T02:00:00.000Z',
          engagement: { likeCount: 50 },
        },
      ],
    });

    expect(summary.velocityPerHour).toBeUndefined();
  });

  it('computes author diversity over posts with a known author', () => {
    const summary = computeEngagementSummary({
      posts: [withAuthor('p1', 'a1'), withAuthor('p2', 'a1'), withAuthor('p3', 'a2'), post('p4')],
    });

    expect(summary.authorDiversity).toBeCloseTo(2 / 3, 6);
  });

  it('omits author diversity when no author is known', () => {
    expect(
      computeEngagementSummary({ posts: [post('p1'), post('p2')] }).authorDiversity,
    ).toBeUndefined();
  });

  it('deduplicates repeated post ids before measuring', () => {
    const summary = computeEngagementSummary({
      posts: [
        withAuthor('p1', 'a1'),
        withAuthor('p1', 'a2'),
        post('p1', { engagement: { viewCount: 100, likeCount: 10 } }),
      ],
    });

    expect(summary.authorDiversity).toBe(1);
    expect(summary.engagementRate).toBeUndefined();
  });

  it('ignores malformed counters instead of producing NaN', () => {
    const engagement = {
      viewCount: 100,
      likeCount: -5,
      commentCount: Number.NaN,
      shareCount: 10,
    } as SocialEngagement;

    const summary = computeEngagementSummary({
      posts: [post('p1', { engagement })],
    });

    expect(summary.engagementRate).toBe(0.1);
  });
});
