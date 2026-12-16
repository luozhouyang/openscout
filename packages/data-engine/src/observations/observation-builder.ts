import { createHash } from 'node:crypto';

import type {
  ListingObservation,
  NormalizedListing,
  SellerObservation,
} from '@product-scout/contracts';

/**
 * Append-only observation builders (Spec §8).
 *
 * Observations are history, never snapshots: every collector run produces a
 * new row keyed by `(listingId, observedAt-second)` or
 * `(sellerId, observedAt-second)`. The derived id makes replaying the same
 * observation at the same second idempotent without overwriting earlier
 * history.
 */

export interface ObservationIssue {
  field: string;
  message: string;
  /** A fatal issue prevents the observation from being built at all. */
  fatal: boolean;
}

export class ObservationBuildError extends Error {
  readonly issues: ObservationIssue[];

  constructor(issues: ObservationIssue[]) {
    super(issues.map((issue) => `${issue.field}: ${issue.message}`).join('; '));
    this.name = 'ObservationBuildError';
    this.issues = issues;
  }
}

export interface BuildResult<T> {
  observation?: T;
  issues: ObservationIssue[];
}

export interface ListingObservationPrice {
  amount: number;
  currency: string;
}

export interface ListingObservationInput {
  /** Optional explicit id; a stable id is derived when omitted. */
  id?: string;
  listingId: string;
  observedAt: string;
  price?: number | ListingObservationPrice;
  currency?: string;
  reviewCount?: number;
  rating?: number;
  salesEstimate?: number;
  revenueEstimate?: number;
  rank?: number;
  stockStatus?: string;
  sourceId: string;
  evidenceId?: string;
}

export interface SellerObservationStats {
  listingCount: number;
  totalReviewCount: number;
  averageRating: number;
}

export interface SellerObservationInput extends SellerObservationStats {
  id?: string;
  sellerId: string;
  observedAt: string;
  sourceId: string;
  evidenceId?: string;
}

const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

/** Truncates an ISO timestamp to whole-second precision (UTC). */
export function truncateToSecond(value: string): string {
  if (!ISO_DATE_TIME.test(value)) {
    return '';
  }
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) {
    return '';
  }
  return new Date(Math.floor(timestamp / 1000) * 1000).toISOString();
}

function derivedId(prefix: string, ...parts: string[]): string {
  const hash = createHash('sha256').update(parts.join('\u0000')).digest('hex');
  return `${prefix}-${hash.slice(0, 32)}`;
}

function blank(value: string | undefined): boolean {
  return value === undefined || value.trim().length === 0;
}

function isCurrency(value: string): boolean {
  return /^[A-Za-z]{3}$/.test(value.trim());
}

function isNonNegative(value: number): boolean {
  return Number.isFinite(value) && value >= 0;
}

function isNonNegativeInteger(value: number): boolean {
  return Number.isInteger(value) && value >= 0;
}

function requiredIdentity(field: string, value: string, issues: ObservationIssue[]): void {
  if (blank(value)) {
    issues.push({ field, message: 'identity field is required', fatal: true });
  }
}

function requiredObservedAt(observedAt: string, issues: ObservationIssue[]): string {
  const truncated = truncateToSecond(observedAt);
  if (truncated.length === 0) {
    issues.push({ field: 'observedAt', message: 'must be an ISO timestamp', fatal: true });
  }
  return truncated;
}

interface ResolvedPrice {
  price?: number;
  currency?: string;
}

function resolvePrice(input: ListingObservationInput, issues: ObservationIssue[]): ResolvedPrice {
  const resolved: ResolvedPrice = {};

  if (input.price === undefined) {
    // A currency without a price is still meaningful metadata.
  } else if (typeof input.price === 'number') {
    if (isNonNegative(input.price)) {
      resolved.price = input.price;
    } else {
      issues.push({ field: 'price', message: 'must be a non-negative number', fatal: false });
    }
  } else {
    if (isNonNegative(input.price.amount)) {
      resolved.price = input.price.amount;
    } else {
      issues.push({ field: 'price', message: 'must be a non-negative number', fatal: false });
    }
    if (isCurrency(input.price.currency)) {
      resolved.currency = input.price.currency.trim().toUpperCase();
    } else {
      issues.push({ field: 'currency', message: 'must be a 3-letter code', fatal: false });
    }
  }

  if (input.currency !== undefined) {
    if (isCurrency(input.currency)) {
      resolved.currency = input.currency.trim().toUpperCase();
    } else {
      issues.push({ field: 'currency', message: 'must be a 3-letter code', fatal: false });
    }
  }

  return resolved;
}

