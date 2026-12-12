import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';

import type {
  AuthState,
  JsonObject,
  SocialContentKind,
  SocialPlatform,
} from '@product-scout/contracts';

import type { DatabaseClient, DatabaseExecutor } from '../client.ts';
import { socialPosts } from '../schema/index.ts';
import { escapeFtsQuery } from '../schema/fts.ts';
import { uniqueByKey, uniqueStrings } from './batch-utils.ts';
import { parseJson, stringifyJson } from './json.ts';

export interface UpsertSocialPostInput {
  id: string;
  platform: SocialPlatform;
  externalId: string;
  kind: SocialContentKind;
  url: string;
  title?: string | undefined;
  text?: string | undefined;
  language?: string | undefined;
  authorExternalId?: string | undefined;
  authorHandle?: string | undefined;
  authorDisplayName?: string | undefined;
  authorFollowerCount?: number | undefined;
  lastIngestRunId?: string | undefined;
  publishedAt?: string | undefined;
  firstSeenAt: string;
  lastSeenAt: string;
  contentHash?: string | undefined;
  authState?: AuthState | undefined;
  attributes?: JsonObject | undefined;
  qualityFlags?: string[] | undefined;
  evidenceId?: string | undefined;
  deletedAt?: string | undefined;
}

export interface SocialPostRecord {
  id: string;
  platform: SocialPlatform;
  externalId: string;
  kind: SocialContentKind;
  url: string;
  title?: string | undefined;
  text?: string | undefined;
  language?: string | undefined;
  authorExternalId?: string | undefined;
  authorHandle?: string | undefined;
  authorDisplayName?: string | undefined;
  authorFollowerCount?: number | undefined;
  lastIngestRunId?: string | undefined;
  publishedAt?: string | undefined;
  firstSeenAt: string;
  lastSeenAt: string;
  contentHash?: string | undefined;
  authState?: AuthState | undefined;
  attributes: JsonObject;
  qualityFlags: string[];
  evidenceId?: string | undefined;
  deletedAt?: string | undefined;
}

type SocialPostRow = typeof socialPosts.$inferSelect;

/**
 * Persistence for captured social posts.
 *
 * Writes are idempotent on the platform's external id: a replay updates the
 * content fields and `lastSeenAt` while keeping the original surrogate id and
 * `firstSeenAt`. A partial recapture only writes the content it carries, so a
 * replay cannot erase a title, an author or a timestamp it did not observe.
 * Reads never invent fields; an absent column stays omitted.
 */
export class SocialPostRepository {
  constructor(private readonly db: DatabaseClient) {}

  upsert(input: UpsertSocialPostInput): SocialPostRecord {
    const row = this.db
      .insert(socialPosts)
      .values(toValues(input))
      .onConflictDoUpdate({
        target: [socialPosts.platform, socialPosts.externalId],
        set: conflictUpdateSet(),
      })
      .returning()
      .get();

    return toRecord(row);
  }

  /**
   * Upsert a batch of posts in one statement, deduplicated by
   * `(platform, externalId)`. A duplicate keeps the last input's values at the
   * position where the key first appears.
   *
   * A replay keeps the original surrogate id and `firstSeenAt`; `lastSeenAt`
   * only moves forward so an older replay cannot hide a newer observation.
   */
  upsertMany(
    inputs: readonly UpsertSocialPostInput[],
    executor: DatabaseExecutor = this.db,
  ): SocialPostRecord[] {
    const unique = uniqueByKey(inputs, postKey);
    if (unique.length === 0) {
      return [];
    }

    const rows = executor
      .insert(socialPosts)
      .values(unique.map(toValues))
      .onConflictDoUpdate({
        target: [socialPosts.platform, socialPosts.externalId],
        set: conflictUpdateSet(),
      })
      .returning()
      .all();

    const byKey = new Map(rows.map((row) => [postKey(row), row]));
    return unique.map((input) => {
      const row = byKey.get(postKey(input));
      if (row === undefined) {
        throw new Error(`social post ${input.platform}/${input.externalId} was not persisted`);
      }
      return toRecord(row);
    });
  }

