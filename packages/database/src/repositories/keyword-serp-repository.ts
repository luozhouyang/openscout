import { asc, desc, eq, inArray } from 'drizzle-orm';

import type { KeywordSummary } from '@product-scout/contracts';
import { newId } from '@product-scout/shared';

import type { DatabaseClient } from '../client.ts';
import { keywordSerpResults, keywordSerpSnapshots } from '../schema/index.ts';
import { nowIso } from './json.ts';

export type KeywordSerpResultType = 'organic' | 'sponsored' | 'unknown';

/** One persisted search-results position. */
export interface KeywordSerpResultRecord {
  id: string;
  snapshotId: string;
  position: number;
  page?: number | undefined;
  resultType: KeywordSerpResultType;
  listingId?: string | undefined;
  platform: string;
  listingExternalId: string;
  title?: string | undefined;
  url?: string | undefined;
  price?: number | undefined;
  currency?: string | undefined;
  rating?: number | undefined;
  reviewCount?: number | undefined;
  evidenceId?: string | undefined;
}

/** One persisted search-results page with its ordered results. */
export interface KeywordSerpSnapshotRecord {
  id: string;
  keywordId: string;
  platformId: string;
  marketId?: string | undefined;
  queryText: string;
  observedAt: string;
  sourceTaskId?: string | undefined;
  pageIndex?: number | undefined;
  evidenceId?: string | undefined;
  createdAt: string;
  results: KeywordSerpResultRecord[];
}

export interface SaveKeywordSerpResultInput {
  /** Optional stable id; a generated id is used when absent. */
  id?: string | undefined;
  position: number;
  page?: number | undefined;
  resultType: KeywordSerpResultType;
  listingId?: string | undefined;
  platform: string;
  listingExternalId: string;
  title?: string | undefined;
  url?: string | undefined;
  price?: number | undefined;
  currency?: string | undefined;
  rating?: number | undefined;
  reviewCount?: number | undefined;
  evidenceId?: string | undefined;
}

export interface SaveKeywordSnapshotInput {
  keywordId: string;
  platformId: string;
  marketId?: string | undefined;
  queryText: string;
  observedAt: string;
  sourceTaskId?: string | undefined;
  pageIndex?: number | undefined;
  evidenceId?: string | undefined;
  results: SaveKeywordSerpResultInput[];
}

export interface SaveKeywordSnapshotResult {
  snapshotId: string;
  resultCount: number;
}

/** A product aggregated across every snapshot of one keyword. */
export interface KeywordProductRankRecord {
  productId: string;
  productName: string;
  bestRank: number;
  latestRank: number;
  appearances: number;
  sponsoredAppearances: number;
  lastSeenAt: string;
  platforms: string[];
}

/** A keyword aggregated across every snapshot that ranked one product. */
export interface KeywordObservedRecord {
  keywordId: string;
  term: string;
  marketId?: string | undefined;
  bestRank: number;
  latestRank: number;
  appearances: number;
  sponsoredAppearances: number;
  lastSeenAt: string;
  platforms: string[];
  latestEvidenceId?: string | undefined;
}

export type KeywordSummaryRow = Omit<
  KeywordSummary,
  'latestSearchVolume' | 'latestTrendIndex' | 'latestMetricAt'
>;

export interface KeywordSummaryQuery {
  query?: string | undefined;
  marketId?: string | undefined;
  platformId?: string | undefined;
  limit: number;
  offset: number;
}

export interface KeywordSummaryPage {
  items: KeywordSummaryRow[];
  total: number;
}

type SnapshotRow = typeof keywordSerpSnapshots.$inferSelect;
type ResultRow = typeof keywordSerpResults.$inferSelect;

/**
 * Persistence for observed keyword search-results pages.
 *
 * The repository owns no read-model invention: counts and ranks are SQL
 * aggregates over persisted result rows, and a keyword with no snapshot keeps
 * zero counts with an absent `latestObservedAt`.
 */
export class KeywordSerpRepository {
  private readonly createId: () => string;
  private readonly now: () => string;

  constructor(
    private readonly db: DatabaseClient,
    createId: () => string = newId,
    now: () => string = nowIso,
  ) {
    this.createId = createId;
    this.now = now;
  }

