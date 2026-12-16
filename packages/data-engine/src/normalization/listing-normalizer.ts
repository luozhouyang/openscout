import { createHash } from 'node:crypto';

import type {
  AuthState,
  JsonObject,
  KeywordSerpResultType,
  NormalizedListing,
} from '@product-scout/contracts';
import { canonicalizeUrl } from '@product-scout/shared';

import { parsePrice } from './price-parser.ts';

/** Raw shape extracted by a platform adapter or browser extension. */
export interface AdapterPrice {
  amount: number;
  currency: string;
}

export interface AdapterListing {
  platform: string;
  externalId: string;
  title: string;
  description?: string;
  url: string;
  price?: number | string | AdapterPrice;
  currency?: string;
  rating?: number;
  reviewCount?: number;
  seller?: { externalId: string; name?: string };
  images?: string[];
  imageUrls?: string[];
  category?: string;
  /** 1-based position on a search-results page, when captured from search. */
  searchPosition?: number;
  /** Whether the position was an organic or sponsored slot. */
  searchResultType?: KeywordSerpResultType;
  /** Explicit rank semantics (search_position / bestseller_rank / category_rank). */
  rankKind?: string;
  attributes?: Record<string, unknown>;
  /** Platform-specific fields that do not have a normalized slot. */
  platformFields?: Record<string, unknown>;
  source?: {
    sourceUrl?: string;
    collectedAt?: string;
    extractionMethod?: string;
    /** Page-level login state; copied through to the normalized listing. */
    authState?: AuthState;
  };
}

export interface NormalizeOptions {
  /** Fallback collection timestamp when the adapter does not supply one. */
  now?: string;
}

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function optionalText(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const collapsed = collapseWhitespace(value);
  return collapsed.length > 0 ? collapsed : undefined;
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function normalizeImages(raw: AdapterListing): string[] {
  const candidates = [...(raw.images ?? []), ...(raw.imageUrls ?? [])];
  const seen = new Set<string>();
  const images: string[] = [];

  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !isHttpUrl(candidate)) {
      continue;
    }
    const canonical = canonicalizeUrl(candidate);
    if (seen.has(canonical)) {
      continue;
    }
    seen.add(canonical);
    images.push(canonical);
  }

  return images;
}

const RANK_KINDS = new Set(['search_position', 'bestseller_rank', 'category_rank']);

function normalizeRankKind(raw: AdapterListing): string | undefined {
  if (typeof raw.rankKind !== 'string') {
    return undefined;
  }
  const value = collapseWhitespace(raw.rankKind);
  return RANK_KINDS.has(value) ? value : undefined;
}

function isCurrency(value: string | undefined): value is string {
  return value !== undefined && /^[A-Za-z]{3}$/.test(value.trim());
}

function normalizePrice(raw: AdapterListing): { amount: number; currency: string } | undefined {
  const hint = isCurrency(raw.currency) ? raw.currency.toUpperCase() : undefined;

  if (raw.price === undefined) {
    return undefined;
  }

  if (typeof raw.price === 'object' && raw.price !== null) {
    const amount = raw.price.amount;
    const currency = raw.price.currency;
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) {
      return undefined;
    }
    if (typeof currency !== 'string') {
      return undefined;
    }
    const normalizedCurrency = currency.toUpperCase();
    if (!/^[A-Z]{3}$/u.test(normalizedCurrency)) {
      return undefined;
    }
    return { amount: Math.round(amount * 100) / 100, currency: normalizedCurrency };
  }

  if (typeof raw.price === 'number') {
    if (!Number.isFinite(raw.price) || raw.price < 0) {
      return undefined;
    }
    return { amount: Math.round(raw.price * 100) / 100, currency: hint ?? 'USD' };
  }

  return parsePrice(raw.price, hint);
}