  /**
   * Posts for one platform matching any of the external ids, in the caller's
   * external-id order. Unknown ids are omitted.
   */
  findByPlatformExternalIds(
    platform: SocialPlatform,
    externalIds: readonly string[],
    executor: DatabaseExecutor = this.db,
  ): SocialPostRecord[] {
    const ids = uniqueStrings(externalIds);
    if (ids.length === 0) {
      return [];
    }

    const rows = executor
      .select()
      .from(socialPosts)
      .where(and(eq(socialPosts.platform, platform), inArray(socialPosts.externalId, ids)))
      .all();

    const byExternalId = new Map(rows.map((row) => [row.externalId, row]));
    return ids
      .map((id) => byExternalId.get(id))
      .filter((row): row is SocialPostRow => row !== undefined)
      .map(toRecord);
  }

  /** Posts matching any of the ids, in the caller's id order; unknown ids are omitted. */
  findByIds(ids: readonly string[]): SocialPostRecord[] {
    const unique = uniqueStrings(ids);
    if (unique.length === 0) {
      return [];
    }

    const rows = this.db.select().from(socialPosts).where(inArray(socialPosts.id, unique)).all();
    const byId = new Map(rows.map((row) => [row.id, row]));
    return unique
      .map((id) => byId.get(id))
      .filter((row): row is SocialPostRow => row !== undefined)
      .map(toRecord);
  }

  findByPlatformExternalId(
    platform: SocialPlatform,
    externalId: string,
  ): SocialPostRecord | undefined {
    const row = this.db
      .select()
      .from(socialPosts)
      .where(and(eq(socialPosts.platform, platform), eq(socialPosts.externalId, externalId)))
      .get();
    return row ? toRecord(row) : undefined;
  }

  /** Posts for one platform, newest published first, then id ascending. Tombstones are excluded. */
  listByPlatform(platform: SocialPlatform, limit?: number): SocialPostRecord[] {
    let statement = this.db
      .select()
      .from(socialPosts)
      .where(and(eq(socialPosts.platform, platform), isNull(socialPosts.deletedAt)))
      .$dynamic();
    statement = statement.orderBy(desc(socialPosts.publishedAt), asc(socialPosts.id));
    if (limit !== undefined) {
      statement = statement.limit(limit);
    }
    return statement.all().map(toRecord);
  }

  /**
   * Full-text search over title and text, best match first. Tombstones are
   * excluded. Passing `platform` narrows the match through the joined post
   * column before `limit` applies, so a caller never truncates first and
   * filters afterwards.
   */
  search(query: string, limit = 20, platform?: SocialPlatform): SocialPostRecord[] {
    const escaped = escapeFtsQuery(query);
    if (escaped.length === 0) {
      return [];
    }

    const platformPredicate = platform === undefined ? '' : 'AND p.platform = ?';
    const parameters: Array<string | number> =
      platform === undefined ? [escaped, limit] : [escaped, platform, limit];

    const hits = this.db.$client
      .prepare(
        `SELECT p.id AS id
           FROM social_post_fts
           JOIN social_posts AS p ON p.rowid = social_post_fts.rowid
          WHERE social_post_fts MATCH ?
            AND p.deleted_at IS NULL
            ${platformPredicate}
          ORDER BY bm25(social_post_fts)
          LIMIT ?`,
      )
      .all(...parameters) as Array<{ id: string }>;

    const ids = hits.map((hit) => hit.id);
    if (ids.length === 0) {
      return [];
    }

    const rows = this.db.select().from(socialPosts).where(inArray(socialPosts.id, ids)).all();
    const byId = new Map(rows.map((row) => [row.id, row]));
    return ids
      .map((id) => byId.get(id))
      .filter((row): row is SocialPostRow => row !== undefined)
      .map(toRecord);
  }
}

