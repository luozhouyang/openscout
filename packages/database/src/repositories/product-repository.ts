import { eq, isNull, sql } from 'drizzle-orm';

import type { JsonObject } from '@product-scout/contracts';

import type { DatabaseClient } from '../client.ts';
import { productMatches, products } from '../schema/index.ts';
import { nowIso, parseJson, stringifyJson } from './json.ts';

export type ProductStatus = 'provisional' | 'confirmed' | 'archived';
export type ProductDecision = 'undecided' | 'watch' | 'pursue' | 'reject';

export interface ProductRecord {
  id: string;
  canonicalName: string;
  description?: string | undefined;
  categoryId?: string | undefined;
  productType: string;
  attributes: JsonObject;
  status: ProductStatus;
  decision: ProductDecision;
  mergedIntoId?: string | undefined;
  notes?: string | undefined;
  createdAt: string;
  updatedAt: string;
}

export interface CreateProductInput {
  id: string;
  canonicalName: string;
  description?: string | undefined;
  categoryId?: string | undefined;
  productType?: string | undefined;
  attributes?: JsonObject | undefined;
  status?: ProductStatus | undefined;
  decision?: ProductDecision | undefined;
  notes?: string | undefined;
  createdAt?: string | undefined;
  updatedAt?: string | undefined;
}

export interface UpdateProductInput {
  canonicalName?: string | undefined;
  description?: string | null | undefined;
  notes?: string | null | undefined;
  status?: ProductStatus | undefined;
  decision?: ProductDecision | undefined;
  mergedIntoId?: string | null | undefined;
}

export interface ProductListQuery {
  query?: string | undefined;
  platformId?: string | undefined;
  status?: ProductStatus | undefined;
  decision?: ProductDecision | undefined;
  /** The archived view opts in explicitly; every other view hides archived rows. */
  includeArchived?: boolean | undefined;
  sort?: 'lastSeen' | 'opportunityScore' | 'profitMargin' | 'reviewCount' | 'name' | undefined;
  limit: number;
  offset: number;
}

export interface ProductPriceRange {
  currency: string;
  min: number;
  max: number;
  count: number;
}

export interface ProductListRowRecord {
  id: string;
  canonicalName: string;
  status: ProductStatus;
  decision: ProductDecision;
  platforms: string[];
  listingCount: number;
  priceRanges: ProductPriceRange[];
  thumbnailUrl?: string | undefined;
  reviewCount?: number | undefined;
  reviewCoverage: number;
  opportunityScore?: number | undefined;
  profitMargin?: number | undefined;
  firstSeenAt?: string | undefined;
  lastSeenAt?: string | undefined;
}

export interface ProductListResult {
  items: ProductListRowRecord[];
  total: number;
}

interface RawProductRow {
  id: string;
  canonical_name: string;
  status: string;
  decision: string;
  platforms: string | null;
  listing_count: number;
  price_ranges_json: string | null;
  thumbnail_url: string | null;
  review_count: number | null;
  reviews_covered: number;
  opportunity_score: number | null;
  profit_margin: number | null;
  first_seen_at: string | null;
  last_seen_at: string | null;
}

type ProductRow = typeof products.$inferSelect;

const LIST_WHERE = `
WHERE (? = 1 OR p.status <> 'archived')
  AND (? IS NULL OR p.canonical_name LIKE '%' || ? || '%' OR EXISTS (
    SELECT 1 FROM platform_listings l WHERE l.product_id = p.id AND l.title LIKE '%' || ? || '%'
  ))
  AND (? IS NULL OR p.status = ?)
  AND (? IS NULL OR p.decision = ?)
  AND (? IS NULL OR EXISTS (
    SELECT 1 FROM platform_listings l WHERE l.product_id = p.id AND l.platform_id = ?
  ))`;

