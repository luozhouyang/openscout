import { asc, eq } from 'drizzle-orm';

import type { Niche } from '@product-scout/contracts';

import type { DatabaseClient } from '../client.ts';
import { nicheKeywords, niches } from '../schema/index.ts';

/** A persisted niche with its linked keyword ids sorted ascending. */
export type NicheRecord = Niche;

/**
 * Read access to persisted niches.
 *
 * `findById` joins `niche_keywords` so callers get the identity, label and
 * keyword cohort in one lookup; absent optional fields stay omitted.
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
}
