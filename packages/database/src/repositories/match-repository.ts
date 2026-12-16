import { createHash } from 'node:crypto';

import { and, asc, eq, isNull, or, sql } from 'drizzle-orm';

import type { ProductMatch } from '@openscout/contracts';

import type { DatabaseClient } from '../client.ts';
import { productMatches } from '../schema/index.ts';
import { nowIso } from './json.ts';

export interface ProductMatchInput {
  id?: string | undefined;
  sourceListingId: string;
  targetListingId: string;
  matchType: ProductMatch['matchType'];
  confidence: number;
  matchingMethod: ProductMatch['matchingMethod'];
  reviewedAt?: string | undefined;
  createdAt?: string | undefined;
}

export interface ListMatchesOptions {
  pendingOnly?: boolean | undefined;
  limit?: number | undefined;
}

type ProductMatchRow = typeof productMatches.$inferSelect;

/**
 * Product matches are proposals for human confirmation (Spec §10).
 *
 * Writing a match never sets `platform_listings.product_id`; merging is a
 * separate, reviewed action. A pair is unique per `(source, target, type)`, so
 * replaying the matcher updates the score instead of duplicating proposals.
 */
export class MatchRepository {
  constructor(private readonly db: DatabaseClient) {}

  upsert(input: ProductMatchInput): ProductMatch {
    assertMatch(input);

    const [sourceListingId, targetListingId] = canonicalPair(
      input.sourceListingId,
      input.targetListingId,
    );
    const existing = this.findByPair(sourceListingId, targetListingId, input.matchType);

    if (existing !== undefined) {
      const row = this.db
        .update(productMatches)
        .set({
          confidence: input.confidence,
          matchingMethod: input.matchingMethod,
          ...(input.reviewedAt === undefined ? {} : { reviewedAt: input.reviewedAt }),
        })
        .where(eq(productMatches.id, existing.id))
        .returning()
        .get();

      return toMatch(row);
    }

    const row = this.db
      .insert(productMatches)
      .values({
        id: input.id ?? derivedMatchId(sourceListingId, targetListingId, input.matchType),
        sourceListingId,
        targetListingId,
        matchType: input.matchType,
        confidence: input.confidence,
        matchingMethod: input.matchingMethod,
        reviewedAt: input.reviewedAt ?? null,
        createdAt: input.createdAt ?? nowIso(),
      })
      .returning()
      .get();

    return toMatch(row);
  }

  /** Canonicalizes pairs and writes the batch in one transaction. */
  insertMany(inputs: ProductMatchInput[]): ProductMatch[] {
    if (inputs.length === 0) {
      return [];
    }

    const unique = new Map<string, ProductMatchInput>();
    for (const input of inputs) {
      assertMatch(input);
      const [sourceListingId, targetListingId] = canonicalPair(
        input.sourceListingId,
        input.targetListingId,
      );
      unique.set(`${sourceListingId}\u0000${targetListingId}\u0000${input.matchType}`, {
        ...input,
        sourceListingId,
        targetListingId,
        id: input.id ?? derivedMatchId(sourceListingId, targetListingId, input.matchType),
      });
    }

    const values = [...unique.values()].map((input) => ({
      id: input.id as string,
      sourceListingId: input.sourceListingId,
      targetListingId: input.targetListingId,
      matchType: input.matchType,
      confidence: input.confidence,
      matchingMethod: input.matchingMethod,
      reviewedAt: input.reviewedAt ?? null,
      createdAt: input.createdAt ?? nowIso(),
    }));

    return this.db.transaction((tx) =>
      tx
        .insert(productMatches)
        .values(values)
        .onConflictDoUpdate({
          target: [
            productMatches.sourceListingId,
            productMatches.targetListingId,
            productMatches.matchType,
          ],
          set: {
            confidence: sql`excluded.confidence`,
            matchingMethod: sql`excluded.matching_method`,
            reviewedAt: sql`coalesce(${productMatches.reviewedAt}, excluded.reviewed_at)`,
          },
        })
        .returning()
        .all()
        .map(toMatch),
    );
  }

  findById(id: string): ProductMatch | undefined {
    const row = this.db.select().from(productMatches).where(eq(productMatches.id, id)).get();
    return row ? toMatch(row) : undefined;
  }

  findByPair(
    sourceListingId: string,
    targetListingId: string,
    matchType: ProductMatch['matchType'],
  ): ProductMatch | undefined {
    const [canonicalSource, canonicalTarget] = canonicalPair(sourceListingId, targetListingId);
    const row = this.db
      .select()
      .from(productMatches)
      .where(
        and(
          eq(productMatches.sourceListingId, canonicalSource),
          eq(productMatches.targetListingId, canonicalTarget),
          eq(productMatches.matchType, matchType),
        ),
      )
      .get();
    return row ? toMatch(row) : undefined;
  }

  listPending(limit = 100): ProductMatch[] {
    return this.db
      .select()
      .from(productMatches)
      .where(isNull(productMatches.reviewedAt))
      .orderBy(asc(productMatches.createdAt), asc(productMatches.id))
      .limit(limit)
      .all()
      .map(toMatch);
  }

  listForListing(listingId: string, options: ListMatchesOptions = {}): ProductMatch[] {
    const side = or(
      eq(productMatches.sourceListingId, listingId),
      eq(productMatches.targetListingId, listingId),
    );
    const where =
      options.pendingOnly === true ? and(side, isNull(productMatches.reviewedAt)) : side;

    return this.db
      .select()
      .from(productMatches)
      .where(where)
      .orderBy(asc(productMatches.createdAt), asc(productMatches.id))
      .limit(options.limit ?? 100)
      .all()
      .map(toMatch);
  }

  markReviewed(id: string, reviewedAt = nowIso()): ProductMatch | undefined {
    const row = this.db
      .update(productMatches)
      .set({ reviewedAt })
      .where(eq(productMatches.id, id))
      .returning()
      .get();
    return row === undefined ? undefined : toMatch(row);
  }
}

function canonicalPair(first: string, second: string): [string, string] {
  return first <= second ? [first, second] : [second, first];
}

/** Stable id for the canonical (unordered) listing pair and match type. */
export function derivedMatchId(
  sourceListingId: string,
  targetListingId: string,
  matchType: ProductMatch['matchType'],
): string {
  const [first, second] = canonicalPair(sourceListingId, targetListingId);
  const hash = createHash('sha256')
    .update(`${first}\u0000${second}\u0000${matchType}`)
    .digest('hex');
  return `match-${hash.slice(0, 32)}`;
}

function assertMatch(input: ProductMatchInput): void {
  if (input.sourceListingId.trim().length === 0 || input.targetListingId.trim().length === 0) {
    throw new Error('product match requires both listing ids');
  }
  if (input.sourceListingId === input.targetListingId) {
    throw new Error('product match cannot reference the same listing twice');
  }
  if (!Number.isFinite(input.confidence) || input.confidence < 0 || input.confidence > 1) {
    throw new Error('product match confidence must be between 0 and 1');
  }
}

function toMatch(row: ProductMatchRow): ProductMatch {
  return {
    id: row.id,
    sourceListingId: row.sourceListingId,
    targetListingId: row.targetListingId,
    matchType: row.matchType as ProductMatch['matchType'],
    confidence: row.confidence,
    matchingMethod: row.matchingMethod as ProductMatch['matchingMethod'],
    reviewedAt: row.reviewedAt ?? undefined,
  };
}
