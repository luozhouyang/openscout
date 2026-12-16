import { createHash } from 'node:crypto';

import type { NormalizedListing } from '@openscout/contracts';

/**
 * De-duplicates normalized listings.
 *
 * Primary key: `(platform, externalId)`. When an adapter cannot supply an
 * external id, a content hash over the stable fields is used instead so the
 * same payload still collapses across runs/chunks. Duplicate records are merged
 * conservatively: the first record wins, gaps are filled from later records and
 * image lists are unioned.
 */

function hash(parts: Array<string | number | undefined>): string {
  return createHash('sha256')
    .update(parts.map((part) => part ?? '').join('\u0001'))
    .digest('hex');
}

export function listingContentHash(listing: NormalizedListing): string {
  return hash([
    listing.platform,
    listing.title.trim().toLowerCase(),
    listing.url,
    listing.seller?.externalId,
  ]);
}

function listingKey(listing: NormalizedListing): string {
  const externalId = listing.externalId.trim();
  if (externalId.length > 0) {
    return `${listing.platform.toLowerCase()}\u0000${externalId}`;
  }
  return `content\u0000${listingContentHash(listing)}`;
}

function mergeListings(base: NormalizedListing, duplicate: NormalizedListing): NormalizedListing {
  const images = [...new Set([...base.images, ...duplicate.images])];

  return {
    ...base,
    description: base.description ?? duplicate.description,
    price: base.price ?? duplicate.price,
    rating: base.rating ?? duplicate.rating,
    reviewCount: base.reviewCount ?? duplicate.reviewCount,
    seller: base.seller ?? duplicate.seller,
    images,
    category: base.category ?? duplicate.category,
    attributes: { ...duplicate.attributes, ...base.attributes },
  };
}

export function deduplicateListings(items: NormalizedListing[]): NormalizedListing[] {
  const byKey = new Map<string, NormalizedListing>();

  for (const item of items) {
    const key = listingKey(item);
    const existing = byKey.get(key);
    byKey.set(key, existing === undefined ? item : mergeListings(existing, item));
  }

  return [...byKey.values()];
}

export interface ReviewLike {
  listingId: string;
  externalId?: string;
  rating?: number;
  content?: string;
  createdAt?: string;
}

export function reviewContentHash(review: ReviewLike): string {
  return hash([
    review.listingId,
    review.rating,
    review.content?.trim().toLowerCase(),
    review.createdAt,
  ]);
}

export function deduplicateReviews<T extends ReviewLike>(items: T[]): T[] {
  const seen = new Set<string>();
  const result: T[] = [];

  for (const item of items) {
    const externalId = item.externalId?.trim() ?? '';
    const key =
      externalId.length > 0
        ? `${item.listingId}\u0000${externalId}`
        : `${item.listingId}\u0000${reviewContentHash(item)}`;

    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    result.push(item);
  }

  return result;
}