function conflictUpdateSet() {
  return {
    kind: sql`excluded.kind`,
    url: sql`excluded.url`,
    title: sql`coalesce(excluded.title, ${socialPosts.title})`,
    text: sql`coalesce(excluded.text, ${socialPosts.text})`,
    language: sql`coalesce(excluded.language, ${socialPosts.language})`,
    authorExternalId: sql`coalesce(excluded.author_external_id, ${socialPosts.authorExternalId})`,
    authorHandle: sql`coalesce(excluded.author_handle, ${socialPosts.authorHandle})`,
    authorDisplayName: sql`coalesce(excluded.author_display_name, ${socialPosts.authorDisplayName})`,
    authorFollowerCount: sql`coalesce(excluded.author_follower_count, ${socialPosts.authorFollowerCount})`,
    lastIngestRunId: sql`coalesce(excluded.last_ingest_run_id, ${socialPosts.lastIngestRunId})`,
    publishedAt: sql`coalesce(excluded.published_at, ${socialPosts.publishedAt})`,
    // Keep the surrogate id and firstSeenAt untouched; time only moves forward.
    // Timestamps are stored as UTC ISO-8601 strings with a `Z` suffix, so
    // lexicographic order is chronological and SQLite's scalar max() picks the
    // later observation. Callers must not store offset-bearing timestamps here.
    lastSeenAt: sql`max(excluded.last_seen_at, ${socialPosts.lastSeenAt})`,
    contentHash: sql`coalesce(excluded.content_hash, ${socialPosts.contentHash})`,
    authState: sql`coalesce(excluded.auth_state, ${socialPosts.authState})`,
    // JSON merge patch: keys absent from a partial recapture survive, while
    // keys it carries (productLinks, music, ...) replace the stored values.
    attributesJson: sql`json_patch(${socialPosts.attributesJson}, excluded.attributes_json)`,
    qualityFlagsJson: sql`excluded.quality_flags_json`,
    evidenceId: sql`coalesce(excluded.evidence_id, ${socialPosts.evidenceId})`,
    deletedAt: sql`coalesce(excluded.deleted_at, ${socialPosts.deletedAt})`,
  };
}

function postKey(input: { platform: string; externalId: string }): string {
  return `${input.platform}\u0000${input.externalId}`;
}

function toValues(input: UpsertSocialPostInput) {
  return {
    id: input.id,
    platform: input.platform,
    externalId: input.externalId,
    kind: input.kind,
    url: input.url,
    title: input.title ?? null,
    text: input.text ?? null,
    language: input.language ?? null,
    authorExternalId: input.authorExternalId ?? null,
    authorHandle: input.authorHandle ?? null,
    authorDisplayName: input.authorDisplayName ?? null,
    authorFollowerCount: input.authorFollowerCount ?? null,
    lastIngestRunId: input.lastIngestRunId ?? null,
    publishedAt: input.publishedAt ?? null,
    firstSeenAt: input.firstSeenAt,
    lastSeenAt: input.lastSeenAt,
    contentHash: input.contentHash ?? null,
    authState: input.authState ?? null,
    attributesJson: stringifyJson(input.attributes ?? {}),
    qualityFlagsJson: JSON.stringify(input.qualityFlags ?? []),
    evidenceId: input.evidenceId ?? null,
    deletedAt: input.deletedAt ?? null,
  };
}

function toRecord(row: SocialPostRow): SocialPostRecord {
  return {
    id: row.id,
    platform: row.platform as SocialPlatform,
    externalId: row.externalId,
    kind: row.kind as SocialContentKind,
    url: row.url,
    ...(row.title === null ? {} : { title: row.title }),
    ...(row.text === null ? {} : { text: row.text }),
    ...(row.language === null ? {} : { language: row.language }),
    ...(row.authorExternalId === null ? {} : { authorExternalId: row.authorExternalId }),
    ...(row.authorHandle === null ? {} : { authorHandle: row.authorHandle }),
    ...(row.authorDisplayName === null ? {} : { authorDisplayName: row.authorDisplayName }),
    ...(row.authorFollowerCount === null ? {} : { authorFollowerCount: row.authorFollowerCount }),
    ...(row.lastIngestRunId === null ? {} : { lastIngestRunId: row.lastIngestRunId }),
    ...(row.publishedAt === null ? {} : { publishedAt: row.publishedAt }),
    firstSeenAt: row.firstSeenAt,
    lastSeenAt: row.lastSeenAt,
    ...(row.contentHash === null ? {} : { contentHash: row.contentHash }),
    ...(row.authState === null ? {} : { authState: row.authState as AuthState }),
    attributes: parseJson<JsonObject>(row.attributesJson, {}),
    qualityFlags: parseJson<string[]>(row.qualityFlagsJson, []),
    ...(row.evidenceId === null ? {} : { evidenceId: row.evidenceId }),
    ...(row.deletedAt === null ? {} : { deletedAt: row.deletedAt }),
  };
}
