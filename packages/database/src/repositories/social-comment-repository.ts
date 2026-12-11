import { asc, desc, eq, sql } from 'drizzle-orm';

import type { SocialPlatform } from '@product-scout/contracts';

import type { DatabaseClient } from '../client.ts';
import { socialComments } from '../schema/index.ts';

export interface UpsertSocialCommentInput {
  id: string;
  postId: string;
  platform: SocialPlatform;
  externalId: string;
  parentId?: string | undefined;
  authorExternalId?: string | undefined;
  authorHandle?: string | undefined;
  authorDisplayName?: string | undefined;
  text?: string | undefined;
  language?: string | undefined;
  likeCount?: number | undefined;
  replyCount?: number | undefined;
  publishedAt?: string | undefined;
  collectedAt: string;
  sourceRunId?: string | undefined;
  evidenceId?: string | undefined;
  deletedAt?: string | undefined;
}

export interface SocialCommentRecord {
  id: string;
  postId: string;
  platform: SocialPlatform;
  externalId: string;
  parentId?: string | undefined;
  authorExternalId?: string | undefined;
  authorHandle?: string | undefined;
  authorDisplayName?: string | undefined;
  text?: string | undefined;
  language?: string | undefined;
  likeCount?: number | undefined;
  replyCount?: number | undefined;
  publishedAt?: string | undefined;
  collectedAt: string;
  sourceRunId?: string | undefined;
  evidenceId?: string | undefined;
  deletedAt?: string | undefined;
}

type SocialCommentRow = typeof socialComments.$inferSelect;

/**
 * Persistence for captured social comments.
 *
 * Comments are upserted on `(platform, externalId)` so replaying a capture
 * refreshes the text and counters while keeping the original surrogate id.
 * The result keeps the caller's input order.
 */
export class SocialCommentRepository {
  constructor(private readonly db: DatabaseClient) {}

  upsertMany(inputs: UpsertSocialCommentInput[]): SocialCommentRecord[] {
    if (inputs.length === 0) {
      return [];
    }

    const rows = this.db.transaction((tx) =>
      tx
        .insert(socialComments)
        .values(inputs.map(toValues))
        .onConflictDoUpdate({
          target: [socialComments.platform, socialComments.externalId],
          set: {
            postId: sql`excluded.post_id`,
            parentId: sql`excluded.parent_id`,
            authorExternalId: sql`excluded.author_external_id`,
            authorHandle: sql`excluded.author_handle`,
            authorDisplayName: sql`excluded.author_display_name`,
            text: sql`excluded.text`,
            language: sql`excluded.language`,
            likeCount: sql`excluded.like_count`,
            replyCount: sql`excluded.reply_count`,
            publishedAt: sql`excluded.published_at`,
            collectedAt: sql`excluded.collected_at`,
            sourceRunId: sql`excluded.source_run_id`,
            evidenceId: sql`excluded.evidence_id`,
            deletedAt: sql`excluded.deleted_at`,
          },
        })
        .returning()
        .all(),
    );

    const byKey = new Map(rows.map((row) => [commentKey(row.platform, row.externalId), row]));
    return inputs.map((input) => {
      const row = byKey.get(commentKey(input.platform, input.externalId));
      if (row === undefined) {
        throw new Error(`social comment ${input.platform}/${input.externalId} was not persisted`);
      }
      return toRecord(row);
    });
  }

  /** Comments on a post, newest published first, then id ascending. */
  listByPost(postId: string, limit?: number): SocialCommentRecord[] {
    let statement = this.db
      .select()
      .from(socialComments)
      .where(eq(socialComments.postId, postId))
      .$dynamic();
    statement = statement.orderBy(desc(socialComments.publishedAt), asc(socialComments.id));
    if (limit !== undefined) {
      statement = statement.limit(limit);
    }
    return statement.all().map(toRecord);
  }
}

function commentKey(platform: string, externalId: string): string {
  return `${platform}\u0000${externalId}`;
}

function toValues(input: UpsertSocialCommentInput) {
  return {
    id: input.id,
    postId: input.postId,
    platform: input.platform,
    externalId: input.externalId,
    parentId: input.parentId ?? null,
    authorExternalId: input.authorExternalId ?? null,
    authorHandle: input.authorHandle ?? null,
    authorDisplayName: input.authorDisplayName ?? null,
    text: input.text ?? null,
    language: input.language ?? null,
    likeCount: input.likeCount ?? null,
    replyCount: input.replyCount ?? null,
    publishedAt: input.publishedAt ?? null,
    collectedAt: input.collectedAt,
    sourceRunId: input.sourceRunId ?? null,
    evidenceId: input.evidenceId ?? null,
    deletedAt: input.deletedAt ?? null,
  };
}

function toRecord(row: SocialCommentRow): SocialCommentRecord {
  return {
    id: row.id,
    postId: row.postId,
    platform: row.platform as SocialPlatform,
    externalId: row.externalId,
    ...(row.parentId === null ? {} : { parentId: row.parentId }),
    ...(row.authorExternalId === null ? {} : { authorExternalId: row.authorExternalId }),
    ...(row.authorHandle === null ? {} : { authorHandle: row.authorHandle }),
    ...(row.authorDisplayName === null ? {} : { authorDisplayName: row.authorDisplayName }),
    ...(row.text === null ? {} : { text: row.text }),
    ...(row.language === null ? {} : { language: row.language }),
    ...(row.likeCount === null ? {} : { likeCount: row.likeCount }),
    ...(row.replyCount === null ? {} : { replyCount: row.replyCount }),
    ...(row.publishedAt === null ? {} : { publishedAt: row.publishedAt }),
    collectedAt: row.collectedAt,
    ...(row.sourceRunId === null ? {} : { sourceRunId: row.sourceRunId }),
    ...(row.evidenceId === null ? {} : { evidenceId: row.evidenceId }),
    ...(row.deletedAt === null ? {} : { deletedAt: row.deletedAt }),
  };
}
