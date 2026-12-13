import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import type { JsonObject, SocialPlatform } from '@product-scout/contracts';
import { newId } from '@product-scout/shared';

import type { DatabaseClient, DatabaseExecutor } from '../client.ts';
import { socialAuthors } from '../schema/index.ts';
import { uniqueByKey } from './batch-utils.ts';
import { parseJson, stringifyJson } from './json.ts';

export interface UpsertSocialAuthorInput {
  id?: string | undefined;
  platform: SocialPlatform;
  externalId: string;
  handle?: string | undefined;
  displayName?: string | undefined;
  avatarUrl?: string | undefined;
  bio?: string | undefined;
  profileUrl?: string | undefined;
  followerCount?: number | undefined;
  followingCount?: number | undefined;
  postCount?: number | undefined;
  isVerified?: boolean | undefined;
  joinedAt?: string | undefined;
  metadata?: JsonObject | undefined;
  firstSeenAt?: string | undefined;
  lastSeenAt?: string | undefined;
}

export interface SocialAuthorRecord {
  id: string;
  platform: SocialPlatform;
  externalId: string;
  handle?: string | undefined;
  displayName?: string | undefined;
  avatarUrl?: string | undefined;
  bio?: string | undefined;
  profileUrl?: string | undefined;
  followerCount?: number | undefined;
  followingCount?: number | undefined;
  postCount?: number | undefined;
  isVerified?: boolean | undefined;
  joinedAt?: string | undefined;
  metadata: JsonObject;
  firstSeenAt: string;
  lastSeenAt: string;
}

type SocialAuthorRow = typeof socialAuthors.$inferSelect;

/**
 * Canonical social author profiles, deduplicated by platform + external id.
 * Posts and comments keep their flat author columns for query compatibility;
 * this repository owns the enriched profile and its observed timestamps.
 */
export class SocialAuthorRepository {
  constructor(private readonly db: DatabaseClient) {}

  upsert(input: UpsertSocialAuthorInput): SocialAuthorRecord {
    const row = this.db
      .insert(socialAuthors)
      .values(toValues(input))
      .onConflictDoUpdate({
        target: [socialAuthors.platform, socialAuthors.externalId],
        set: conflictUpdateSet(),
      })
      .returning()
      .get();
    return toRecord(row);
  }

  upsertMany(
    inputs: readonly UpsertSocialAuthorInput[],
    executor: DatabaseExecutor = this.db,
  ): SocialAuthorRecord[] {
    const unique = uniqueByKey(inputs, authorKey);
    if (unique.length === 0) {
      return [];
    }
    return executor
      .insert(socialAuthors)
      .values(unique.map(toValues))
      .onConflictDoUpdate({
        target: [socialAuthors.platform, socialAuthors.externalId],
        set: conflictUpdateSet(),
      })
      .returning()
      .all()
      .map(toRecord);
  }

  findById(id: string): SocialAuthorRecord | undefined {
    const row = this.db.select().from(socialAuthors).where(eq(socialAuthors.id, id)).get();
    return row === undefined ? undefined : toRecord(row);
  }

  findByIds(ids: string[]): SocialAuthorRecord[] {
    const unique = [...new Set(ids.filter((id) => id.length > 0))];
    if (unique.length === 0) {
      return [];
    }
    return this.db
      .select()
      .from(socialAuthors)
      .where(inArray(socialAuthors.id, unique))
      .all()
      .map(toRecord);
  }

  findByPlatformExternalId(
    platform: SocialPlatform,
    externalId: string,
  ): SocialAuthorRecord | undefined {
    const row = this.db
      .select()
      .from(socialAuthors)
      .where(and(eq(socialAuthors.platform, platform), eq(socialAuthors.externalId, externalId)))
      .get();
    return row === undefined ? undefined : toRecord(row);
  }

