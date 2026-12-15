import { and, asc, eq, sql } from 'drizzle-orm';

import type { KeywordSourceKind } from '@product-scout/contracts';

import type { DatabaseClient } from '../client.ts';
import { productCompetitors, productKeywords, productOpportunities } from '../schema/index.ts';
import { nowIso } from './json.ts';

export type ProductLinkOrigin = 'inherited' | 'derived' | 'manual' | 'promoted';
export type ProductLinkStatus = 'proposed' | 'confirmed' | 'ignored';

export interface ProductKeywordLinkRecord {
  productId: string;
  keywordId: string;
  origin: ProductLinkOrigin;
  status: ProductLinkStatus;
  sourceKind: KeywordSourceKind;
  confidence?: number | undefined;
  createdAt: string;
  confirmedAt?: string | undefined;
}

export interface ProductCompetitorLinkRecord {
  productId: string;
  listingId: string;
  origin: ProductLinkOrigin;
  status: ProductLinkStatus;
  confidence?: number | undefined;
  createdAt: string;
  confirmedAt?: string | undefined;
}

export interface ProductOpportunityLinkRecord {
  productId: string;
  opportunityId: string;
  origin: ProductLinkOrigin;
  createdAt: string;
}

export interface UpsertKeywordLinkInput {
  productId: string;
  keywordId: string;
  origin: ProductLinkOrigin;
  status?: ProductLinkStatus | undefined;
  sourceKind?: KeywordSourceKind | undefined;
  confidence?: number | undefined;
  createdAt?: string | undefined;
  confirmedAt?: string | undefined;
}

export interface UpsertCompetitorLinkInput {
  productId: string;
  listingId: string;
  origin: ProductLinkOrigin;
  status?: ProductLinkStatus | undefined;
  confidence?: number | undefined;
  createdAt?: string | undefined;
  confirmedAt?: string | undefined;
}

export interface LinkOpportunityInput {
  productId: string;
  opportunityId: string;
  origin: ProductLinkOrigin;
  createdAt?: string | undefined;
}

type KeywordRow = typeof productKeywords.$inferSelect;
type CompetitorRow = typeof productCompetitors.$inferSelect;
type OpportunityRow = typeof productOpportunities.$inferSelect;

/**
 * Product to keyword, competitor and opportunity link maintenance.
 *
 * Links carry a review status: derived links start proposed and only become
 * confirmed through an explicit confirmation. Ownership checks (for example a
 * competitor must not belong to the product) live in the service layer; this
 * repository persists what it is given. Merging two products moves the source
 * links in one transaction, keeping the strongest status and the most
 * authoritative origin when both sides already link the same target.
 */
export class ProductLinkRepository {
  constructor(private readonly db: DatabaseClient) {}

  listKeywords(productId: string): ProductKeywordLinkRecord[] {
    return this.db
      .select()
      .from(productKeywords)
      .where(eq(productKeywords.productId, productId))
      .orderBy(asc(productKeywords.createdAt), asc(productKeywords.keywordId))
      .all()
      .map(toKeywordRecord);
  }

  upsertKeyword(input: UpsertKeywordLinkInput): ProductKeywordLinkRecord {
    const status = input.status ?? 'proposed';
    const confirmedAt = input.confirmedAt ?? (status === 'confirmed' ? nowIso() : null);
    const row = this.db
      .insert(productKeywords)
      .values({
        productId: input.productId,
        keywordId: input.keywordId,
        origin: input.origin,
        status,
        sourceKind: input.sourceKind ?? 'search_query',
        confidence: input.confidence ?? null,
        createdAt: input.createdAt ?? nowIso(),
        confirmedAt,
      })
      .onConflictDoUpdate({
        target: [productKeywords.productId, productKeywords.keywordId],
        set: {
          // A confirmed link stays confirmed. An ignored link stays ignored
          // through a derived re-upsert, while an explicit manual/promoted or
          // confirmed write may revive it.
          status: sql`CASE
            WHEN ${productKeywords.status} = 'confirmed' THEN 'confirmed'
            WHEN ${productKeywords.status} = 'ignored'
              AND excluded.status NOT IN ('confirmed', 'ignored')
              AND excluded.origin NOT IN ('manual', 'promoted') THEN 'ignored'
            WHEN excluded.status = 'ignored' THEN 'ignored'
            WHEN excluded.status = 'confirmed' THEN 'confirmed'
            ELSE 'proposed'
          END`,
          origin: sql`CASE
            WHEN ${productKeywords.origin} IN ('inherited', 'manual') THEN ${productKeywords.origin}
            WHEN excluded.origin IN ('inherited', 'manual') THEN excluded.origin
            ELSE ${productKeywords.origin}
          END`,
          sourceKind: sql`excluded.source_kind`,
          confidence: sql`COALESCE(excluded.confidence, ${productKeywords.confidence})`,
          confirmedAt: sql`COALESCE(excluded.confirmed_at, ${productKeywords.confirmedAt})`,
        },
      })
      .returning()
      .get();

    return toKeywordRecord(row);
  }

