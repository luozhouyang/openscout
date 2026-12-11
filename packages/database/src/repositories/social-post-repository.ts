import { and, asc, desc, eq, inArray } from 'drizzle-orm';

import type {
  AuthState,
  JsonObject,
  SocialContentKind,
  SocialPlatform,
} from '@product-scout/contracts';

import type { DatabaseClient } from '../client.ts';
import { socialPosts } from '../schema/index.ts';
import { escapeFtsQuery } from '../schema/fts.ts';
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
 * `firstSeenAt`. Reads never invent fields; an absent column stays omitted.
 */
export class SocialPostRepository {
  constructor(private readonly db: DatabaseClient) {}

  upsert(input: UpsertSocialPostInput): SocialPostRecord {
    const values = toValues(input);
    const row = this.db
      .insert(socialPosts)
      .values(values)
      .onConflictDoUpdate({
        target: [socialPosts.platform, socialPosts.externalId],
        // Keep the original surrogate id and first observation time.
        set: {
          kind: values.kind,
          url: values.url,
          title: values.title,
          text: values.text,
          language: values.language,
          authorExternalId: values.authorExternalId,
          authorHandle: values.authorHandle,
          authorDisplayName: values.authorDisplayName,
          authorFollowerCount: values.authorFollowerCount,
          lastIngestRunId: values.lastIngestRunId,
          publishedAt: values.publishedAt,
          lastSeenAt: values.lastSeenAt,
          contentHash: values.contentHash,
          authState: values.authState,
          attributesJson: values.attributesJson,
          qualityFlagsJson: values.qualityFlagsJson,
          evidenceId: values.evidenceId,
          deletedAt: values.deletedAt,
        },
      })
      .returning()
      .get();

    return toRecord(row);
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

  /** Posts for one platform, newest published first, then id ascending. */
  listByPlatform(platform: SocialPlatform, limit?: number): SocialPostRecord[] {
    let statement = this.db
      .select()
      .from(socialPosts)
      .where(eq(socialPosts.platform, platform))
      .$dynamic();
    statement = statement.orderBy(desc(socialPosts.publishedAt), asc(socialPosts.id));
    if (limit !== undefined) {
      statement = statement.limit(limit);
    }
    return statement.all().map(toRecord);
  }

  /** Full-text search over title and text, best match first. */
  search(query: string, limit = 20): SocialPostRecord[] {
    const escaped = escapeFtsQuery(query);
    if (escaped.length === 0) {
      return [];
    }

    const hits = this.db.$client
      .prepare(
        `SELECT p.id AS id
           FROM social_post_fts
           JOIN social_posts AS p ON p.rowid = social_post_fts.rowid
          WHERE social_post_fts MATCH ?
          ORDER BY bm25(social_post_fts)
          LIMIT ?`,
      )
      .all(escaped, limit) as Array<{ id: string }>;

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
