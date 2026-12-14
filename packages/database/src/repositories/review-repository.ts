import { asc, count, desc, eq, type SQL } from 'drizzle-orm';

import type { DatabaseClient } from '../client.ts';
import { reviews } from '../schema/index.ts';

/** Narrow, read-only view of a persisted review. */
export interface ReviewRecord {
  id: string;
  listingId: string;
  rating: number;
  content: string;
  language?: string | undefined;
  country?: string | undefined;
  createdAt: string;
  collectedAt: string;
  evidenceId?: string | undefined;
}

/** Review row joined to the listing it belongs to, for the product review tab. */
export interface ProductReviewRecord extends ReviewRecord {
  platform: string;
  listingTitle: string;
  listingUrl: string;
}

export interface ProductReviewPage {
  items: ProductReviewRecord[];
  total: number;
}

type ReviewRow = typeof reviews.$inferSelect;

/**
 * Read access to the ingested `reviews` table.
 *
 * Rows are written by the collection pipeline; this repository never inserts or
 * invents reviews. Ordering is deterministic (`createdAt` descending, then `id`
 * ascending) so callers such as customer-theme extraction see a stable corpus.
 */
export class ReviewRepository {
  constructor(private readonly db: DatabaseClient) {}

  listByListing(listingId: string, limit?: number): ReviewRecord[] {
    return this.selectReviews(eq(reviews.listingId, listingId), limit);
  }

  listAll(limit?: number): ReviewRecord[] {
    return this.selectReviews(undefined, limit);
  }

  count(): number {
    const row = this.db.select({ value: count() }).from(reviews).get();
    return Number(row?.value ?? 0);
  }

  /**
   * Newest reviews across every listing of one product, joined to the listing
   * so the UI can link back to the source page. Pagination is applied in SQL;
   * a missing product or no reviews yields an empty page, never fabricated rows.
   */
  listByProduct(
    productId: string,
    options: { limit?: number | undefined; offset?: number | undefined } = {},
  ): ProductReviewPage {
    const limit = Math.max(1, Math.trunc(options.limit ?? 50));
    const offset = Math.max(0, Math.trunc(options.offset ?? 0));
    const rows = this.db.$client
      .prepare(
        `SELECT r.id, r.listing_id, r.rating, r.content, r.language, r.country,
                r.created_at, r.collected_at, r.evidence_id,
                l.platform_id, l.title AS listing_title, l.url AS listing_url
           FROM reviews r
           JOIN platform_listings l ON l.id = r.listing_id
          WHERE l.product_id = ?
          ORDER BY r.created_at DESC, r.id ASC
          LIMIT ? OFFSET ?`,
      )
      .all(productId, limit, offset) as Array<{
      id: string;
      listing_id: string;
      rating: number;
      content: string;
      language: string | null;
      country: string | null;
      created_at: string;
      collected_at: string;
      evidence_id: string | null;
      platform_id: string;
      listing_title: string;
      listing_url: string;
    }>;
    const counted = this.db.$client
      .prepare(
        `SELECT COUNT(*) AS total
           FROM reviews r
           JOIN platform_listings l ON l.id = r.listing_id
          WHERE l.product_id = ?`,
      )
      .get(productId) as { total: number } | undefined;

    return {
      total: counted?.total ?? 0,
      items: rows.map((row) => ({
        id: row.id,
        listingId: row.listing_id,
        rating: row.rating,
        content: row.content,
        ...(row.language === null ? {} : { language: row.language }),
        ...(row.country === null ? {} : { country: row.country }),
        createdAt: row.created_at,
        collectedAt: row.collected_at,
        ...(row.evidence_id === null ? {} : { evidenceId: row.evidence_id }),
        platform: row.platform_id,
        listingTitle: row.listing_title,
        listingUrl: row.listing_url,
      })),
    };
  }

  private selectReviews(condition: SQL | undefined, limit: number | undefined): ReviewRecord[] {
    let statement = this.db.select().from(reviews).$dynamic();
    if (condition !== undefined) {
      statement = statement.where(condition);
    }
    statement = statement.orderBy(desc(reviews.createdAt), asc(reviews.id));
    if (limit !== undefined) {
      statement = statement.limit(limit);
    }
    return statement.all().map(toReview);
  }
}

function toReview(row: ReviewRow): ReviewRecord {
  return {
    id: row.id,
    listingId: row.listingId,
    rating: row.rating,
    content: row.content,
    language: row.language ?? undefined,
    country: row.country ?? undefined,
    createdAt: row.createdAt,
    collectedAt: row.collectedAt,
    evidenceId: row.evidenceId ?? undefined,
  };
}