  confirmKeyword(productId: string, keywordId: string): ProductKeywordLinkRecord | undefined {
    const row = this.db
      .update(productKeywords)
      .set({ status: 'confirmed', confirmedAt: nowIso() })
      .where(
        and(eq(productKeywords.productId, productId), eq(productKeywords.keywordId, keywordId)),
      )
      .returning()
      .get();

    return row ? toKeywordRecord(row) : undefined;
  }

  /** Hide a keyword link without deleting the shared keyword or its evidence. */
  ignoreKeyword(productId: string, keywordId: string): ProductKeywordLinkRecord | undefined {
    const row = this.db
      .update(productKeywords)
      .set({ status: 'ignored', confirmedAt: null })
      .where(
        and(eq(productKeywords.productId, productId), eq(productKeywords.keywordId, keywordId)),
      )
      .returning()
      .get();

    return row ? toKeywordRecord(row) : undefined;
  }

  removeKeyword(productId: string, keywordId: string): boolean {
    return (
      this.db
        .delete(productKeywords)
        .where(
          and(eq(productKeywords.productId, productId), eq(productKeywords.keywordId, keywordId)),
        )
        .run().changes > 0
    );
  }

  listCompetitors(productId: string): ProductCompetitorLinkRecord[] {
    return this.db
      .select()
      .from(productCompetitors)
      .where(eq(productCompetitors.productId, productId))
      .orderBy(asc(productCompetitors.createdAt), asc(productCompetitors.listingId))
      .all()
      .map(toCompetitorRecord);
  }

  upsertCompetitor(input: UpsertCompetitorLinkInput): ProductCompetitorLinkRecord {
    const status = input.status ?? 'proposed';
    const confirmedAt = input.confirmedAt ?? (status === 'confirmed' ? nowIso() : null);
    const row = this.db
      .insert(productCompetitors)
      .values({
        productId: input.productId,
        listingId: input.listingId,
        origin: input.origin,
        status,
        confidence: input.confidence ?? null,
        createdAt: input.createdAt ?? nowIso(),
        confirmedAt,
      })
      .onConflictDoUpdate({
        target: [productCompetitors.productId, productCompetitors.listingId],
        set: {
          status: sql`CASE
            WHEN ${productCompetitors.status} = 'confirmed' OR excluded.status = 'confirmed' THEN 'confirmed'
            ELSE 'proposed'
          END`,
          origin: sql`CASE
            WHEN ${productCompetitors.origin} IN ('inherited', 'manual') THEN ${productCompetitors.origin}
            WHEN excluded.origin IN ('inherited', 'manual') THEN excluded.origin
            ELSE ${productCompetitors.origin}
          END`,
          confidence: sql`COALESCE(excluded.confidence, ${productCompetitors.confidence})`,
          confirmedAt: sql`COALESCE(excluded.confirmed_at, ${productCompetitors.confirmedAt})`,
        },
      })
      .returning()
      .get();

    return toCompetitorRecord(row);
  }

  confirmCompetitor(productId: string, listingId: string): ProductCompetitorLinkRecord | undefined {
    const row = this.db
      .update(productCompetitors)
      .set({ status: 'confirmed', confirmedAt: nowIso() })
      .where(
        and(
          eq(productCompetitors.productId, productId),
          eq(productCompetitors.listingId, listingId),
        ),
      )
      .returning()
      .get();

    return row ? toCompetitorRecord(row) : undefined;
  }

  removeCompetitor(productId: string, listingId: string): boolean {
    return (
      this.db
        .delete(productCompetitors)
        .where(
          and(
            eq(productCompetitors.productId, productId),
            eq(productCompetitors.listingId, listingId),
          ),
        )
        .run().changes > 0
    );
  }

  /**
   * Product ids linked to an opportunity, ordered by product id so callers get
   * a deterministic list regardless of insertion order.
   */
  listProductIdsByOpportunity(opportunityId: string): string[] {
    return this.db
      .select({ productId: productOpportunities.productId })
      .from(productOpportunities)
      .where(eq(productOpportunities.opportunityId, opportunityId))
      .orderBy(asc(productOpportunities.productId))
      .all()
      .map((row) => row.productId);
  }

  listOpportunities(productId: string): ProductOpportunityLinkRecord[] {
    return this.db
      .select()
      .from(productOpportunities)
      .where(eq(productOpportunities.productId, productId))
      .orderBy(asc(productOpportunities.createdAt), asc(productOpportunities.opportunityId))
      .all()
      .map(toOpportunityRecord);
  }

  /** Linking is idempotent: an existing link keeps its original row. Returns whether a row was added. */
  linkOpportunity(input: LinkOpportunityInput): boolean {
    return (
      this.db
        .insert(productOpportunities)
        .values({
          productId: input.productId,
          opportunityId: input.opportunityId,
          origin: input.origin,
          createdAt: input.createdAt ?? nowIso(),
        })
        .onConflictDoNothing()
        .run().changes > 0
    );
  }

