/**
 * Deterministic social signals derived from platform-native observations.
 *
 * Signals are proxies, not measurements: mention volume is not demand, author
 * diversity is not reach, and engagement growth is not sales. Scores stay
 * absent until the sample reaches the configured minimum; a real 0 is only
 * reported when the underlying metric is genuinely 0.
 *
 * Raw counters are never aggregated across platforms. Mixed-platform input is
 * split into one signal group per platform.
 */

import type {
  SocialPlatform,
  SocialPost,
  SocialSignal,
  SocialSignalSubjectType,
  SocialSignalType,
} from '@product-scout/contracts';

import {
  computeEngagementSummary,
  engagementInteractionTotal,
  type SocialMetricSnapshot,
} from './metrics.ts';

export const SOCIAL_SIGNAL_VERSION = 'social-signal-v1';

/** Posts required before a signal carries a score. */
export const DEFAULT_MIN_SIGNAL_SAMPLE = 10;

/** Sample size at which the sample-size confidence factor saturates. */
const FULL_CONFIDENCE_SAMPLE = 20;

/** Unique authors at which the author-diversity confidence factor saturates. */
const FULL_CONFIDENCE_AUTHORS = 10;

/** Unique posts at which the mention-volume index reaches 100. */
const DEMAND_SATURATION_POSTS = 100;

/** Relative engagement growth that maps to score 0 and 100 around a flat 50. */
const MOMENTUM_SATURATION_RATIO = 0.5;

const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;

const DEMAND_METHODOLOGY =
  'mention-volume proxy: unique posts in the window, log-scaled to 0-100 and saturated at 100 posts; not a demand or sales estimate';
const CREATOR_ATTENTION_METHODOLOGY =
  'creator breadth: unique authors divided by posts with a known author, scaled to 0-100; not reach, impressions or follower count';
const VIRAL_MOMENTUM_METHODOLOGY =
  "pooled platform-native engagement growth between each post's first and last snapshot; 50 is flat, clipped at +/-50% growth; counters are not comparable across platforms";

export interface SocialSignalIdentity {
  subjectType: SocialSignalSubjectType;
  subjectId: string;
  platform: SocialPlatform;
  signalType: SocialSignalType;
  version: string;
  window: { from: string; to: string };
}

export interface SocialSignalInput {
  subjectType: SocialSignalSubjectType;
  subjectId: string;
  posts: readonly SocialPost[];
  /** Metric snapshots belonging to the given posts; other post ids are ignored. */
  snapshots?: readonly SocialMetricSnapshot[];
  /** Evidence id keyed by post id, produced by the ingest service. */
  evidenceByPostId?: Readonly<Record<string, string>>;
  /** Evidence ids attached to every emitted signal. */
  evidenceIds?: readonly string[];
  window: { from: string; to: string };
  /** Computation time recorded on every signal. */
  now: string;
  /** Minimum posts required before a signal carries a score. Defaults to 10. */
  minSampleSize?: number;
  /**
   * Overrides the deterministic signal id. The default derives the id from
   * subject, platform, signal type, version and window, so recomputation over
   * the same window replaces the same signal.
   */
  createId?: (identity: SocialSignalIdentity) => string;
}

interface PlatformSignalInput {
  subjectType: SocialSignalSubjectType;
  subjectId: string;
  platform: SocialPlatform;
  posts: readonly SocialPost[];
  snapshots: readonly SocialMetricSnapshot[];
  evidenceByPostId: Readonly<Record<string, string>> | undefined;
  evidenceIds: readonly string[] | undefined;
  window: { from: string; to: string };
  windowToTimestamp: number;
  now: string;
  nowTimestamp: number;
  minSampleSize: number;
  createId: (identity: SocialSignalIdentity) => string;
}

function parseTimestamp(value: string): number | undefined {
  if (typeof value !== 'string' || value.length === 0) {
    return undefined;
  }
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : undefined;
}

