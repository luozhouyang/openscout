import { asc, desc, eq } from 'drizzle-orm';

import type { DatabaseClient } from '../client.ts';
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