export function tryBuildListingObservation(
  input: ListingObservationInput,
): BuildResult<ListingObservation> {
  const issues: ObservationIssue[] = [];

  requiredIdentity('listingId', input.listingId, issues);
  requiredIdentity('sourceId', input.sourceId, issues);
  const observedAt = requiredObservedAt(input.observedAt, issues);

  if (issues.some((issue) => issue.fatal)) {
    return { issues };
  }

  const listingId = input.listingId.trim();
  const sourceId = input.sourceId.trim();
  const { price, currency } = resolvePrice(input, issues);

  if (input.reviewCount !== undefined) {
    if (isNonNegativeInteger(input.reviewCount)) {
      // valid
    } else {
      issues.push({
        field: 'reviewCount',
        message: 'must be a non-negative integer',
        fatal: false,
      });
    }
  }
  if (
    input.rating !== undefined &&
    !(Number.isFinite(input.rating) && input.rating >= 0 && input.rating <= 5)
  ) {
    issues.push({ field: 'rating', message: 'must be between 0 and 5', fatal: false });
  }
  for (const field of ['salesEstimate', 'revenueEstimate'] as const) {
    const value = input[field];
    if (value !== undefined && !isNonNegative(value)) {
      issues.push({ field, message: 'must be a non-negative number', fatal: false });
    }
  }
  if (input.rank !== undefined && !(Number.isInteger(input.rank) && input.rank > 0)) {
    issues.push({ field: 'rank', message: 'must be a positive integer', fatal: false });
  }
  if (input.stockStatus !== undefined && blank(input.stockStatus)) {
    issues.push({ field: 'stockStatus', message: 'must not be blank', fatal: false });
  }

  const id = blank(input.id)
    ? derivedId('listing-observation', listingId, observedAt)
    : (input.id as string).trim();

  const observation: ListingObservation = {
    id,
    listingId,
    observedAt,
    sourceId,
    ...(price === undefined ? {} : { price }),
    ...(currency === undefined ? {} : { currency }),
    ...(input.reviewCount !== undefined && isNonNegativeInteger(input.reviewCount)
      ? { reviewCount: input.reviewCount }
      : {}),
    ...(input.rating !== undefined &&
    Number.isFinite(input.rating) &&
    input.rating >= 0 &&
    input.rating <= 5
      ? { rating: input.rating }
      : {}),
    ...(input.salesEstimate !== undefined && isNonNegative(input.salesEstimate)
      ? { salesEstimate: input.salesEstimate }
      : {}),
    ...(input.revenueEstimate !== undefined && isNonNegative(input.revenueEstimate)
      ? { revenueEstimate: input.revenueEstimate }
      : {}),
    ...(input.rank !== undefined && Number.isInteger(input.rank) && input.rank > 0
      ? { rank: input.rank }
      : {}),
    ...(input.stockStatus !== undefined && !blank(input.stockStatus)
      ? { stockStatus: input.stockStatus.trim() }
      : {}),
    ...(blank(input.evidenceId) ? {} : { evidenceId: (input.evidenceId as string).trim() }),
  };

  return { observation, issues };
}

export function buildListingObservation(input: ListingObservationInput): ListingObservation {
  const { observation, issues } = tryBuildListingObservation(input);
  if (observation === undefined) {
    const fatal = issues.filter((issue) => issue.fatal);
    throw new ObservationBuildError(
      fatal.length > 0
        ? fatal
        : [{ field: 'observation', message: 'could not be built', fatal: true }],
    );
  }
  return observation;
}

/** Convenience overload for normalized listings; identity is still explicit. */
export function buildListingObservationFromNormalized(
  listing: NormalizedListing,
  listingId: string,
  evidenceId: string | undefined,
  observedAt: string,
): ListingObservation {
  return buildListingObservation({
    listingId,
    observedAt,
    sourceId: listing.platform,
    ...(listing.price === undefined
      ? {}
      : { price: listing.price.amount, currency: listing.price.currency }),
    ...(listing.reviewCount === undefined ? {} : { reviewCount: listing.reviewCount }),
    ...(listing.rating === undefined ? {} : { rating: listing.rating }),
    ...(listing.searchPosition === undefined ? {} : { rank: listing.searchPosition }),
    ...(evidenceId === undefined ? {} : { evidenceId }),
  });
}

export function tryBuildSellerObservation(
  input: SellerObservationInput,
): BuildResult<SellerObservation> {
  const issues: ObservationIssue[] = [];

  requiredIdentity('sellerId', input.sellerId, issues);
  requiredIdentity('sourceId', input.sourceId, issues);
  const observedAt = requiredObservedAt(input.observedAt, issues);

  if (!isNonNegativeInteger(input.listingCount)) {
    issues.push({ field: 'listingCount', message: 'must be a non-negative integer', fatal: true });
  }
  if (!isNonNegativeInteger(input.totalReviewCount)) {
    issues.push({
      field: 'totalReviewCount',
      message: 'must be a non-negative integer',
      fatal: true,
    });
  }
  if (!(
    Number.isFinite(input.averageRating) &&
    input.averageRating >= 0 &&
    input.averageRating <= 5
  )) {
    issues.push({ field: 'averageRating', message: 'must be between 0 and 5', fatal: true });
  }

  if (issues.some((issue) => issue.fatal)) {
    return { issues };
  }

  const sellerId = input.sellerId.trim();
  const id = blank(input.id)
    ? derivedId('seller-observation', sellerId, observedAt)
    : (input.id as string).trim();

  return {
    observation: {
      id,
      sellerId,
      observedAt,
      listingCount: input.listingCount,
      totalReviewCount: input.totalReviewCount,
      averageRating: input.averageRating,
      sourceId: input.sourceId.trim(),
      ...(blank(input.evidenceId) ? {} : { evidenceId: (input.evidenceId as string).trim() }),
    },
    issues,
  };
}

export function buildSellerObservation(input: SellerObservationInput): SellerObservation {
  const { observation, issues } = tryBuildSellerObservation(input);
  if (observation === undefined) {
    const fatal = issues.filter((issue) => issue.fatal);
    throw new ObservationBuildError(
      fatal.length > 0
        ? fatal
        : [{ field: 'observation', message: 'could not be built', fatal: true }],
    );
  }
  return observation;
}

/** Convenience overload matching the §8 interface: (seller, stats, evidenceId, observedAt). */
export function buildSellerObservationFromSeller(
  seller: { id: string },
  stats: SellerObservationStats,
  evidenceId: string | undefined,
  observedAt: string,
  platform: string,
): SellerObservation {
  return buildSellerObservation({
    sellerId: seller.id,
    observedAt,
    sourceId: platform,
    ...stats,
    ...(evidenceId === undefined ? {} : { evidenceId }),
  });
}