  findByName(platform: SocialPlatform, handle: string): SocialAuthorRecord[] {
    return this.db
      .select()
      .from(socialAuthors)
      .where(and(eq(socialAuthors.platform, platform), eq(socialAuthors.handle, handle)))
      .orderBy(asc(socialAuthors.id))
      .all()
      .map(toRecord);
  }

  list(): SocialAuthorRecord[] {
    return this.db
      .select()
      .from(socialAuthors)
      .orderBy(asc(socialAuthors.platform), asc(socialAuthors.id))
      .all()
      .map(toRecord);
  }
}

function authorKey(input: { platform: string; externalId: string }): string {
  return `${input.platform}\u0000${input.externalId}`;
}

function conflictUpdateSet() {
  return {
    handle: sql`coalesce(excluded.handle, ${socialAuthors.handle})`,
    displayName: sql`coalesce(excluded.display_name, ${socialAuthors.displayName})`,
    avatarUrl: sql`coalesce(excluded.avatar_url, ${socialAuthors.avatarUrl})`,
    bio: sql`coalesce(excluded.bio, ${socialAuthors.bio})`,
    profileUrl: sql`coalesce(excluded.profile_url, ${socialAuthors.profileUrl})`,
    followerCount: sql`coalesce(excluded.follower_count, ${socialAuthors.followerCount})`,
    followingCount: sql`coalesce(excluded.following_count, ${socialAuthors.followingCount})`,
    postCount: sql`coalesce(excluded.post_count, ${socialAuthors.postCount})`,
    isVerified: sql`coalesce(excluded.is_verified, ${socialAuthors.isVerified})`,
    joinedAt: sql`coalesce(excluded.joined_at, ${socialAuthors.joinedAt})`,
    metadataJson: sql`json_patch(${socialAuthors.metadataJson}, excluded.metadata_json)`,
    lastSeenAt: sql`max(excluded.last_seen_at, ${socialAuthors.lastSeenAt})`,
  };
}

function toValues(input: UpsertSocialAuthorInput) {
  return {
    id: input.id ?? newId(),
    platform: input.platform,
    externalId: input.externalId,
    handle: input.handle ?? null,
    displayName: input.displayName ?? null,
    avatarUrl: input.avatarUrl ?? null,
    bio: input.bio ?? null,
    profileUrl: input.profileUrl ?? null,
    followerCount: input.followerCount ?? null,
    followingCount: input.followingCount ?? null,
    postCount: input.postCount ?? null,
    isVerified: input.isVerified ?? null,
    joinedAt: input.joinedAt ?? null,
    metadataJson: stringifyJson(input.metadata ?? {}),
    firstSeenAt: input.firstSeenAt ?? input.lastSeenAt ?? new Date().toISOString(),
    lastSeenAt: input.lastSeenAt ?? input.firstSeenAt ?? new Date().toISOString(),
  };
}

function toRecord(row: SocialAuthorRow): SocialAuthorRecord {
  return {
    id: row.id,
    platform: row.platform as SocialPlatform,
    externalId: row.externalId,
    ...(row.handle === null ? {} : { handle: row.handle }),
    ...(row.displayName === null ? {} : { displayName: row.displayName }),
    ...(row.avatarUrl === null ? {} : { avatarUrl: row.avatarUrl }),
    ...(row.bio === null ? {} : { bio: row.bio }),
    ...(row.profileUrl === null ? {} : { profileUrl: row.profileUrl }),
    ...(row.followerCount === null ? {} : { followerCount: row.followerCount }),
    ...(row.followingCount === null ? {} : { followingCount: row.followingCount }),
    ...(row.postCount === null ? {} : { postCount: row.postCount }),
    ...(row.isVerified === null ? {} : { isVerified: row.isVerified }),
    ...(row.joinedAt === null ? {} : { joinedAt: row.joinedAt }),
    metadata: parseJson<JsonObject>(row.metadataJson, {}),
    firstSeenAt: row.firstSeenAt,
    lastSeenAt: row.lastSeenAt,
  };
}
