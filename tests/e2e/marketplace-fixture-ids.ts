import type { FixturePlatform } from './fixtures-server.ts';

/**
 * Fixture-derived expectations for the marketplace collection E2E.
 *
 * The tests never hard-code record counts or identifiers: they read the same
 * captured HTML the browser receives and compare those identifiers with the
 * extension result and the SQLite rows. A fixture update therefore changes the
 * expectation automatically instead of silently drifting from the assertion.
 */

const LISTING_ID_ATTRIBUTE: Record<FixturePlatform, string> = {
  etsy: 'data-listing-id',
  temu: 'data-goods-id',
  // The Amazon review fixture carries its ASIN in the URL/product link rather
  // than on each card; the full Amazon chain is not enabled yet.
  amazon: 'data-asin',
};

const REVIEW_BLOCK_PATTERN: Record<FixturePlatform, RegExp> = {
  etsy: /<li\b[^>]*\bdata-review-id="([^"]+)"[^>]*>([\s\S]*?)<\/li>/gi,
  temu: /<article\b[^>]*\bdata-review-id="([^"]+)"[^>]*>([\s\S]*?)<\/article>/gi,
  // Amazon review cards are nested `<div>`s, so a tag-boundary regex cannot
  // extract them safely. The Amazon chain is deliberately not in
  // PLATFORM_CASES yet; this placeholder keeps the shared map total.
  amazon: /(?!)/g,
};

export interface FixtureReviewIds {
  /** Every review id rendered by the fixture, including incomplete records. */
  all: string[];
  /** Reviews with the rating, content and date the adapters require. */
  complete: string[];
  /** Reviews the adapter intentionally skips (for example no rating). */
  incomplete: string[];
}

function uniqueSorted(values: Iterable<string>): string[] {
  return [...new Set(values)].sort((left, right) => left.localeCompare(right));
}

function attributeValues(html: string, attribute: string): string[] {
  const pattern = new RegExp(`\\b${attribute}="([^"]+)"`, 'g');
  const values: string[] = [];
  for (const match of html.matchAll(pattern)) {
    const value = match[1];
    if (value !== undefined && value.length > 0) {
      values.push(value);
    }
  }
  return values;
}

/**
 * Listing identifiers rendered by a search or listing fixture.
 *
 * Etsy uses `data-listing-id` on each card and on the detail root; Temu uses
 * `data-goods-id`. The result is unique and sorted so the caller can compare
 * sets without depending on DOM order.
 */
export function fixtureListingIds(platform: FixturePlatform, html: string): string[] {
  return uniqueSorted(attributeValues(html, LISTING_ID_ATTRIBUTE[platform]));
}

/** The canonical URL declared by a fixture page, when it has one. */
export function fixtureCanonicalUrl(html: string): string | undefined {
  const canonical =
    /<link\b[^>]*\brel="canonical"[^>]*\bhref="([^"]+)"/i.exec(html) ??
    /<link\b[^>]*\bhref="([^"]+)"[^>]*\brel="canonical"/i.exec(html);
  return canonical?.[1];
}

export interface FixtureSellerDetail {
  externalId: string;
  country?: string;
  listingCount?: number;
  rating?: number;
}

/**
 * Seller identity and counters rendered by a shop fixture.
 *
 * The shop URL is the identity source, mirroring the adapter, so a fixture
 * rename changes the expectation instead of hard-coding a shop name.
 */
export function fixtureSellerDetail(html: string): FixtureSellerDetail | undefined {
  const href = fixtureCanonicalUrl(html);
  const externalId =
    href === undefined ? undefined : /\/(?:shop|store|mall|people)\/([^/?#]+)/i.exec(href)?.[1];
  if (externalId === undefined) {
    return undefined;
  }

  const country = /\bdata-shop-country="([^"]+)"/i.exec(html)?.[1];
  const listingCount = /\bdata-listing-count="(\d+)"/i.exec(html)?.[1];
  const rating = /\baria-label="([0-5](?:\.\d+)?) out of 5 stars"/i.exec(html)?.[1];

  return {
    externalId,
    ...(country === undefined ? {} : { country }),
    ...(listingCount === undefined ? {} : { listingCount: Number(listingCount) }),
    ...(rating === undefined ? {} : { rating: Number(rating) }),
  };
}

/** The listing a reviews fixture belongs to, from its marker or canonical URL. */
export function fixtureReviewListingId(
  platform: FixturePlatform,
  html: string,
): string | undefined {
  const direct = fixtureListingIds(platform, html)[0];
  if (direct !== undefined) {
    return direct;
  }

  // Temu's reviews fixture keeps `data-listing-id`; Etsy's does too. The
  // canonical URL is a fallback for a page that omits the container marker.
  const href = fixtureCanonicalUrl(html);
  if (href === undefined) {
    return undefined;
  }
  const match = /\/(?:listing|goods|product)\/([^/?#.]+)/i.exec(href);
  return match?.[1];
}

function reviewHasRating(platform: FixturePlatform, block: string): boolean {
  if (/\bdata-rating="[0-5](?:\.\d+)?"/i.test(block)) {
    return true;
  }
  if (/\baria-label="[^"]*\b[0-5](?:\.\d+)? out of 5 stars"/i.test(block)) {
    return true;
  }

  // The sanitized Temu fixture renders one review as a plain numeric span;
  // the adapter reads that value from the rating container.
  if (platform === 'temu') {
    const rating = /class="[^"]*\breview-rating\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(block);
    const text = rating?.[1]?.trim() ?? '';
    return /(?:^|[^\d.])[0-5](?:\.\d+)?(?:[^\d.]|$)/.test(text);
  }

  return false;
}

function reviewHasContent(block: string): boolean {
  return /class="[^"]*\breview-content\b|<[^>]*\bdata-review-content\b/i.test(block);
}

function reviewHasDate(block: string): boolean {
  return /<time\b[^>]*\bdatetime="/i.test(block);
}

/**
 * Review identifiers rendered by a reviews fixture.
 *
 * `complete` mirrors the adapters' required fields (rating, content, date).
 * A sanitized partial card remains in `all` so the test can also assert that
 * the extension warns about it instead of inventing a score.
 */
export function fixtureReviewIds(platform: FixturePlatform, html: string): FixtureReviewIds {
  const seen = new Map<string, boolean>();
  for (const match of html.matchAll(REVIEW_BLOCK_PATTERN[platform])) {
    const externalId = match[1];
    if (externalId === undefined) {
      continue;
    }
    const block = match[2] ?? '';
    const complete =
      reviewHasRating(platform, block) && reviewHasContent(block) && reviewHasDate(block);
    seen.set(externalId, (seen.get(externalId) ?? false) || complete);
  }

  const all = uniqueSorted(seen.keys());
  return {
    all,
    complete: all.filter((externalId) => seen.get(externalId) === true),
    incomplete: all.filter((externalId) => seen.get(externalId) !== true),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Reads a record's external id, failing loudly when an adapter regressed. */
export function recordExternalId(record: unknown): string {
  const externalId = isRecord(record) ? record['externalId'] : undefined;
  if (typeof externalId !== 'string' || externalId.length === 0) {
    throw new Error(
      `Collected record is missing a string externalId: ${JSON.stringify(record).slice(0, 200)}`,
    );
  }
  return externalId;
}

/** External ids in result order; duplicates are preserved for the no-dup check. */
export function externalIdsOf(records: readonly unknown[]): string[] {
  return records.map(recordExternalId);
}