  unlinkOpportunity(productId: string, opportunityId: string): boolean {
    return (
      this.db
        .delete(productOpportunities)
        .where(
          and(
            eq(productOpportunities.productId, productId),
            eq(productOpportunities.opportunityId, opportunityId),
          ),
        )
        .run().changes > 0
    );
  }

  /**
   * Moves every keyword, competitor and opportunity link from `sourceIds` to
   * `targetId` in one transaction, then deletes the source rows.
   *
   * On a collision the target row keeps a confirmed status, an
   * inherited/manual origin and the earliest non-null confidence and
   * confirmation values, so replaying a merge never loses review state.
   */
  moveLinks(targetId: string, sourceIds: readonly string[]): void {
    const sources = sourceIds.filter((sourceId) => sourceId !== targetId);

    this.db.transaction((tx) => {
      for (const sourceId of sources) {
        tx.run(sql`
          INSERT INTO product_keywords (product_id, keyword_id, origin, status, source_kind, confidence, created_at, confirmed_at)
          SELECT ${targetId}, keyword_id, origin, status, source_kind, confidence, created_at, confirmed_at
          FROM product_keywords WHERE product_id = ${sourceId}
          ON CONFLICT(product_id, keyword_id) DO UPDATE SET
            status = CASE
              WHEN product_keywords.status = 'confirmed' OR excluded.status = 'confirmed' THEN 'confirmed'
              ELSE 'proposed'
            END,
            origin = CASE
              WHEN product_keywords.origin IN ('inherited', 'manual') THEN product_keywords.origin
              WHEN excluded.origin IN ('inherited', 'manual') THEN excluded.origin
              ELSE product_keywords.origin
            END,
            source_kind = excluded.source_kind,
            confidence = COALESCE(product_keywords.confidence, excluded.confidence),
            confirmed_at = COALESCE(product_keywords.confirmed_at, excluded.confirmed_at)
        `);
        tx.run(sql`DELETE FROM product_keywords WHERE product_id = ${sourceId}`);

        tx.run(sql`
          INSERT INTO product_competitors (product_id, listing_id, origin, status, confidence, created_at, confirmed_at)
          SELECT ${targetId}, listing_id, origin, status, confidence, created_at, confirmed_at
          FROM product_competitors WHERE product_id = ${sourceId}
          ON CONFLICT(product_id, listing_id) DO UPDATE SET
            status = CASE
              WHEN product_competitors.status = 'confirmed' OR excluded.status = 'confirmed' THEN 'confirmed'
              ELSE 'proposed'
            END,
            origin = CASE
              WHEN product_competitors.origin IN ('inherited', 'manual') THEN product_competitors.origin
              WHEN excluded.origin IN ('inherited', 'manual') THEN excluded.origin
              ELSE product_competitors.origin
            END,
            confidence = COALESCE(product_competitors.confidence, excluded.confidence),
            confirmed_at = COALESCE(product_competitors.confirmed_at, excluded.confirmed_at)
        `);
        tx.run(sql`DELETE FROM product_competitors WHERE product_id = ${sourceId}`);

        tx.run(sql`
          INSERT INTO product_opportunities (product_id, opportunity_id, origin, created_at)
          SELECT ${targetId}, opportunity_id, origin, created_at
          FROM product_opportunities WHERE product_id = ${sourceId}
          ON CONFLICT(product_id, opportunity_id) DO NOTHING
        `);
        tx.run(sql`DELETE FROM product_opportunities WHERE product_id = ${sourceId}`);
      }
    });
  }
}

function toKeywordRecord(row: KeywordRow): ProductKeywordLinkRecord {
  return {
    productId: row.productId,
    keywordId: row.keywordId,
    origin: row.origin as ProductLinkOrigin,
    status: row.status as ProductLinkStatus,
    sourceKind: row.sourceKind as KeywordSourceKind,
    ...(row.confidence === null ? {} : { confidence: row.confidence }),
    createdAt: row.createdAt,
    ...(row.confirmedAt === null ? {} : { confirmedAt: row.confirmedAt }),
  };
}

function toCompetitorRecord(row: CompetitorRow): ProductCompetitorLinkRecord {
  return {
    productId: row.productId,
    listingId: row.listingId,
    origin: row.origin as ProductLinkOrigin,
    status: row.status as ProductLinkStatus,
    ...(row.confidence === null ? {} : { confidence: row.confidence }),
    createdAt: row.createdAt,
    ...(row.confirmedAt === null ? {} : { confirmedAt: row.confirmedAt }),
  };
}

function toOpportunityRecord(row: OpportunityRow): ProductOpportunityLinkRecord {
  return {
    productId: row.productId,
    opportunityId: row.opportunityId,
    origin: row.origin as ProductLinkOrigin,
    createdAt: row.createdAt,
  };
}
