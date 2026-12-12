import { asc, desc, eq, inArray } from 'drizzle-orm';

import type { DatabaseClient, DatabaseExecutor } from '../client.ts';
import { socialPostMetrics } from '../schema/index.ts';

export interface InsertSocialMetricInput {
  id: string;
  postId: string;
  observedAt: string;
  collectedAt: string;
  viewCount?: number | undefined;
  likeCount?: number | undefined;
  commentCount?: number | undefined;
  shareCount?: number | undefined;
  saveCount?: number | undefined;
  repostCount?: number | undefined;
  quoteCount?: number | undefined;
  score?: number | undefined;
  upvoteRatio?: number | undefined;
  sourceRunId: string;
  evidenceId?: string | undefined;
}

export interface SocialMetricRecord {
  id: string;
  postId: string;
  observedAt: string;
  collectedAt: string;
  viewCount?: number | undefined;
  likeCount?: number | undefined;
  commentCount?: number | undefined;
  shareCount?: number | undefined;
  saveCount?: number | undefined;
  repostCount?: number | undefined;
  quoteCount?: number | undefined;
  score?: number | undefined;
  upvoteRatio?: number | undefined;
  sourceRunId: string;
  evidenceId?: string | undefined;
}

type SocialMetricRow = typeof socialPostMetrics.$inferSelect;

/**
 * Append-only persistence for social post metric snapshots.
 *
 * The unique key is `(postId, observedAt)`; re-importing the same observation
 * is a no-op and returns `undefined` so callers can count it as skipped rather
 * than overwriting history.
 */
export class SocialMetricRepository {
  constructor(private readonly db: DatabaseClient) {}

  insertOrIgnore(input: InsertSocialMetricInput): SocialMetricRecord | undefined {
    const row = this.db
      .insert(socialPostMetrics)
      .values(toValues(input))
      .onConflictDoNothing({
        target: [socialPostMetrics.postId, socialPostMetrics.observedAt],
      })
      .returning()
      .get();

    return row === undefined ? undefined : toRecord(row);
  }

  /**
   * Append a batch of snapshots in one statement.
   *
   * `(postId, observedAt)` is the unique key: rows already on disk are skipped
   * and only genuinely inserted records come back, in deduplicated input order.
   */
  insertMany(
    inputs: readonly InsertSocialMetricInput[],
    executor: DatabaseExecutor = this.db,
  ): SocialMetricRecord[] {
    const unique = uniqueByKey(inputs, metricKey);
    if (unique.length === 0) {
      return [];
    }

    const rows = executor
      .insert(socialPostMetrics)
      .values(unique.map(toValues))
      .onConflictDoNothing({
        target: [socialPostMetrics.postId, socialPostMetrics.observedAt],
      })
      .returning()
      .all();

    const byKey = new Map(rows.map((row) => [metricKey(row), row]));
    return unique
      .map((input) => byKey.get(metricKey(input)))
      .filter((row): row is SocialMetricRow => row !== undefined)
      .map(toRecord);
  }

  /** Snapshots for any of the posts, grouped by post id, newest observed first. */
  listByPostIds(postIds: readonly string[]): SocialMetricRecord[] {
    const ids = uniqueStrings(postIds);
    if (ids.length === 0) {
      return [];
    }

    return this.db
      .select()
      .from(socialPostMetrics)
      .where(inArray(socialPostMetrics.postId, ids))
      .orderBy(
        asc(socialPostMetrics.postId),
        desc(socialPostMetrics.observedAt),
        asc(socialPostMetrics.id),
      )
      .all()
      .map(toRecord);
  }

  /** Most recent snapshot for a post. */
  latestForPost(postId: string): SocialMetricRecord | undefined {
    const row = this.db
      .select()
      .from(socialPostMetrics)
      .where(eq(socialPostMetrics.postId, postId))
      .orderBy(desc(socialPostMetrics.observedAt), asc(socialPostMetrics.id))
      .limit(1)
      .get();

    return row ? toRecord(row) : undefined;
  }

  /** Snapshots for a post, newest observed first, then id ascending. */
  listForPost(postId: string, limit?: number): SocialMetricRecord[] {
    let statement = this.db
      .select()
      .from(socialPostMetrics)
      .where(eq(socialPostMetrics.postId, postId))
      .$dynamic();
    statement = statement.orderBy(desc(socialPostMetrics.observedAt), asc(socialPostMetrics.id));
    if (limit !== undefined) {
      statement = statement.limit(limit);
    }
    return statement.all().map(toRecord);
  }
}

function metricKey(input: { postId: string; observedAt: string }): string {
  return `${input.postId}\u0000${input.observedAt}`;
}

function uniqueByKey<T>(items: readonly T[], key: (item: T) => string): T[] {
  const byKey = new Map<string, T>();
  for (const item of items) {
    byKey.set(key(item), item);
  }
  return [...byKey.values()];
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values.filter((value) => value.length > 0))];
}

function toValues(input: InsertSocialMetricInput) {
  return {
    id: input.id,
    postId: input.postId,
    observedAt: input.observedAt,
    collectedAt: input.collectedAt,
    viewCount: input.viewCount ?? null,
    likeCount: input.likeCount ?? null,
    commentCount: input.commentCount ?? null,
    shareCount: input.shareCount ?? null,
    saveCount: input.saveCount ?? null,
    repostCount: input.repostCount ?? null,
    quoteCount: input.quoteCount ?? null,
    score: input.score ?? null,
    upvoteRatio: input.upvoteRatio ?? null,
    sourceRunId: input.sourceRunId,
    evidenceId: input.evidenceId ?? null,
  };
}

function toRecord(row: SocialMetricRow): SocialMetricRecord {
  return {
    id: row.id,
    postId: row.postId,
    observedAt: row.observedAt,
    collectedAt: row.collectedAt,
    ...(row.viewCount === null ? {} : { viewCount: row.viewCount }),
    ...(row.likeCount === null ? {} : { likeCount: row.likeCount }),
    ...(row.commentCount === null ? {} : { commentCount: row.commentCount }),
    ...(row.shareCount === null ? {} : { shareCount: row.shareCount }),
    ...(row.saveCount === null ? {} : { saveCount: row.saveCount }),
    ...(row.repostCount === null ? {} : { repostCount: row.repostCount }),
    ...(row.quoteCount === null ? {} : { quoteCount: row.quoteCount }),
    ...(row.score === null ? {} : { score: row.score }),
    ...(row.upvoteRatio === null ? {} : { upvoteRatio: row.upvoteRatio }),
    sourceRunId: row.sourceRunId,
    ...(row.evidenceId === null ? {} : { evidenceId: row.evidenceId }),
  };
}