  /** Write a page and all its positions atomically. */
  saveSnapshot(input: SaveKeywordSnapshotInput): SaveKeywordSnapshotResult {
    const snapshotId = this.createId();
    const createdAt = this.now();

    this.db.transaction((tx) => {
      tx.insert(keywordSerpSnapshots)
        .values({
          id: snapshotId,
          keywordId: input.keywordId,
          platformId: input.platformId,
          marketId: input.marketId ?? null,
          queryText: input.queryText,
          observedAt: input.observedAt,
          sourceTaskId: input.sourceTaskId ?? null,
          pageIndex: input.pageIndex ?? null,
          evidenceId: input.evidenceId ?? null,
          createdAt,
        })
        .run();

      for (const result of input.results) {
        tx.insert(keywordSerpResults)
          .values({
            id: result.id ?? this.createId(),
            snapshotId,
            position: result.position,
            page: result.page ?? null,
            resultType: result.resultType,
            listingId: result.listingId ?? null,
            platform: result.platform,
            listingExternalId: result.listingExternalId,
            title: result.title ?? null,
            url: result.url ?? null,
            price: result.price ?? null,
            currency: result.currency ?? null,
            rating: result.rating ?? null,
            reviewCount: result.reviewCount ?? null,
            evidenceId: result.evidenceId ?? null,
            createdAt,
          })
          .run();
      }
    });

    return { snapshotId, resultCount: input.results.length };
  }

  /** Newest snapshots first, each with results ordered by page and position. */
  listSnapshots(keywordId: string, limit = 20): KeywordSerpSnapshotRecord[] {
    const snapshots = this.db
      .select()
      .from(keywordSerpSnapshots)
      .where(eq(keywordSerpSnapshots.keywordId, keywordId))
      .orderBy(
        desc(keywordSerpSnapshots.observedAt),
        desc(keywordSerpSnapshots.createdAt),
        asc(keywordSerpSnapshots.id),
      )
      .limit(Math.max(1, limit))
      .all();

    if (snapshots.length === 0) {
      return [];
    }

    const results = this.db
      .select()
      .from(keywordSerpResults)
      .where(
        inArray(
          keywordSerpResults.snapshotId,
          snapshots.map((snapshot) => snapshot.id),
        ),
      )
      .orderBy(
        asc(keywordSerpResults.snapshotId),
        asc(keywordSerpResults.page),
        asc(keywordSerpResults.position),
        asc(keywordSerpResults.id),
      )
      .all();

    const resultsBySnapshot = new Map<string, KeywordSerpResultRecord[]>();
    for (const row of results) {
      const bucket = resultsBySnapshot.get(row.snapshotId);
      const result = toResultRecord(row);
      if (bucket === undefined) {
        resultsBySnapshot.set(row.snapshotId, [result]);
      } else {
        bucket.push(result);
      }
    }

    return snapshots.map((snapshot) => ({
      ...toSnapshotRecord(snapshot),
      results: resultsBySnapshot.get(snapshot.id) ?? [],
    }));
  }

  /**
   * Products observed under a keyword, with the best rank per product, the
   * latest rank from its most recent snapshot, and distinct appearance counts.
   */
  listProductsForKeyword(keywordId: string, limit = 50): KeywordProductRankRecord[] {
    const rows = this.db.$client
      .prepare(
        `SELECT pl.product_id AS product_id,
                p.canonical_name AS product_name,
                MIN(r.position) AS best_rank,
                (SELECT r2.position
                   FROM keyword_serp_results r2
                   JOIN keyword_serp_snapshots s2 ON s2.id = r2.snapshot_id
                  WHERE r2.listing_id = pl.id AND s2.keyword_id = ?
                  ORDER BY s2.observed_at DESC, s2.id DESC, r2.position ASC
                  LIMIT 1) AS latest_rank,
                COUNT(DISTINCT r.snapshot_id) AS appearances,
                COUNT(DISTINCT CASE WHEN r.result_type = 'sponsored' THEN r.snapshot_id END)
                  AS sponsored_appearances,
                MAX(s.observed_at) AS last_seen_at,
                GROUP_CONCAT(DISTINCT r.platform) AS platforms
           FROM keyword_serp_results r
           JOIN keyword_serp_snapshots s ON s.id = r.snapshot_id
           JOIN platform_listings pl ON pl.id = r.listing_id
           JOIN products p ON p.id = pl.product_id
          WHERE s.keyword_id = ?
          GROUP BY pl.product_id, p.canonical_name
          ORDER BY best_rank ASC, last_seen_at DESC, pl.product_id ASC
          LIMIT ?`,
      )
      .all(keywordId, keywordId, Math.max(1, limit)) as Array<{
      product_id: string;
      product_name: string;
      best_rank: number;
      latest_rank: number | null;
      appearances: number;
      sponsored_appearances: number;
      last_seen_at: string;
      platforms: string | null;
    }>;

    return rows.map((row) => ({
      productId: row.product_id,
      productName: row.product_name,
      bestRank: row.best_rank,
      latestRank: row.latest_rank ?? row.best_rank,
      appearances: row.appearances,
      sponsoredAppearances: row.sponsored_appearances,
      lastSeenAt: row.last_seen_at,
      platforms: splitPlatforms(row.platforms),
    }));
  }

