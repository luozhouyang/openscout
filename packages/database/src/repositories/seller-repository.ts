import { and, asc, eq } from 'drizzle-orm';

import type { JsonObject, SellerObservation } from '@product-scout/contracts';
import { newId } from '@product-scout/shared';

import type { DatabaseClient } from '../client.ts';
import { sellers, sellerObservations } from '../schema/index.ts';
import { nowIso, parseJson, stringifyJson } from './json.ts';

export interface UpsertSellerInput {
  id?: string | undefined;
  platform: string;
  externalId: string;
  name?: string | undefined;
  country?: string | undefined;
  shopUrl?: string | undefined;
  metadata?: JsonObject | undefined;
  createdAt?: string | undefined;
  updatedAt?: string | undefined;
}

export interface SellerRecord {
  id: string;
  platform: string;
  externalId: string;
  name?: string | undefined;
  country?: string | undefined;
  shopUrl?: string | undefined;
  metadata: JsonObject;
  createdAt: string;
  updatedAt: string;
}

export interface AppendSellerObservationInput {
  /** Identity is owned by the observation builder, not the repository. */
  id: string;
  sellerId: string;
  observedAt: string;
  listingCount: number;
  totalReviewCount: number;
  averageRating: number;
  sourceId: string;
  evidenceId?: string | undefined;
  createdAt?: string | undefined;
}

export interface SellerStats {
  listingCount: number;
  totalReviewCount: number;
  averageRating?: number | undefined;
}

type SellerRow = typeof sellers.$inferSelect;
type SellerObservationRow = typeof sellerObservations.$inferSelect;

/**
 * Sellers are deduplicated by `(platform, external_id)`: the surrogate id is
 * stable for the lifetime of the seller even when its display name changes.
 * `seller_observations` is append-only history keyed by second.
 */
export class SellerRepository {
  constructor(private readonly db: DatabaseClient) {}

  upsert(input: UpsertSellerInput): SellerRecord {
    const platform = input.platform.trim().toLowerCase();
    const externalId = input.externalId.trim();

    if (platform.length === 0) {
      throw new Error('seller platform is required');
    }
    if (externalId.length === 0) {
      throw new Error('seller externalId is required');
    }

    const existing = this.findByPlatformExternalId(platform, externalId);
    const timestamp = input.updatedAt ?? nowIso();
    const values = {
      id: existing?.id ?? input.id ?? newId(),
      platform,
      externalId,
      name: nonBlank(input.name) ?? existing?.name ?? null,
      country: nonBlank(input.country) ?? existing?.country ?? null,
      shopUrl: nonBlank(input.shopUrl) ?? existing?.shopUrl ?? null,
      metadataJson: stringifyJson(mergeMetadata(existing?.metadata, input.metadata)),
      createdAt: existing?.createdAt ?? input.createdAt ?? timestamp,
      updatedAt: timestamp,
    };

    const row = this.db
      .insert(sellers)
      .values(values)
      .onConflictDoUpdate({
        target: [sellers.platform, sellers.externalId],
        set: {
          name: values.name,
          country: values.country,
          shopUrl: values.shopUrl,
          metadataJson: values.metadataJson,
          updatedAt: values.updatedAt,
        },
      })
      .returning()
      .get();

    return toSeller(row);
  }

  findById(id: string): SellerRecord | undefined {
    const row = this.db.select().from(sellers).where(eq(sellers.id, id)).get();
    return row ? toSeller(row) : undefined;
  }

  findByPlatformExternalId(platform: string, externalId: string): SellerRecord | undefined {
    const row = this.db
      .select()
      .from(sellers)
      .where(and(eq(sellers.platform, platform), eq(sellers.externalId, externalId)))
      .get();
    return row ? toSeller(row) : undefined;
  }

  findByName(name: string): SellerRecord[] {
    return this.db
      .select()
      .from(sellers)
      .where(eq(sellers.name, name))
      .orderBy(asc(sellers.id))
      .all()
      .map(toSeller);
  }

  list(): SellerRecord[] {
    return this.db
      .select()
      .from(sellers)
      .orderBy(asc(sellers.platform), asc(sellers.id))
      .all()
      .map(toSeller);
  }

