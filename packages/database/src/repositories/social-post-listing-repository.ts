import { asc, desc, eq, inArray, sql } from 'drizzle-orm';

import type { DatabaseClient, DatabaseExecutor } from '../client.ts';
import { socialPostListings } from '../schema/index.ts';
import { nowIso } from './json.ts';

export type SocialMentionType = 'product_link' | 'brand' | 'title_match' | 'hashtag' | 'manual';

export type SocialLinkMethod = 'url' | 'fuzzy' | 'llm' | 'manual';

export interface UpsertSocialPostListingInput {
  postId: string;
  listingId: string;
  mentionType: SocialMentionType;
  method: SocialLinkMethod;
  confidence: number;
  evidenceId?: string | undefined;
  reviewedAt?: string | undefined;
  createdAt?: string | undefined;
}

export interface SocialPostListingRecord {
  postId: string;
  listingId: string;
  mentionType: SocialMentionType;
  method: SocialLinkMethod;
  confidence: number;
  evidenceId?: string | undefined;
  reviewedAt?: string | undefined;
  createdAt: string;
}

type SocialPostListingRow = typeof socialPostListings.$inferSelect;

/**
 * Persistence for the post ↔ listing bridge.
 *
 * The composite key is `(postId, listingId)`; re-running a matching pass
 * updates the mention type, method, confidence and evidence but keeps the
 * original creation time.
 */
export class SocialPostListingRepository {
  constructor(private readonly db: DatabaseClient) {}

  upsert(input: UpsertSocialPostListingInput): SocialPostListingRecord {
    const record = this.upsertMany([input])[0];
    if (record === undefined) {
      throw new Error(`social post listing ${input.postId}/${input.listingId} was not persisted`);
    }
    return record;
  }

  /**
   * Upsert a batch of post ↔ listing links in one statement, deduplicated by
   * `(postId, listingId)` and returned in the deduplicated input order.
   */
  upsertMany(
    inputs: readonly UpsertSocialPostListingInput[],
    executor: DatabaseExecutor = this.db,
  ): SocialPostListingRecord[] {
    const unique = uniqueByKey(inputs, (input) => listingKey(input.postId, input.listingId));
    if (unique.length === 0) {
      return [];
    }

    const rows = executor
      .insert(socialPostListings)
      .values(unique.map(toValues))
      .onConflictDoUpdate({
        target: [socialPostListings.postId, socialPostListings.listingId],
        // The original createdAt survives a replay.
        set: {
          mentionType: sql`excluded.mention_type`,
          method: sql`excluded.method`,
          confidence: sql`excluded.confidence`,
          evidenceId: sql`excluded.evidence_id`,
          reviewedAt: sql`excluded.reviewed_at`,
        },
      })
      .returning()
      .all();

    const byKey = new Map(rows.map((row) => [listingKey(row.postId, row.listingId), row]));
    return unique.map((input) => {
      const row = byKey.get(listingKey(input.postId, input.listingId));
      if (row === undefined) {
        throw new Error(`social post listing ${input.postId}/${input.listingId} was not persisted`);
      }
      return toRecord(row);
    });
  }

  /** Links for any of the listings, newest created first, then post id ascending. */
  listByListingIds(listingIds: readonly string[]): SocialPostListingRecord[] {
    const ids = uniqueStrings(listingIds);
    if (ids.length === 0) {
      return [];
    }

    return this.db
      .select()
      .from(socialPostListings)
      .where(inArray(socialPostListings.listingId, ids))
      .orderBy(
        desc(socialPostListings.createdAt),
        asc(socialPostListings.postId),
        asc(socialPostListings.listingId),
      )
      .all()
      .map(toRecord);
  }

  /** Posts linked to a listing, newest link first, then post id ascending. */
  listByListing(listingId: string, limit?: number): SocialPostListingRecord[] {
    let statement = this.db
      .select()
      .from(socialPostListings)
      .where(eq(socialPostListings.listingId, listingId))
      .$dynamic();
    statement = statement.orderBy(
      desc(socialPostListings.createdAt),
      asc(socialPostListings.postId),
    );
    if (limit !== undefined) {
      statement = statement.limit(limit);
    }
    return statement.all().map(toRecord);
  }
}

function toValues(input: UpsertSocialPostListingInput) {
  return {
    postId: input.postId,
    listingId: input.listingId,
    mentionType: input.mentionType,
    method: input.method,
    confidence: input.confidence,
    evidenceId: input.evidenceId ?? null,
    reviewedAt: input.reviewedAt ?? null,
    createdAt: input.createdAt ?? nowIso(),
  };
}

function listingKey(postId: string, listingId: string): string {
  return `${postId}\u0000${listingId}`;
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

function toRecord(row: SocialPostListingRow): SocialPostListingRecord {
  return {
    postId: row.postId,
    listingId: row.listingId,
    mentionType: row.mentionType as SocialMentionType,
    method: row.method as SocialLinkMethod,
    confidence: row.confidence,
    ...(row.evidenceId === null ? {} : { evidenceId: row.evidenceId }),
    ...(row.reviewedAt === null ? {} : { reviewedAt: row.reviewedAt }),
    createdAt: row.createdAt,
  };
}
