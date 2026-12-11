import { asc, desc, eq } from 'drizzle-orm';

import type { DatabaseClient } from '../client.ts';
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
    const values = {
      postId: input.postId,
      listingId: input.listingId,
      mentionType: input.mentionType,
      method: input.method,
      confidence: input.confidence,
      evidenceId: input.evidenceId ?? null,
      reviewedAt: input.reviewedAt ?? null,
      createdAt: input.createdAt ?? nowIso(),
    };

    const row = this.db
      .insert(socialPostListings)
      .values(values)
      .onConflictDoUpdate({
        target: [socialPostListings.postId, socialPostListings.listingId],
        set: {
          mentionType: values.mentionType,
          method: values.method,
          confidence: values.confidence,
          evidenceId: values.evidenceId,
          reviewedAt: values.reviewedAt,
        },
      })
      .returning()
      .get();

    return toRecord(row);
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