const LIST_SQL = `
SELECT
  p.id,
  p.canonical_name,
  p.status,
  p.decision,
  (SELECT GROUP_CONCAT(DISTINCT l.platform_id) FROM platform_listings l WHERE l.product_id = p.id) AS platforms,
  (SELECT COUNT(*) FROM platform_listings l WHERE l.product_id = p.id) AS listing_count,
  (SELECT json_group_array(json_object('currency', currency, 'min', min_price, 'max', max_price, 'count', count))
     FROM (
       SELECT currency, MIN(price) AS min_price, MAX(price) AS max_price, COUNT(*) AS count
       FROM platform_listings
       WHERE product_id = p.id AND price IS NOT NULL AND currency IS NOT NULL
       GROUP BY currency
     )) AS price_ranges_json,
  (SELECT json_extract(l.image_urls_json, '$[0]')
     FROM platform_listings l
     WHERE l.product_id = p.id
       AND json_array_length(l.image_urls_json) > 0
       AND coalesce(json_extract(l.image_urls_json, '$[0]'), '') <> ''
     ORDER BY l.last_seen_at DESC, l.id ASC
     LIMIT 1) AS thumbnail_url,
  (SELECT SUM(o.review_count)
     FROM platform_listings l
     JOIN listing_observations o ON o.id = (
       SELECT o2.id FROM listing_observations o2
       WHERE o2.listing_id = l.id
       ORDER BY o2.observed_at DESC, o2.id DESC
       LIMIT 1
     )
     WHERE l.product_id = p.id AND o.review_count IS NOT NULL) AS review_count,
  (SELECT COUNT(DISTINCT l.id)
     FROM platform_listings l
     JOIN listing_observations o ON o.id = (
       SELECT o2.id FROM listing_observations o2
       WHERE o2.listing_id = l.id
       ORDER BY o2.observed_at DESC, o2.id DESC
       LIMIT 1
     )
     WHERE l.product_id = p.id AND o.review_count IS NOT NULL) AS reviews_covered,
  (SELECT MAX(op.score)
     FROM product_opportunities po
     JOIN opportunities op ON op.id = po.opportunity_id
     WHERE po.product_id = p.id) AS opportunity_score,
  (SELECT json_extract(ps.result_json, '$.netMargin')
     FROM profit_scenarios ps
     WHERE ps.product_id = p.id
     ORDER BY ps.created_at DESC, ps.id DESC
     LIMIT 1) AS profit_margin,
  (SELECT MIN(l.first_seen_at) FROM platform_listings l WHERE l.product_id = p.id) AS first_seen_at,
  (SELECT MAX(l.last_seen_at) FROM platform_listings l WHERE l.product_id = p.id) AS last_seen_at
FROM products p
${LIST_WHERE}
ORDER BY
  CASE WHEN ? = 'name' THEN p.canonical_name END ASC,
  CASE WHEN ? = 'lastSeen' THEN last_seen_at END DESC,
  CASE WHEN ? = 'reviewCount' THEN review_count END DESC,
  CASE WHEN ? = 'opportunityScore' THEN opportunity_score END DESC,
  CASE WHEN ? = 'profitMargin' THEN profit_margin END DESC,
  p.updated_at DESC,
  p.id ASC
LIMIT ? OFFSET ?;`;

const COUNT_SQL = `SELECT COUNT(*) AS total FROM products p ${LIST_WHERE};`;

/** The filters bound by `LIST_WHERE`, in placeholder order. */
function whereParams(query: ProductListQuery): unknown[] {
  const text = query.query === undefined || query.query.length === 0 ? null : query.query;
  const status = query.status ?? null;
  const decision = query.decision ?? null;
  const platformId = query.platformId ?? null;
  return [
    query.includeArchived === true ? 1 : 0,
    text,
    text,
    text,
    status,
    status,
    decision,
    decision,
    platformId,
    platformId,
  ];
}

/**
 * Product CRUD plus the products list read model.
 *
 * The list view aggregates listing, price, review, opportunity and profit
 * signals in one bounded query: a missing signal (no observations, no scored
 * opportunity, no profit scenario) is omitted rather than reported as zero.
 */
export class ProductRepository {
  constructor(private readonly db: DatabaseClient) {}

  create(input: CreateProductInput): ProductRecord {
    const timestamp = input.createdAt ?? nowIso();
    const row = this.db
      .insert(products)
      .values({
        id: input.id,
        canonicalName: input.canonicalName,
        description: input.description ?? null,
        categoryId: input.categoryId ?? null,
        productType: input.productType ?? 'unknown',
        attributesJson: stringifyJson(input.attributes ?? {}),
        status: input.status ?? 'provisional',
        decision: input.decision ?? 'undecided',
        mergedIntoId: null,
        notes: input.notes ?? null,
        createdAt: timestamp,
        updatedAt: input.updatedAt ?? timestamp,
      })
      .returning()
      .get();

    return toRecord(row);
  }

