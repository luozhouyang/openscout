import { createHash } from 'node:crypto';

import type {
  Evidence,
  EvidenceSourceType,
  JsonObject,
  NormalizedListing,
} from '@product-scout/contracts';

import type { AdapterListing } from '../normalization/listing-normalizer.ts';

/**
 * Evidence generation.
 *
 * Each key field keeps three representations: the raw adapter value, the
 * normalized value and the methodology used to transform one into the other.
 * This makes downstream scores auditable and lets the UI explain exactly where
 * a number came from.
 */

export interface EvidenceGenerationInput {
  listing: NormalizedListing;
  /** Original adapter payload, used for `rawValue`. */
  raw?: AdapterListing | Record<string, unknown>;
  sourceType?: EvidenceSourceType;
  sourceId?: string;
  /** Collection source URL; defaults to `listing.source.sourceUrl`. */
  sourceUrl?: string;
  observedAt?: string;
  collectedAt?: string;
  fieldConfidences?: Record<string, number>;
  /** Overrides the default key-field list. */
  fields?: string[];
  metadata?: JsonObject;
}

const DEFAULT_FIELDS = [
  'title',
  'url',
  'price',
  'rating',
  'reviewCount',
  'rank',
  'seller',
  'images',
  'category',
];

const METHODOLOGY: Record<string, string> = {
  title: 'title whitespace collapsed and trimmed',
  url: 'URL canonicalized (tracking parameters and fragment removed)',
  price: 'price parsed with locale-aware normalization and ISO-4217 currency upper-casing',
  rating: 'direct numeric observation within 0..5',
  reviewCount: 'direct non-negative integer observation',
  rank: 'direct positive integer rank observation',
  seller: 'seller reference trimmed and normalized',
  images: 'image URLs canonicalized and de-duplicated',
  category: 'category label trimmed',
};

function rawField(raw: EvidenceGenerationInput['raw'], field: string): unknown {
  if (raw === undefined) {
    return undefined;
  }
  const record = raw as Record<string, unknown>;
  if (field === 'images' && record.images === undefined && record.imageUrls !== undefined) {
    return record.imageUrls;
  }
  if (field === 'rank' && record.rank === undefined && record.searchPosition !== undefined) {
    return record.searchPosition;
  }
  return record[field];
}

function formatRaw(value: unknown): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return undefined;
  }
}

function normalizedValue(listing: NormalizedListing, field: string): string | undefined {
  switch (field) {
    case 'title':
      return listing.title;
    case 'url':
      return listing.url;
    case 'price':
      return listing.price === undefined
        ? undefined
        : `${listing.price.amount} ${listing.price.currency}`;
    case 'rating':
      return listing.rating === undefined ? undefined : String(listing.rating);
    case 'reviewCount':
      return listing.reviewCount === undefined ? undefined : String(listing.reviewCount);
    case 'rank':
      return listing.searchPosition === undefined ? undefined : String(listing.searchPosition);
    case 'seller':
      return listing.seller === undefined
        ? undefined
        : listing.seller.name === undefined
          ? listing.seller.externalId
          : `${listing.seller.externalId} (${listing.seller.name})`;
    case 'images':
      return listing.images.length === 0 ? undefined : listing.images.join(', ');
    case 'category':
      return listing.category;
    default:
      return undefined;
  }
}

function normalizedFallbackRaw(listing: NormalizedListing, field: string): string | undefined {
  switch (field) {
    case 'price':
      return listing.price === undefined
        ? undefined
        : `${listing.price.amount} ${listing.price.currency}`;
    case 'seller':
      return listing.seller === undefined ? undefined : JSON.stringify(listing.seller);
    case 'images':
      return listing.images.length === 0 ? undefined : JSON.stringify(listing.images);
    default:
      return normalizedValue(listing, field);
  }
}

/**
 * Stable evidence id for a listing field at an observation time. Retrying the
 * same chunk at the same second reuses the id, which keeps replayed writes
 * idempotent when the caller uses conflict-tolerant inserts.
 */
function evidenceId(listing: NormalizedListing, field: string, observedAt: string): string {
  const hash = createHash('sha256')
    .update(`${listing.platform}\u0000${listing.externalId}\u0000${field}\u0000${observedAt}`)
    .digest('hex');
  return `evidence-${hash.slice(0, 32)}`;
}

export function generateEvidence(input: EvidenceGenerationInput): Evidence[] {
  const { listing } = input;
  const fields = input.fields ?? DEFAULT_FIELDS;
  const collectedAt = input.collectedAt ?? listing.source.collectedAt;
  const sourceType = input.sourceType ?? 'marketplace';

  const evidence: Evidence[] = [];

  for (const field of fields) {
    const normalized = normalizedValue(listing, field);
    if (normalized === undefined) {
      continue;
    }

    const raw = formatRaw(rawField(input.raw, field)) ?? normalizedFallbackRaw(listing, field);

    evidence.push({
      id: evidenceId(listing, field, input.observedAt ?? collectedAt),
      sourceType,
      ...(input.sourceId === undefined ? {} : { sourceId: input.sourceId }),
      sourceUrl: input.sourceUrl ?? listing.source.sourceUrl,
      ...(input.observedAt === undefined ? {} : { observedAt: input.observedAt }),
      collectedAt,
      fieldPath: field,
      ...(raw === undefined ? {} : { rawValue: raw }),
      normalizedValue: normalized,
      methodology: METHODOLOGY[field] ?? 'normalized by the data pipeline',
      confidence: input.fieldConfidences?.[field] ?? 0.8,
      metadata: {
        platform: listing.platform,
        externalId: listing.externalId,
        extractionMethod: listing.source.extractionMethod,
        ...(listing.source.authState === undefined ? {} : { authState: listing.source.authState }),
        ...input.metadata,
      },
    });
  }

  return evidence;
}
