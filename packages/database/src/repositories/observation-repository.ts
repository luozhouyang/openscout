import { and, asc, desc, eq, gte, lte } from 'drizzle-orm';

import type { ListingObservation, SellerObservation } from '@openscout/contracts';

import type { DatabaseClient } from '../client.ts';
import { listingObservations, sellerObservations } from '../schema/index.ts';
import { nowIso } from './json.ts';

export interface ListingObservationInput {
  id: string;
  listingId: string;
  observedAt: string;
  price?: number | undefined;
  currency?: string | undefined;
  reviewCount?: number | undefined;
  rating?: number | undefined;
  salesEstimate?: number | undefined;
  revenueEstimate?: number | undefined;
  rank?: number | undefined;
  stockStatus?: string | undefined;
  sourceId: string;
  evidenceId?: string | undefined;
  createdAt?: string | undefined;
}

export interface SellerObservationInput {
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

export interface ObservationRange {
  from?: string | undefined;
  to?: string | undefined;
}

type ListingObservationRow = typeof listingObservations.$inferSelect;
type SellerObservationRow = typeof sellerObservations.$inferSelect;

export class ObservationRepository {
  constructor(private readonly db: DatabaseClient) {}

  /** Append a listing observation. Historical rows are never overwritten. */
  insert(input: ListingObservationInput): ListingObservation {
    const row = this.db
      .insert(listingObservations)
      .values(toListingObservationValues(input))
      .returning()
      .get();

    return toListingObservation(row);
  }

  /**
   * Append a listing observation unless the same primary key already exists.
   * Used by replay-safe ingestion where a deterministic observation id may be
   * replayed after a partial pipeline failure.
   */
  insertOrIgnore(input: ListingObservationInput): ListingObservation | undefined {
    const row = this.db
      .insert(listingObservations)
      .values(toListingObservationValues(input))
      .onConflictDoNothing()
      .returning()
      .get();

    return row === undefined ? undefined : toListingObservation(row);
  }

  listByListing(listingId: string, range: ObservationRange = {}): ListingObservation[] {
    const conditions = [eq(listingObservations.listingId, listingId)];
    if (range.from !== undefined) {
      conditions.push(gte(listingObservations.observedAt, range.from));
    }
    if (range.to !== undefined) {
      conditions.push(lte(listingObservations.observedAt, range.to));
    }

    return this.db
      .select()
      .from(listingObservations)
      .where(and(...conditions))
      .orderBy(asc(listingObservations.observedAt))
      .all()
      .map(toListingObservation);
  }

  latestForListing(listingId: string): ListingObservation | undefined {
    const row = this.db
      .select()
      .from(listingObservations)
      .where(eq(listingObservations.listingId, listingId))
      .orderBy(desc(listingObservations.observedAt))
      .limit(1)
      .get();

    return row ? toListingObservation(row) : undefined;
  }

  insertSellerObservation(input: SellerObservationInput): SellerObservation {
    const row = this.db
      .insert(sellerObservations)
      .values({
        id: input.id,
        sellerId: input.sellerId,
        observedAt: input.observedAt,
        listingCount: input.listingCount,
        totalReviewCount: input.totalReviewCount,
        averageRating: input.averageRating,
        sourceId: input.sourceId,
        evidenceId: input.evidenceId ?? null,
        createdAt: input.createdAt ?? nowIso(),
      })
      .returning()
      .get();

    return toSellerObservation(row);
  }

  listSellerObservations(sellerId: string): SellerObservation[] {
    return this.db
      .select()
      .from(sellerObservations)
      .where(eq(sellerObservations.sellerId, sellerId))
      .orderBy(asc(sellerObservations.observedAt))
      .all()
      .map(toSellerObservation);
  }
}

function toListingObservationValues(input: ListingObservationInput) {
  return {
    id: input.id,
    listingId: input.listingId,
    observedAt: input.observedAt,
    price: input.price ?? null,
    currency: input.currency ?? null,
    reviewCount: input.reviewCount ?? null,
    rating: input.rating ?? null,
    salesEstimate: input.salesEstimate ?? null,
    revenueEstimate: input.revenueEstimate ?? null,
    rank: input.rank ?? null,
    stockStatus: input.stockStatus ?? null,
    sourceId: input.sourceId,
    evidenceId: input.evidenceId ?? null,
    createdAt: input.createdAt ?? nowIso(),
  };
}

function toListingObservation(row: ListingObservationRow): ListingObservation {
  return {
    id: row.id,
    listingId: row.listingId,
    observedAt: row.observedAt,
    price: row.price ?? undefined,
    currency: row.currency ?? undefined,
    reviewCount: row.reviewCount ?? undefined,
    rating: row.rating ?? undefined,
    salesEstimate: row.salesEstimate ?? undefined,
    revenueEstimate: row.revenueEstimate ?? undefined,
    rank: row.rank ?? undefined,
    stockStatus: row.stockStatus ?? undefined,
    sourceId: row.sourceId,
    evidenceId: row.evidenceId ?? undefined,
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