  /** Keywords a product was observed under, aggregated over its listings. */
  listObservedForProduct(productId: string): KeywordObservedRecord[] {
    const rows = this.db.$client
      .prepare(
        `SELECT s.keyword_id AS keyword_id,
                k.term AS term,
                k.market_id AS market_id,
                MIN(r.position) AS best_rank,
                (SELECT r2.position
                   FROM keyword_serp_results r2
                   JOIN keyword_serp_snapshots s2 ON s2.id = r2.snapshot_id
                  WHERE r2.listing_id = r.listing_id AND s2.keyword_id = s.keyword_id
                  ORDER BY s2.observed_at DESC, s2.id DESC, r2.position ASC
                  LIMIT 1) AS latest_rank,
                COUNT(DISTINCT r.snapshot_id) AS appearances,
                COUNT(DISTINCT CASE WHEN r.result_type = 'sponsored' THEN r.snapshot_id END)
                  AS sponsored_appearances,
                MAX(s.observed_at) AS last_seen_at,
                GROUP_CONCAT(DISTINCT r.platform) AS platforms,
                (SELECT s2.evidence_id
                   FROM keyword_serp_results r2
                   JOIN keyword_serp_snapshots s2 ON s2.id = r2.snapshot_id
                  WHERE r2.listing_id = r.listing_id AND s2.keyword_id = s.keyword_id
                  ORDER BY s2.observed_at DESC, s2.id DESC, r2.position ASC
                  LIMIT 1) AS latest_evidence_id
           FROM keyword_serp_results r
           JOIN keyword_serp_snapshots s ON s.id = r.snapshot_id
           JOIN keywords k ON k.id = s.keyword_id
           JOIN platform_listings pl ON pl.id = r.listing_id
          WHERE pl.product_id = ?
          GROUP BY s.keyword_id, k.term, k.market_id
          ORDER BY best_rank ASC, last_seen_at DESC, s.keyword_id ASC`,
      )
      .all(productId) as Array<{
      keyword_id: string;
      term: string;
      market_id: string | null;
      best_rank: number;
      latest_rank: number | null;
      appearances: number;
      sponsored_appearances: number;
      last_seen_at: string;
      platforms: string | null;
      latest_evidence_id: string | null;
    }>;

    return rows.map((row) => ({
      keywordId: row.keyword_id,
      term: row.term,
      ...(row.market_id === null ? {} : { marketId: row.market_id }),
      bestRank: row.best_rank,
      latestRank: row.latest_rank ?? row.best_rank,
      appearances: row.appearances,
      sponsoredAppearances: row.sponsored_appearances,
      lastSeenAt: row.last_seen_at,
      platforms: splitPlatforms(row.platforms),
      ...(row.latest_evidence_id === null ? {} : { latestEvidenceId: row.latest_evidence_id }),
    }));
  }

