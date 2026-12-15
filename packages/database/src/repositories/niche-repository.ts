import { asc, eq } from 'drizzle-orm';

import type { Niche } from '@product-scout/contracts';

import type { DatabaseClient } from '../client.ts';
import { nicheKeywords, niches } from '../schema/index.ts';
import { nicheListings } from '../schema/product.ts';
import { nowIso } from './json.ts';

/** A persisted niche with its linked keyword ids sorted ascending. */
export type NicheRecord = Niche;

/** Input for creating or updating a niche row. */
export interface UpsertNicheInput {
  id: string;
  name: string;
  marketId?: string;
  description?: string;
  createdAt?: string;
}

/**
 * Read and write access to persisted niches.
 *
 * `findById` joins `niche_keywords` so callers get the identity, label and
 * keyword cohort in one lookup; absent optional fields stay omitted. The write
 * methods upsert a niche row and replace its keyword and listing membership so
 * callers can resync a niche without tracking individual links.
 */
export class NicheRepository {
  constructor(private readonly db: DatabaseClient) {}

  findById(id: string): NicheRecord | undefined {
    const row = this.db.select().from(niches).where(eq(niches.id, id)).get();
    if (row === undefined) {
      return undefined;
    }

    const keywordIds = this.db
      .select({ keywordId: nicheKeywords.keywordId })
      .from(nicheKeywords)
      .where(eq(nicheKeywords.nicheId, id))
      .orderBy(asc(nicheKeywords.keywordId))
      .all()
      .map((link) => link.keywordId);

    return {
      id: row.id,
      name: row.name,
      ...(row.marketId === null ? {} : { marketId: row.marketId }),
      ...(row.description === null ? {} : { description: row.description }),
      keywordIds,
      createdAt: row.createdAt,
    };
  }

  /** Creates a niche or updates the mutable identity fields of an existing one. */
  upsert(input: UpsertNicheInput): NicheRecord {
    this.db
      .insert(niches)
      .values({
        id: input.id,
        name: input.name,
        marketId: input.marketId ?? null,
        description: input.description ?? null,
        createdAt: input.createdAt ?? nowIso(),
      })
      .onConflictDoUpdate({
        target: niches.id,
        set: {
          name: input.name,
          marketId: input.marketId ?? null,
          description: input.description ?? null,
        },
      })
      .run();

    const found = this.findById(input.id);
    if (found === undefined) {
      throw new Error(`niche ${input.id} could not be upserted`);
    }
    return found;
  }

  /** Replaces the niche's keyword cohort with the given keyword ids. */
  replaceKeywords(nicheId: string, keywordIds: readonly string[]): void {
    this.db.transaction(() => {
      this.db.delete(nicheKeywords).where(eq(nicheKeywords.nicheId, nicheId)).run();

      const unique = [...new Set(keywordIds.filter((id) => id.trim().length > 0))];
      if (unique.length > 0) {
        this.db
          .insert(nicheKeywords)
          .values(unique.map((keywordId) => ({ nicheId, keywordId, weight: 1 })))
          .run();
      }
    });
  }

  /** Replaces the niche's listing membership with the given listing ids. */
  replaceListings(nicheId: string, listingIds: readonly string[]): void {
    this.db.transaction(() => {
      this.db.delete(nicheListings).where(eq(nicheListings.nicheId, nicheId)).run();

      const unique = [...new Set(listingIds.filter((id) => id.trim().length > 0))];
      if (unique.length > 0) {
        this.db
          .insert(nicheListings)
          .values(unique.map((listingId) => ({ nicheId, listingId, createdAt: nowIso() })))
          .run();
      }
    });
  }

  /** All niches ordered by createdAt/id ascending, with keyword ids joined via findById. */
  list(): NicheRecord[] {
    const rows = this.db.select().from(niches).orderBy(asc(niches.createdAt), asc(niches.id)).all();
    return rows
      .map((row) => this.findById(row.id))
      .filter((record): record is NicheRecord => record !== undefined);
  }

  /** Listing ids linked to the niche, sorted ascending. */
  listListings(nicheId: string): string[] {
    return this.db
      .select({ listingId: nicheListings.listingId })
      .from(nicheListings)
      .where(eq(nicheListings.nicheId, nicheId))
      .orderBy(asc(nicheListings.listingId))
      .all()
      .map((row) => row.listingId);
  }
}
