/**
 * Platform-native engagement metrics for a social subject.
 *
 * Every output is optional: when the inputs needed to compute a value are
 * missing the value is absent, never 0. Counters are deliberately kept per
 * platform; nothing here averages or normalizes across platforms.
 */

import type { SocialEngagement, SocialPost } from '@product-scout/contracts';

/** One append-only metric observation for a post. */
export interface SocialMetricSnapshot {
  postId: string;
  observedAt: string;
  engagement: SocialEngagement;
}

export interface EngagementSummaryInput {
  /** Posts that belong to the subject. Used for author diversity. */
  posts?: readonly SocialPost[];
  /**
   * Metric snapshots for the subject's posts, in any order. When a post has
   * both an observation and an embedded engagement object, the latest
   * observation wins.
   */
  snapshots?: readonly SocialMetricSnapshot[];
}

export interface EngagementSummary {
  /**
   * Pooled interaction rate over posts with a positive view count:
   * (like + comment + share + save) / views. Absent when no post has both a
   * positive view count and at least one observed interaction counter.
   */
  engagementRate?: number;
  /**
   * Sum of per-post interaction growth per hour between each post's first and
   * last snapshot. Absent without at least one post carrying two snapshots.
   */
  velocityPerHour?: number;
  /**
   * uniqueAuthors / posts with a known author. Absent when no post carries an
   * author external id. This is a breadth ratio, not a reach estimate.
   */
  authorDiversity?: number;
}

/** Counters that make up the interaction rate. Kept platform-native. */
const INTERACTION_FIELDS = ['likeCount', 'commentCount', 'shareCount', 'saveCount'] as const;

const MILLISECONDS_PER_HOUR = 60 * 60 * 1000;

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function parseTimestamp(value: string | undefined): number | undefined {
  if (typeof value !== 'string' || value.length === 0) {
    return undefined;
  }
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : undefined;
}

/** Sum of the observed interaction counters; absent when none are observed. */
function interactionTotal(engagement: SocialEngagement | undefined): number | undefined {
  if (engagement === undefined) {
    return undefined;
  }

  let total = 0;
  let observed = false;
  for (const field of INTERACTION_FIELDS) {
    const value = engagement[field];
    if (isCount(value)) {
      total += value;
      observed = true;
    }
  }
  return observed ? total : undefined;
}

function uniquePosts(posts: readonly SocialPost[] | undefined): SocialPost[] {
  const seen = new Set<string>();
  const result: SocialPost[] = [];
  for (const post of posts ?? []) {
    if (seen.has(post.id)) {
      continue;
    }
    seen.add(post.id);
    result.push(post);
  }
  return result;
}

/** Latest snapshot per post, keyed by post id. */
function latestEngagementByPost(
  snapshots: readonly SocialMetricSnapshot[] | undefined,
): Map<string, SocialEngagement> {
  const latest = new Map<string, { timestamp: number; engagement: SocialEngagement }>();
  for (const snapshot of snapshots ?? []) {
    const timestamp = parseTimestamp(snapshot.observedAt);
    if (timestamp === undefined) {
      continue;
    }
    const existing = latest.get(snapshot.postId);
    if (existing === undefined || timestamp >= existing.timestamp) {
      latest.set(snapshot.postId, { timestamp, engagement: snapshot.engagement });
    }
  }

  const engagementByPost = new Map<string, SocialEngagement>();
  for (const [postId, entry] of latest) {
    engagementByPost.set(postId, entry.engagement);
  }
  return engagementByPost;
}

function computeEngagementRate(
  posts: readonly SocialPost[],
  latest: ReadonlyMap<string, SocialEngagement>,
): number | undefined {
  const postById = new Map(posts.map((post) => [post.id, post]));
  const postIds = new Set<string>([...postById.keys(), ...latest.keys()]);

  let totalViews = 0;
  let totalInteractions = 0;
  let observed = false;

  for (const postId of postIds) {
    const engagement = latest.get(postId) ?? postById.get(postId)?.engagement;
    if (engagement === undefined) {
      continue;
    }
    const views = engagement.viewCount;
    if (!isCount(views) || views <= 0) {
      continue;
    }
    const interactions = interactionTotal(engagement);
    if (interactions === undefined) {
      continue;
    }
    totalViews += views;
    totalInteractions += interactions;
    observed = true;
  }

  if (!observed || totalViews <= 0) {
    return undefined;
  }
  return round(totalInteractions / totalViews, 6);
}

function computeAuthorDiversity(posts: readonly SocialPost[]): number | undefined {
  const authors = new Set<string>();
  let postsWithAuthor = 0;

  for (const post of posts) {
    const externalId = post.author?.externalId?.trim();
    if (externalId === undefined || externalId.length === 0) {
      continue;
    }
    postsWithAuthor += 1;
    authors.add(externalId);
  }

  if (postsWithAuthor === 0) {
    return undefined;
  }
  return round(authors.size / postsWithAuthor, 6);
}

function computeVelocityPerHour(
  snapshots: readonly SocialMetricSnapshot[] | undefined,
): number | undefined {
  const series = new Map<string, Map<number, number>>();

  for (const snapshot of snapshots ?? []) {
    const timestamp = parseTimestamp(snapshot.observedAt);
    if (timestamp === undefined) {
      continue;
    }
    const total = interactionTotal(snapshot.engagement);
    if (total === undefined) {
      continue;
    }
    let points = series.get(snapshot.postId);
    if (points === undefined) {
      points = new Map<number, number>();
      series.set(snapshot.postId, points);
    }
    points.set(timestamp, total);
  }

  let velocity = 0;
  let observed = false;

  for (const points of series.values()) {
    const timestamps = [...points.keys()].sort((left, right) => left - right);
    const first = timestamps[0];
    const last = timestamps[timestamps.length - 1];
    if (first === undefined || last === undefined || timestamps.length < 2) {
      continue;
    }
    const hours = (last - first) / MILLISECONDS_PER_HOUR;
    if (!(hours > 0)) {
      continue;
    }

    const firstTotal = points.get(first);
    const lastTotal = points.get(last);
    if (firstTotal === undefined || lastTotal === undefined) {
      continue;
    }
    velocity += (lastTotal - firstTotal) / hours;
    observed = true;
  }

  return observed ? round(velocity, 6) : undefined;
}

/**
 * Summarizes engagement for one subject on one platform.
 *
 * Deterministic: the same posts and snapshots always produce the same summary.
 * Missing inputs stay absent; a real 0 (for example zero growth) is reported
 * as 0.
 */
export function computeEngagementSummary(input: EngagementSummaryInput): EngagementSummary {
  const posts = uniquePosts(input.posts);
  const latest = latestEngagementByPost(input.snapshots);
  const engagementRate = computeEngagementRate(posts, latest);
  const velocityPerHour = computeVelocityPerHour(input.snapshots);
  const authorDiversity = computeAuthorDiversity(posts);

  return {
    ...(engagementRate === undefined ? {} : { engagementRate }),
    ...(velocityPerHour === undefined ? {} : { velocityPerHour }),
    ...(authorDiversity === undefined ? {} : { authorDiversity }),
  };
}

/** Interaction total used by tests and callers that need the same numerator. */
export function engagementInteractionTotal(engagement: SocialEngagement): number | undefined {
  return interactionTotal(engagement);
}