function normalizeAttributes(raw: AdapterListing): JsonObject {
  const merged: Record<string, unknown> = {
    ...raw.platformFields,
    ...raw.attributes,
  };

  try {
    const parsed = JSON.parse(JSON.stringify(merged)) as unknown;
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as JsonObject)
      : {};
  } catch {
    return {};
  }
}

function normalizeSeller(raw: AdapterListing): { externalId: string; name?: string } | undefined {
  if (raw.seller === undefined) {
    return undefined;
  }

  const externalId = collapseWhitespace(raw.seller.externalId);
  if (externalId.length === 0) {
    return undefined;
  }

  const name = optionalText(raw.seller.name);
  return name === undefined ? { externalId } : { externalId, name };
}

/**
 * Derives a stable identity for adapters that omit `externalId`. Only stable
 * identity fields are hashed (platform, canonical URL, title and seller) so a
 * price change does not create a new record. The `synth-` prefix flags the id
 * as derived rather than platform-issued.
 */
export function syntheticExternalId(raw: AdapterListing): string {
  const identity = [
    collapseWhitespace(raw.platform).toLowerCase(),
    canonicalizeUrl(raw.url),
    collapseWhitespace(raw.title).toLowerCase(),
    collapseWhitespace(raw.seller?.externalId ?? ''),
  ].join('\u0001');

  return `synth-${createHash('sha256').update(identity).digest('hex').slice(0, 32)}`;
}

export function normalizeListing(
  raw: AdapterListing,
  options: NormalizeOptions = {},
): NormalizedListing {
  const platform = collapseWhitespace(raw.platform).toLowerCase();
  const suppliedExternalId = collapseWhitespace(raw.externalId);
  const externalId = suppliedExternalId.length > 0 ? suppliedExternalId : syntheticExternalId(raw);
  const title = collapseWhitespace(raw.title) || externalId || 'Untitled';
  const url = canonicalizeUrl(raw.url);
  const description = optionalText(raw.description);
  const category = optionalText(raw.category);
  const price = normalizePrice(raw);
  const seller = normalizeSeller(raw);

  const rating =
    raw.rating !== undefined && Number.isFinite(raw.rating) && raw.rating >= 0 && raw.rating <= 5
      ? raw.rating
      : undefined;

  const reviewCount =
    raw.reviewCount !== undefined && Number.isInteger(raw.reviewCount) && raw.reviewCount >= 0
      ? raw.reviewCount
      : undefined;

  const searchPosition =
    raw.searchPosition !== undefined &&
    Number.isInteger(raw.searchPosition) &&
    raw.searchPosition > 0
      ? raw.searchPosition
      : undefined;
  const searchResultType =
    raw.searchResultType === 'organic' ||
    raw.searchResultType === 'sponsored' ||
    raw.searchResultType === 'unknown'
      ? raw.searchResultType
      : undefined;
  const rankKind = normalizeRankKind(raw);

  const sourceUrl = canonicalizeUrl(raw.source?.sourceUrl ?? raw.url);
  const collectedAt = raw.source?.collectedAt ?? options.now ?? new Date().toISOString();
  const extractionMethod = optionalText(raw.source?.extractionMethod) ?? 'adapter';

  return {
    platform,
    externalId,
    title,
    ...(description === undefined ? {} : { description }),
    url,
    ...(price === undefined ? {} : { price }),
    ...(rating === undefined ? {} : { rating }),
    ...(reviewCount === undefined ? {} : { reviewCount }),
    ...(seller === undefined ? {} : { seller }),
    images: normalizeImages(raw),
    ...(category === undefined ? {} : { category }),
    ...(searchPosition === undefined ? {} : { searchPosition }),
    ...(searchResultType === undefined ? {} : { searchResultType }),
    ...(rankKind === undefined ? {} : { rankKind }),
    attributes: normalizeAttributes(raw),
    source: {
      sourceUrl,
      collectedAt,
      extractionMethod,
      ...(raw.source?.authState === undefined ? {} : { authState: raw.source.authState }),
    },
  };
}