  findById(id: string): ProductRecord | undefined {
    const row = this.db.select().from(products).where(eq(products.id, id)).get();
    return row ? toRecord(row) : undefined;
  }

  /** Applies the supplied fields only; absent fields keep their stored value. */
  update(id: string, input: UpdateProductInput): ProductRecord | undefined {
    const patch: Partial<typeof products.$inferInsert> = { updatedAt: nowIso() };
    if (input.canonicalName !== undefined) {
      patch.canonicalName = input.canonicalName;
    }
    if (input.description !== undefined) {
      patch.description = input.description;
    }
    if (input.notes !== undefined) {
      patch.notes = input.notes;
    }
    if (input.status !== undefined) {
      patch.status = input.status;
    }
    if (input.decision !== undefined) {
      patch.decision = input.decision;
    }
    if (input.mergedIntoId !== undefined) {
      patch.mergedIntoId = input.mergedIntoId;
    }

    const row = this.db.update(products).set(patch).where(eq(products.id, id)).returning().get();

    return row ? toRecord(row) : undefined;
  }

  list(query: ProductListQuery): ProductListResult {
    const filters = whereParams(query);
    const sort = query.sort ?? null;
    const rows = this.db.$client
      .prepare(LIST_SQL)
      .all(...filters, sort, sort, sort, sort, sort, query.limit, query.offset) as RawProductRow[];

    const counted = this.db.$client.prepare(COUNT_SQL).get(...filters) as
      | { total: number }
      | undefined;

    return {
      items: rows.map(toListRow),
      total: counted?.total ?? 0,
    };
  }

  /**
   * Pending match proposals: globally, or only those touching a listing of the
   * given product. `reviewedAt` is what separates a proposal from a decision.
   */
  countPendingMatches(productId?: string): number {
    if (productId === undefined) {
      const row = this.db
        .select({ count: sql<number>`count(*)` })
        .from(productMatches)
        .where(isNull(productMatches.reviewedAt))
        .get();
      return row?.count ?? 0;
    }

    const row = this.db.$client
      .prepare(
        `SELECT COUNT(*) AS count
           FROM product_matches m
          WHERE m.reviewed_at IS NULL
            AND (EXISTS (SELECT 1 FROM platform_listings l WHERE l.id = m.source_listing_id AND l.product_id = ?)
              OR EXISTS (SELECT 1 FROM platform_listings l WHERE l.id = m.target_listing_id AND l.product_id = ?))`,
      )
      .get(productId, productId) as { count: number } | undefined;

    return row?.count ?? 0;
  }
}

function toRecord(row: ProductRow): ProductRecord {
  return {
    id: row.id,
    canonicalName: row.canonicalName,
    ...(row.description === null ? {} : { description: row.description }),
    ...(row.categoryId === null ? {} : { categoryId: row.categoryId }),
    productType: row.productType,
    attributes: parseJson<JsonObject>(row.attributesJson, {}),
    status: row.status as ProductStatus,
    decision: row.decision as ProductDecision,
    ...(row.mergedIntoId === null ? {} : { mergedIntoId: row.mergedIntoId }),
    ...(row.notes === null ? {} : { notes: row.notes }),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toListRow(row: RawProductRow): ProductListRowRecord {
  const listingCount = row.listing_count;
  return {
    id: row.id,
    canonicalName: row.canonical_name,
    status: row.status as ProductStatus,
    decision: row.decision as ProductDecision,
    platforms: row.platforms === null ? [] : row.platforms.split(',').sort(),
    listingCount,
    priceRanges: parseJson<ProductPriceRange[]>(row.price_ranges_json, []),
    ...(row.thumbnail_url === null ? {} : { thumbnailUrl: row.thumbnail_url }),
    ...(row.review_count === null ? {} : { reviewCount: row.review_count }),
    reviewCoverage: listingCount === 0 ? 0 : row.reviews_covered / listingCount,
    ...(row.opportunity_score === null ? {} : { opportunityScore: row.opportunity_score }),
    ...(row.profit_margin === null ? {} : { profitMargin: row.profit_margin }),
    ...(row.first_seen_at === null ? {} : { firstSeenAt: row.first_seen_at }),
    ...(row.last_seen_at === null ? {} : { lastSeenAt: row.last_seen_at }),
  };
}
