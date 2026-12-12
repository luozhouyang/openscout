import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';

import type { SocialPlatform } from '@product-scout/contracts';

import type { DatabaseClient, DatabaseExecutor } from '../client.ts';
import { socialComments } from '../schema/index.ts';
import { escapeFtsQuery } from '../schema/fts.ts';
import { uniqueByKey, uniqueStrings } from './batch-utils.ts';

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
 *
 * A recapture may be text-only: nullable columns use the newer value when it is
 * present and otherwise keep the stored one, so a partial capture cannot erase
 * an author, a counter or a publication timestamp. `text` and `sourceRunId`
 * always come from the newest capture; the run id therefore names the last
 * capture that wrote the row, not the first one.
 */
export class SocialCommentRepository {
  constructor(private readonly db: DatabaseClient) {}

  /**
   * Upsert a batch of comments in one statement, deduplicated by
   * `(platform, externalId)` and returned in the deduplicated input order.
   *
   * Pass `executor` to join a caller's transaction. On replay the text and
   * counters refresh while the original surrogate id is kept. Nullable data
   * that the replay omits keeps its stored value; the run id always moves to
   * the latest capture.
   */
  upsertMany(
    inputs: readonly UpsertSocialCommentInput[],
    executor: DatabaseExecutor = this.db,
  ): SocialCommentRecord[] {
    const unique = uniqueByKey(inputs, (input) => commentKey(input.platform, input.externalId));
    if (unique.length === 0) {
      return [];
    }

    const rows = executor
      .insert(socialComments)
      .values(unique.map(toValues))
      .onConflictDoUpdate({
        target: [socialComments.platform, socialComments.externalId],
        set: {
          postId: sql`excluded.post_id`,
          parentId: sql`coalesce(excluded.parent_id, ${socialComments.parentId})`,
          authorExternalId: sql`coalesce(excluded.author_external_id, ${socialComments.authorExternalId})`,
          authorHandle: sql`coalesce(excluded.author_handle, ${socialComments.authorHandle})`,
          authorDisplayName: sql`coalesce(excluded.author_display_name, ${socialComments.authorDisplayName})`,
          text: sql`excluded.text`,
          language: sql`coalesce(excluded.language, ${socialComments.language})`,
          likeCount: sql`coalesce(excluded.like_count, ${socialComments.likeCount})`,
          replyCount: sql`coalesce(excluded.reply_count, ${socialComments.replyCount})`,
          publishedAt: sql`coalesce(excluded.published_at, ${socialComments.publishedAt})`,
          collectedAt: sql`excluded.collected_at`,
          sourceRunId: sql`excluded.source_run_id`,
          evidenceId: sql`coalesce(excluded.evidence_id, ${socialComments.evidenceId})`,
          deletedAt: sql`coalesce(excluded.deleted_at, ${socialComments.deletedAt})`,
        },
      })
      .returning()
      .all();

    const byKey = new Map(rows.map((row) => [commentKey(row.platform, row.externalId), row]));
    return unique.map((input) => {
      const row = byKey.get(commentKey(input.platform, input.externalId));
      if (row === undefined) {
        throw new Error(`social comment ${input.platform}/${input.externalId} was not persisted`);
      }
      return toRecord(row);
    });
  }

  /**
   * Comments for one platform matching any of the external ids, in the
   * caller's external-id order. Unknown ids are omitted.
   */
  findByPlatformExternalIds(
    platform: SocialPlatform,
    externalIds: readonly string[],
    executor: DatabaseExecutor = this.db,
  ): SocialCommentRecord[] {
    const ids = uniqueStrings(externalIds);
    if (ids.length === 0) {
      return [];
    }

    const rows = executor
      .select()
      .from(socialComments)
      .where(and(eq(socialComments.platform, platform), inArray(socialComments.externalId, ids)))
      .all();

    const byExternalId = new Map(rows.map((row) => [row.externalId, row]));
    return ids
      .map((id) => byExternalId.get(id))
      .filter((row): row is SocialCommentRow => row !== undefined)
      .map(toRecord);
  }

  /** Comments captured by one ingest run, newest published first, then id ascending. Tombstones are excluded. */
  listByRun(runId: string, limit?: number): SocialCommentRecord[] {
    let statement = this.db
      .select()
      .from(socialComments)
      .where(and(eq(socialComments.sourceRunId, runId), isNull(socialComments.deletedAt)))
      .$dynamic();
    statement = statement.orderBy(desc(socialComments.publishedAt), asc(socialComments.id));
    if (limit !== undefined) {
      statement = statement.limit(limit);
    }
    return statement.all().map(toRecord);
  }

  /**
   * Full-text search over comment text, best match first. Tombstones are
   * excluded. Passing `platform` narrows the match through the joined comment
   * column before `limit` applies, so a caller never truncates first and
   * filters afterwards.
   */
  search(query: string, limit = 20, platform?: SocialPlatform): SocialCommentRecord[] {
    const escaped = escapeFtsQuery(query);
    if (escaped.length === 0) {
      return [];
    }

    const platformPredicate = platform === undefined ? '' : 'AND c.platform = ?';
    const parameters: Array<string | number> =
      platform === undefined ? [escaped, limit] : [escaped, platform, limit];

    const hits = this.db.$client
      .prepare(
        `SELECT c.id AS id
           FROM social_comment_fts
           JOIN social_comments AS c ON c.rowid = social_comment_fts.rowid
          WHERE social_comment_fts MATCH ?
            AND c.deleted_at IS NULL
            ${platformPredicate}
          ORDER BY bm25(social_comment_fts)
          LIMIT ?`,
      )
      .all(...parameters) as Array<{ id: string }>;

    const ids = hits.map((hit) => hit.id);
    if (ids.length === 0) {
      return [];
    }

    const rows = this.db.select().from(socialComments).where(inArray(socialComments.id, ids)).all();
    const byId = new Map(rows.map((row) => [row.id, row]));
    return ids
      .map((id) => byId.get(id))
      .filter((row): row is SocialCommentRow => row !== undefined)
      .map(toRecord);
  }

  /** Comments on a post, newest published first, then id ascending. Tombstones are excluded. */
  listByPost(postId: string, limit?: number): SocialCommentRecord[] {
    let statement = this.db
      .select()
      .from(socialComments)
      .where(and(eq(socialComments.postId, postId), isNull(socialComments.deletedAt)))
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