function requireTimestamp(value: string, label: string): number {
  const timestamp = parseTimestamp(value);
  if (timestamp === undefined) {
    throw new TypeError(`${label} must be an ISO-8601 timestamp`);
  }
  return timestamp;
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function positiveInteger(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(1, Math.floor(value));
}

function hash32(value: string, seed: number): string {
  let hash = seed >>> 0;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/**
 * Deterministic id for one signal identity. Two hash seeds keep collisions
 * unlikely without pulling a crypto dependency into this package.
 */
export function createSocialSignalId(identity: SocialSignalIdentity): string {
  const material = [
    identity.subjectType,
    identity.subjectId,
    identity.platform,
    identity.signalType,
    identity.version,
    identity.window.from,
    identity.window.to,
  ].join('\u0000');

  const digest = `${hash32(material, 0x811c9dc5)}${hash32(material, 0x9e3779b9)}`;
  return `social-signal-${identity.signalType.replace(/_/g, '-')}-${digest}`;
}

function uniquePosts(posts: readonly SocialPost[]): SocialPost[] {
  const seen = new Set<string>();
  const result: SocialPost[] = [];
  for (const post of posts) {
    if (seen.has(post.id)) {
      continue;
    }
    seen.add(post.id);
    result.push(post);
  }
  return result;
}

function groupByPlatform(posts: readonly SocialPost[]): Map<SocialPlatform, SocialPost[]> {
  const groups = new Map<SocialPlatform, SocialPost[]>();
  for (const post of posts) {
    const group = groups.get(post.platform);
    if (group === undefined) {
      groups.set(post.platform, [post]);
    } else {
      group.push(post);
    }
  }
  return groups;
}

function uniqueAuthorCount(posts: readonly SocialPost[]): number | undefined {
  const authors = new Set<string>();
  for (const post of posts) {
    const externalId = post.author?.externalId?.trim();
    if (externalId !== undefined && externalId.length > 0) {
      authors.add(externalId);
    }
  }
  return authors.size > 0 ? authors.size : undefined;
}

function postsWithKnownAuthor(posts: readonly SocialPost[]): SocialPost[] {
  return posts.filter((post) => {
    const externalId = post.author?.externalId?.trim();
    return externalId !== undefined && externalId.length > 0;
  });
}

function collectEvidenceIds(
  posts: readonly SocialPost[],
  evidenceByPostId: Readonly<Record<string, string>> | undefined,
  extraEvidenceIds: readonly string[] | undefined,
): string[] {
  const evidence = new Set<string>();

  for (const post of posts) {
    const evidenceId = evidenceByPostId?.[post.id]?.trim();
    if (evidenceId !== undefined && evidenceId.length > 0) {
      evidence.add(evidenceId);
    }
  }
  for (const evidenceId of extraEvidenceIds ?? []) {
    const trimmed = evidenceId.trim();
    if (trimmed.length > 0) {
      evidence.add(trimmed);
    }
  }

  return [...evidence].sort();
}

function freshnessFactor(windowToTimestamp: number, nowTimestamp: number): number {
  const ageDays = Math.max(0, (nowTimestamp - windowToTimestamp) / MILLISECONDS_PER_DAY);
  if (ageDays <= 7) {
    return 1;
  }
  if (ageDays <= 30) {
    return 0.8;
  }
  if (ageDays <= 90) {
    return 0.6;
  }
  return 0.4;
}

function confidenceFor(
  sampleSize: number,
  uniqueAuthors: number | undefined,
  windowToTimestamp: number,
  nowTimestamp: number,
): number {
  const sampleFactor = Math.min(1, sampleSize / FULL_CONFIDENCE_SAMPLE);
  const diversityFactor =
    uniqueAuthors === undefined ? 0.5 : Math.min(1, uniqueAuthors / FULL_CONFIDENCE_AUTHORS);
  const confidence =
    sampleFactor * diversityFactor * freshnessFactor(windowToTimestamp, nowTimestamp);
  return round(Math.max(0, Math.min(1, confidence)), 3);
}

function demandScore(sampleSize: number): number {
  return round(100 * Math.min(1, Math.log1p(sampleSize) / Math.log1p(DEMAND_SATURATION_POSTS)), 2);
}

function momentumScore(growthRatio: number): number {
  const clipped = Math.max(
    -MOMENTUM_SATURATION_RATIO,
    Math.min(MOMENTUM_SATURATION_RATIO, growthRatio),
  );
  return round(50 + clipped * 100, 2);
}

interface MomentumResult {
  sampleSize: number;
  growth: number;
  postIds: string[];
}

/**
 * Pooled relative growth across posts that have at least two usable snapshots
 * and a positive first interaction total. Posts whose first total is 0 cannot
 * express a ratio and are excluded instead of being treated as flat.
 */
function computeMomentum(
  posts: readonly SocialPost[],
  snapshots: readonly SocialMetricSnapshot[],
): MomentumResult | undefined {
  const postIds = new Set(posts.map((post) => post.id));
  const series = new Map<string, Map<number, number>>();

  for (const snapshot of snapshots) {
    if (!postIds.has(snapshot.postId)) {
      continue;
    }
    const timestamp = parseTimestamp(snapshot.observedAt);
    if (timestamp === undefined) {
      continue;
    }
    const total = engagementInteractionTotal(snapshot.engagement);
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

  let earlierTotal = 0;
  let deltaTotal = 0;
  const contributing: string[] = [];

  for (const [postId, points] of series) {
    const timestamps = [...points.keys()].sort((left, right) => left - right);
    const first = timestamps[0];
    const last = timestamps[timestamps.length - 1];
    if (first === undefined || last === undefined || timestamps.length < 2 || first === last) {
      continue;
    }
    const firstTotal = points.get(first);
    const lastTotal = points.get(last);
    if (firstTotal === undefined || lastTotal === undefined || firstTotal <= 0) {
      continue;
    }

    earlierTotal += firstTotal;
    deltaTotal += lastTotal - firstTotal;
    contributing.push(postId);
  }

  if (contributing.length === 0 || earlierTotal <= 0) {
    return undefined;
  }

  return {
    sampleSize: contributing.length,
    growth: deltaTotal / earlierTotal,
    postIds: contributing.sort(),
  };
}

function buildSignal(
  input: PlatformSignalInput,
  params: {
    signalType: SocialSignalType;
    score?: number;
    sampleSize: number;
    evidencePosts: readonly SocialPost[];
    methodology: string;
  },
): SocialSignal {
  const identity: SocialSignalIdentity = {
    subjectType: input.subjectType,
    subjectId: input.subjectId,
    platform: input.platform,
    signalType: params.signalType,
    version: SOCIAL_SIGNAL_VERSION,
    window: { from: input.window.from, to: input.window.to },
  };

  return {
    id: input.createId(identity),
    subjectType: input.subjectType,
    subjectId: input.subjectId,
    platform: input.platform,
    signalType: params.signalType,
    ...(params.score === undefined ? {} : { score: params.score }),
    confidence: confidenceFor(
      params.sampleSize,
      uniqueAuthorCount(params.evidencePosts),
      input.windowToTimestamp,
      input.nowTimestamp,
    ),
    sampleSize: params.sampleSize,
    window: { from: input.window.from, to: input.window.to },
    evidenceIds: collectEvidenceIds(
      params.evidencePosts,
      input.evidenceByPostId,
      input.evidenceIds,
    ),
    methodology: params.methodology,
    version: SOCIAL_SIGNAL_VERSION,
    computedAt: input.now,
  };
}

function computePlatformSignals(input: PlatformSignalInput): SocialSignal[] {
  const signals: SocialSignal[] = [];
  const platformPosts = input.posts;

  // 1. Mention volume proxy. A score exists only once the sample threshold is met.
  signals.push(
    buildSignal(input, {
      signalType: 'demand',
      ...(platformPosts.length >= input.minSampleSize
        ? { score: demandScore(platformPosts.length) }
        : {}),
      sampleSize: platformPosts.length,
      evidencePosts: platformPosts,
      methodology: DEMAND_METHODOLOGY,
    }),
  );

  // 2. Creator breadth. Only meaningful when at least one author is known.
  const authoredPosts = postsWithKnownAuthor(platformPosts);
  if (authoredPosts.length > 0) {
    const summary = computeEngagementSummary({
      posts: authoredPosts,
      snapshots: input.snapshots,
    });
    const diversity = summary.authorDiversity;
    signals.push(
      buildSignal(input, {
        signalType: 'creator_attention',
        ...(authoredPosts.length >= input.minSampleSize && diversity !== undefined
          ? { score: round(diversity * 100, 2) }
          : {}),
        sampleSize: authoredPosts.length,
        evidencePosts: authoredPosts,
        methodology: CREATOR_ATTENTION_METHODOLOGY,
      }),
    );
  }

  // 3. Viral momentum. Requires an actual before/after engagement observation.
  const momentum = computeMomentum(platformPosts, input.snapshots);
  if (momentum !== undefined) {
    const contributingPosts = platformPosts.filter((post) => momentum.postIds.includes(post.id));
    signals.push(
      buildSignal(input, {
        signalType: 'viral_momentum',
        ...(momentum.sampleSize >= input.minSampleSize
          ? { score: momentumScore(momentum.growth) }
          : {}),
        sampleSize: momentum.sampleSize,
        evidencePosts: contributingPosts,
        methodology: VIRAL_MOMENTUM_METHODOLOGY,
      }),
    );
  }

  return signals;
}

/**
 * Computes platform-scoped signals for one subject.
 *
 * - Posts are grouped by platform; raw counters are never summed across
 *   platforms, so a mixed-platform input yields separate signal groups.
 * - A signal below `minSampleSize` is still returned (so callers can surface
 *   "insufficient sample"), but without a score.
 * - Evidence ids are attached per contributing post when available.
 * - Ordering is deterministic: platform, then signal type.
 */
export function computeSocialSignals(input: SocialSignalInput): SocialSignal[] {
  const subjectId = input.subjectId.trim();
  if (subjectId.length === 0) {
    throw new TypeError('subjectId must be a non-empty string');
  }

  const windowFromTimestamp = requireTimestamp(input.window.from, 'window.from');
  const windowToTimestamp = requireTimestamp(input.window.to, 'window.to');
  if (windowFromTimestamp > windowToTimestamp) {
    throw new TypeError('window.from must not be after window.to');
  }
  const nowTimestamp = requireTimestamp(input.now, 'now');

  const minSampleSize = positiveInteger(input.minSampleSize, DEFAULT_MIN_SIGNAL_SAMPLE);
  const posts = uniquePosts(input.posts);
  if (posts.length === 0) {
    return [];
  }

  const createId = input.createId ?? createSocialSignalId;
  const snapshots = input.snapshots ?? [];
  const platformGroups = groupByPlatform(posts);
  const results: SocialSignal[] = [];

  const platforms = [...platformGroups.keys()].sort();
  for (const platform of platforms) {
    const platformPosts = platformGroups.get(platform) ?? [];
    results.push(
      ...computePlatformSignals({
        subjectType: input.subjectType,
        subjectId,
        platform,
        posts: platformPosts,
        snapshots,
        evidenceByPostId: input.evidenceByPostId,
        evidenceIds: input.evidenceIds,
        window: { from: input.window.from, to: input.window.to },
        windowToTimestamp,
        now: input.now,
        nowTimestamp,
        minSampleSize,
        createId,
      }),
    );
  }

  return results;
}