  /**
   * Repository-wide seller aggregates from persisted listings and reviews.
   * `averageRating` is omitted when the seller has no rated reviews, so callers
   * can skip the observation instead of recording a fabricated 0.
   */
  statsForSeller(sellerId: string): SellerStats {
    const listingRow = this.db.$client
      .prepare('SELECT COUNT(*) AS count FROM platform_listings WHERE seller_id = ?')
      .get(sellerId) as { count: number } | undefined;
    const reviewRow = this.db.$client
      .prepare(
        `SELECT COUNT(*) AS count, AVG(r.rating) AS average
           FROM reviews AS r
           JOIN platform_listings AS l ON l.id = r.listing_id
          WHERE l.seller_id = ?`,
      )
      .get(sellerId) as { count: number; average: number | null } | undefined;

    return {
      listingCount: Number(listingRow?.count ?? 0),
      totalReviewCount: Number(reviewRow?.count ?? 0),
      ...(reviewRow?.average === null || reviewRow?.average === undefined
        ? {}
        : { averageRating: reviewRow.average }),
    };
  }

  /** Appends one seller observation; the same seller and second is a no-op. */
  observe(input: AppendSellerObservationInput): SellerObservation {
    assertSellerObservation(input);

    const sellerId = input.sellerId.trim();
    const observedAt = truncateToSecond(input.observedAt);
    const existing = this.db
      .select()
      .from(sellerObservations)
      .where(
        and(
          eq(sellerObservations.sellerId, sellerId),
          eq(sellerObservations.observedAt, observedAt),
        ),
      )
      .get();

    if (existing !== undefined) {
      return toSellerObservation(existing);
    }

    const row = this.db
      .insert(sellerObservations)
      .values({
        id: input.id.trim(),
        sellerId,
        observedAt,
        listingCount: input.listingCount,
        totalReviewCount: input.totalReviewCount,
        averageRating: input.averageRating,
        sourceId: input.sourceId.trim(),
        evidenceId: input.evidenceId ?? null,
        createdAt: input.createdAt ?? nowIso(),
      })
      .returning()
      .get();

    return toSellerObservation(row);
  }

  listObservations(sellerId: string): SellerObservation[] {
    return this.db
      .select()
      .from(sellerObservations)
      .where(eq(sellerObservations.sellerId, sellerId))
      .orderBy(asc(sellerObservations.observedAt), asc(sellerObservations.id))
      .all()
      .map(toSellerObservation);
  }
}

function nonBlank(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function nonEmptyObject(value: JsonObject | undefined): JsonObject | undefined {
  return value === undefined || Object.keys(value).length === 0 ? undefined : value;
}

/**
 * Shallow-merges one seller observation's metadata into the stored snapshot.
 *
 * A seller-detail chunk carries only the counters it observed (for example
 * listingCount/rating), while an earlier listing chunk may have contributed
 * other keys. Replacing the whole object would erase those keys, so the new
 * non-empty entries win and everything else is kept.
 */
function mergeMetadata(
  existing: JsonObject | undefined,
  incoming: JsonObject | undefined,
): JsonObject {
  const added = nonEmptyObject(incoming);
  if (added === undefined) {
    return existing ?? {};
  }
  return { ...existing, ...added };
}

function assertSellerObservation(input: AppendSellerObservationInput): void {
  const field = (name: string): Error => new Error(`seller observation ${name} is invalid`);

  if (input.id.trim().length === 0) {
    throw field('id');
  }
  if (input.sellerId.trim().length === 0) {
    throw field('sellerId');
  }
  if (input.sourceId.trim().length === 0) {
    throw field('sourceId');
  }
  if (truncateToSecond(input.observedAt).length === 0) {
    throw field('observedAt');
  }
  if (!Number.isInteger(input.listingCount) || input.listingCount < 0) {
    throw field('listingCount');
  }
  if (!Number.isInteger(input.totalReviewCount) || input.totalReviewCount < 0) {
    throw field('totalReviewCount');
  }
  if (!Number.isFinite(input.averageRating) || input.averageRating < 0 || input.averageRating > 5) {
    throw field('averageRating');
  }
}

function truncateToSecond(value: string): string {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) {
    return '';
  }
  return new Date(Math.floor(timestamp / 1000) * 1000).toISOString();
}

function toSeller(row: SellerRow): SellerRecord {
  return {
    id: row.id,
    platform: row.platform,
    externalId: row.externalId,
    name: row.name ?? undefined,
    country: row.country ?? undefined,
    shopUrl: row.shopUrl ?? undefined,
    metadata: parseJson<JsonObject>(row.metadataJson, {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toSellerObservation(row: SellerObservationRow): SellerObservation {
  return {
    id: row.id,
    sellerId: row.sellerId,
    observedAt: row.observedAt,
    listingCount: row.listingCount,
    totalReviewCount: row.totalReviewCount,
    averageRating: row.averageRating,
    sourceId: row.sourceId,
    evidenceId: row.evidenceId ?? undefined,
  };
}
