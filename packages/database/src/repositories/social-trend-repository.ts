import { and, asc, desc, eq, type SQL } from 'drizzle-orm';

import type {
  SocialPlatform,
  SocialTrendGranularity,
  SocialTrendKind,
} from '@product-scout/contracts';

import type { DatabaseClient } from '../client.ts';
import { socialTrendPoints } from '../schema/index.ts';
import { nowIso } from './json.ts';

/** Trend points may be platform-specific or a cross-platform aggregate ('*'). */
export type SocialTrendPlatform = SocialPlatform | '*';

export interface UpsertSocialTrendPointInput {
  id: string;
  platform: SocialTrendPlatform;
  provider: string;
  term: string;
  termKind: SocialTrendKind;
  region?: string | undefined;
  granularity?: SocialTrendGranularity | undefined;
  observedAt: string;
  rank?: number | undefined;
  value?: number | undefined;
  changePct?: number | undefined;
  sourceRunId?: string | undefined;
  evidenceId?: string | undefined;
  createdAt?: string | undefined;
}

export interface ListSocialTrendPointsInput {
  platform?: SocialTrendPlatform | undefined;
  provider?: string | undefined;
  term?: string | undefined;
  termKind?: SocialTrendKind | undefined;
  region?: string | undefined;
  granularity?: SocialTrendGranularity | undefined;
  limit?: number | undefined;
}

export interface SocialTrendPointRecord {
  id: string;
  platform: SocialTrendPlatform;
  provider: string;
  term: string;
  termKind: SocialTrendKind;
  region: string;
  granularity: SocialTrendGranularity;
  observedAt: string;
  rank?: number | undefined;
  value?: number | undefined;
  changePct?: number | undefined;
  sourceRunId?: string | undefined;
  evidenceId?: string | undefined;
  createdAt: string;
}

type SocialTrendPointRow = typeof socialTrendPoints.$inferSelect;

/**
 * Idempotent persistence for platform trend points.
 *
 * The identity is `(platform, provider, term, termKind, region, granularity,
 * observedAt)`; re-importing the same point keeps the stored row and returns it
 * so callers can still report what the database holds.
 */
export class SocialTrendRepository {
  constructor(private readonly db: DatabaseClient) {}

  upsertPoints(inputs: UpsertSocialTrendPointInput[]): SocialTrendPointRecord[] {
    if (inputs.length === 0) {
      return [];
    }

    return this.db.transaction((tx) =>
      inputs.map((input) => {
        const values = toValues(input);
        const inserted = tx
          .insert(socialTrendPoints)
          .values(values)
          .onConflictDoNothing({
            target: [
              socialTrendPoints.platform,
              socialTrendPoints.provider,
              socialTrendPoints.term,
              socialTrendPoints.termKind,
              socialTrendPoints.region,
              socialTrendPoints.granularity,
              socialTrendPoints.observedAt,
            ],
          })
          .returning()
          .get();

        if (inserted !== undefined) {
          return toRecord(inserted);
        }

        const existing = tx
          .select()
          .from(socialTrendPoints)
          .where(
            and(
              eq(socialTrendPoints.platform, values.platform),
              eq(socialTrendPoints.provider, values.provider),
              eq(socialTrendPoints.term, values.term),
              eq(socialTrendPoints.termKind, values.termKind),
              eq(socialTrendPoints.region, values.region),
              eq(socialTrendPoints.granularity, values.granularity),
              eq(socialTrendPoints.observedAt, values.observedAt),
            ),
          )
          .get();

        if (existing === undefined) {
          throw new Error(`social trend point ${input.id} was not persisted`);
        }
        return toRecord(existing);
      }),
    );
  }

  /**
   * Reads one trend point by its stored id. A retry after a lost acknowledgement
   * can use this to avoid re-inserting evidence that already exists.
   */
  findById(id: string): SocialTrendPointRecord | undefined {
    const row = this.db.select().from(socialTrendPoints).where(eq(socialTrendPoints.id, id)).get();
    return row ? toRecord(row) : undefined;
  }

  /** Trend points newest observed first, then platform, provider, term, id. */
  listLatest(query: ListSocialTrendPointsInput = {}): SocialTrendPointRecord[] {
    const conditions: SQL[] = [];
    if (query.platform !== undefined) {
      conditions.push(eq(socialTrendPoints.platform, query.platform));
    }
    if (query.provider !== undefined) {
      conditions.push(eq(socialTrendPoints.provider, query.provider));
    }
    if (query.term !== undefined) {
      conditions.push(eq(socialTrendPoints.term, query.term));
    }
    if (query.termKind !== undefined) {
      conditions.push(eq(socialTrendPoints.termKind, query.termKind));
    }
    if (query.region !== undefined) {
      conditions.push(eq(socialTrendPoints.region, query.region));
    }
    if (query.granularity !== undefined) {
      conditions.push(eq(socialTrendPoints.granularity, query.granularity));
    }

    let statement = this.db.select().from(socialTrendPoints).$dynamic();
    if (conditions.length > 0) {
      statement = statement.where(and(...conditions));
    }
    statement = statement.orderBy(
      desc(socialTrendPoints.observedAt),
      asc(socialTrendPoints.platform),
      asc(socialTrendPoints.provider),
      asc(socialTrendPoints.term),
      asc(socialTrendPoints.id),
    );
    if (query.limit !== undefined) {
      statement = statement.limit(query.limit);
    }
    return statement.all().map(toRecord);
  }
}

function toValues(input: UpsertSocialTrendPointInput) {
  return {
    id: input.id,
    platform: input.platform,
    provider: input.provider,
    term: input.term,
    termKind: input.termKind,
    region: input.region ?? '*',
    granularity: input.granularity ?? 'day',
    observedAt: input.observedAt,
    rank: input.rank ?? null,
    value: input.value ?? null,
    changePct: input.changePct ?? null,
    sourceRunId: input.sourceRunId ?? null,
    evidenceId: input.evidenceId ?? null,
    createdAt: input.createdAt ?? nowIso(),
  };
}

function toRecord(row: SocialTrendPointRow): SocialTrendPointRecord {
  return {
    id: row.id,
    platform: row.platform as SocialTrendPlatform,
    provider: row.provider,
    term: row.term,
    termKind: row.termKind as SocialTrendKind,
    region: row.region,
    granularity: row.granularity as SocialTrendGranularity,
    observedAt: row.observedAt,
    ...(row.rank === null ? {} : { rank: row.rank }),
    ...(row.value === null ? {} : { value: row.value }),
    ...(row.changePct === null ? {} : { changePct: row.changePct }),
    ...(row.sourceRunId === null ? {} : { sourceRunId: row.sourceRunId }),
    ...(row.evidenceId === null ? {} : { evidenceId: row.evidenceId }),
    createdAt: row.createdAt,
  };
}