  /**
   * Paginated keyword library rows.
   *
   * Unobserved keywords are included with zero counts and no
   * `latestObservedAt`; ordering keeps observed rows first and breaks ties by
   * term then id so pages stay stable.
   */
  listKeywordSummaries(input: KeywordSummaryQuery): KeywordSummaryPage {
    const clauses: string[] = [];
    const params: unknown[] = [];
    const text = input.query?.trim();

    if (text !== undefined && text.length > 0) {
      const pattern = `%${escapeLike(text)}%`;
      clauses.push(`(k.term LIKE ? ESCAPE '\\' OR k.normalized_term LIKE ? ESCAPE '\\')`);
      params.push(pattern, pattern);
    }
    if (input.marketId !== undefined) {
      clauses.push('k.market_id = ?');
      params.push(input.marketId);
    }
    if (input.platformId !== undefined) {
      clauses.push(
        `EXISTS (
           SELECT 1 FROM keyword_serp_snapshots sx
            WHERE sx.keyword_id = k.id AND sx.platform_id = ?
         )`,
      );
      params.push(input.platformId);
    }

    const where = clauses.length === 0 ? '' : `WHERE ${clauses.join(' AND ')}`;

    const rows = this.db.$client
      .prepare(
        `SELECT k.id AS id,
                k.term AS term,
                k.normalized_term AS normalized_term,
                k.market_id AS market_id,
                COUNT(DISTINCT s.id) AS snapshot_count,
                COUNT(r.id) AS result_count,
                COUNT(DISTINCT pl.product_id) AS product_count,
                MAX(s.observed_at) AS latest_observed_at,
                GROUP_CONCAT(DISTINCT s.platform_id) AS platforms,
                MIN(r.position) AS best_rank
           FROM keywords k
           LEFT JOIN keyword_serp_snapshots s ON s.keyword_id = k.id
           LEFT JOIN keyword_serp_results r ON r.snapshot_id = s.id
           LEFT JOIN platform_listings pl ON pl.id = r.listing_id
           ${where}
           GROUP BY k.id, k.term, k.normalized_term, k.market_id
           ORDER BY CASE WHEN MAX(s.observed_at) IS NULL THEN 1 ELSE 0 END ASC,
                    MAX(s.observed_at) DESC,
                    k.term ASC,
                    k.id ASC
           LIMIT ? OFFSET ?`,
      )
      .all(...params, Math.max(1, input.limit), Math.max(0, input.offset)) as Array<{
      id: string;
      term: string;
      normalized_term: string;
      market_id: string | null;
      snapshot_count: number;
      result_count: number;
      product_count: number;
      latest_observed_at: string | null;
      platforms: string | null;
      best_rank: number | null;
    }>;

    const counted = this.db.$client
      .prepare(`SELECT COUNT(*) AS total FROM keywords k ${where}`)
      .get(...params) as { total: number } | undefined;

    return {
      items: rows.map((row) => ({
        id: row.id,
        term: row.term,
        normalizedTerm: row.normalized_term,
        ...(row.market_id === null ? {} : { marketId: row.market_id }),
        snapshotCount: row.snapshot_count,
        resultCount: row.result_count,
        productCount: row.product_count,
        ...(row.latest_observed_at === null ? {} : { latestObservedAt: row.latest_observed_at }),
        platforms: splitPlatforms(row.platforms),
        ...(row.best_rank === null ? {} : { bestRank: row.best_rank }),
      })),
      total: counted?.total ?? 0,
    };
  }
}

function escapeLike(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_');
}

function splitPlatforms(value: string | null): string[] {
  if (value === null || value.length === 0) {
    return [];
  }
  return [...new Set(value.split(','))].filter((item) => item.length > 0).sort();
}

function toSnapshotRecord(row: SnapshotRow): Omit<KeywordSerpSnapshotRecord, 'results'> {
  return {
    id: row.id,
    keywordId: row.keywordId,
    platformId: row.platformId,
    ...(row.marketId === null ? {} : { marketId: row.marketId }),
    queryText: row.queryText,
    observedAt: row.observedAt,
    ...(row.sourceTaskId === null ? {} : { sourceTaskId: row.sourceTaskId }),
    ...(row.pageIndex === null ? {} : { pageIndex: row.pageIndex }),
    ...(row.evidenceId === null ? {} : { evidenceId: row.evidenceId }),
    createdAt: row.createdAt,
  };
}

function toResultRecord(row: ResultRow): KeywordSerpResultRecord {
  return {
    id: row.id,
    snapshotId: row.snapshotId,
    position: row.position,
    ...(row.page === null ? {} : { page: row.page }),
    resultType: row.resultType as KeywordSerpResultType,
    ...(row.listingId === null ? {} : { listingId: row.listingId }),
    platform: row.platform,
    listingExternalId: row.listingExternalId,
    ...(row.title === null ? {} : { title: row.title }),
    ...(row.url === null ? {} : { url: row.url }),
    ...(row.price === null ? {} : { price: row.price }),
    ...(row.currency === null ? {} : { currency: row.currency }),
    ...(row.rating === null ? {} : { rating: row.rating }),
    ...(row.reviewCount === null ? {} : { reviewCount: row.reviewCount }),
    ...(row.evidenceId === null ? {} : { evidenceId: row.evidenceId }),
  };
}
