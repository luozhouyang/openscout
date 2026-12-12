import { parseMarketplaceListing, type CollectPlatform } from '@product-scout/contracts';

/** Warns that the record was reconstructed instead of fully extracted. */
export const QUICK_FALLBACK_WARNING = '页面结构未完全识别，已使用 URL 与基础信息保存';

export interface FallbackCandidate {
  title?: string | undefined;
  imageUrl?: string | undefined;
}

export interface FallbackRecordInput {
  platform: CollectPlatform;
  externalId: string;
  /** Canonical listing URL derived from the target, never the grid page. */
  url: string;
  /** Ordered sources; earlier entries are more specific. */
  candidates: readonly FallbackCandidate[];
}

export interface QuickFallbackRecord {
  platform: CollectPlatform;
  externalId: string;
  url: string;
  title: string;
  images?: string[];
}

export interface QuickFallbackResult {
  record: QuickFallbackRecord;
  warning: string;
}

const GENERIC_TITLES = new Set([
  'etsy',
  'etsy.com',
  'temu',
  'temu.com',
  'amazon',
  'amazon.com',
  'www.etsy.com',
  'www.temu.com',
  'www.amazon.com',
  'just a moment...',
  'access denied',
  '403 forbidden',
  'robot check',
  'sorry! something went wrong',
  'enter the characters you see below',
]);

function collapse(value: string): string {
  return value.replace(/\s+/gu, ' ').trim();
}

/** Removes the marketplaces' own name from either end of a title. */
function stripMarketplaceName(value: string): string {
  return value
    .replace(/\s*[|·•\-–—]\s*(?:Etsy|Temu|Amazon(?:\.com)?)\s*$/iu, '')
    .replace(/^(?:Etsy|Temu|Amazon(?:\.com)?)\s*[|·•\-–—]\s*/iu, '')
    .trim();
}

/**
 * Amazon document titles are `Amazon.com | <product>: <category>`, while the
 * product h1 is not. Only a title that actually carried the Amazon prefix may
 * lose its trailing category, so a real product subtitle is preserved.
 */
function cleanAmazonTitle(value: string): string {
  let title = collapse(value);
  const hadAmazonPrefix = /^Amazon(?:\.com)?\s*[:|·•\-–—]/iu.test(title);
  title = title.replace(/^Amazon(?:\.com)?\s*[:|·•\-–—]\s*/iu, '').trim();
  if (hadAmazonPrefix) {
    title = title.replace(/\s*:\s*[^:]{2,80}$/u, '').trim();
  }
  title = title.replace(/\s*[|·•\-–—]\s*Amazon(?:\.com)?\s*$/iu, '').trim();
  return title;
}

/** Strips marketplace suffixes that would otherwise become the product title. */
function cleanTitle(value: string | undefined, platform: CollectPlatform): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  let title = collapse(value);
  if (platform === 'amazon') {
    title = cleanAmazonTitle(title);
  }
  title = stripMarketplaceName(title);
  if (title.length < 3 || GENERIC_TITLES.has(title.toLowerCase())) {
    return undefined;
  }
  return title.slice(0, 500);
}

/** Reads the human-readable slug that follows `/listing/<id>/`. */
function etsyTitleFromUrl(url: URL): string | undefined {
  const segments = url.pathname.split('/').filter((segment) => segment.length > 0);
  const listingIndex = segments.findIndex((segment) => segment.toLowerCase() === 'listing');
  if (listingIndex < 0) {
    return undefined;
  }
  return slugTitle(segments[listingIndex + 2]);
}

/** Reads the slug before `/dp/<ASIN>` when Amazon renders one. */
function amazonTitleFromUrl(url: URL): string | undefined {
  const segments = url.pathname.split('/').filter((segment) => segment.length > 0);
  const dpIndex = segments.findIndex((segment) => segment.toLowerCase() === 'dp');
  if (dpIndex <= 0) {
    return undefined;
  }
  const slug = segments[dpIndex - 1];
  return slug === undefined || slug.toLowerCase() === 'gp' ? undefined : slugTitle(slug);
}

function slugTitle(slug: string | undefined): string | undefined {
  if (slug === undefined) {
    return undefined;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(slug);
  } catch {
    decoded = slug;
  }
  const words = collapse(decoded.replace(/[-_]+/gu, ' '));
  if (words.length < 3) {
    return undefined;
  }
  return `${words[0]?.toUpperCase() ?? ''}${words.slice(1)}`.slice(0, 500);
}

function titleFromUrl(raw: string, platform: CollectPlatform): string | undefined {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  return platform === 'amazon' ? amazonTitleFromUrl(url) : etsyTitleFromUrl(url);
}

function httpsImage(value: string | undefined): string | undefined {
  if (value === undefined || value.length === 0) {
    return undefined;
  }
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Builds a minimal, schema-valid record when the page DOM is unknown or the
 * adapter cannot read it. The marketplace URL always identifies the product,
 * so a URL-derived record is still better than discarding the add entirely.
 */
export function buildFallbackQuickRecord(input: FallbackRecordInput): QuickFallbackResult {
  const target = parseMarketplaceListing(input.url);
  if (target === undefined || target.externalId !== input.externalId) {
    throw new Error('fallback requires a canonical marketplace listing URL');
  }

  let title: string | undefined;
  let imageUrl: string | undefined;
  for (const candidate of input.candidates) {
    title = title ?? cleanTitle(candidate.title, input.platform);
    imageUrl = imageUrl ?? httpsImage(candidate.imageUrl);
  }
  title = title ?? titleFromUrl(input.url, input.platform) ?? `Listing ${input.externalId}`;

  const record: QuickFallbackRecord = {
    platform: input.platform,
    externalId: input.externalId,
    url: target.canonicalUrl,
    title,
    ...(imageUrl === undefined ? {} : { images: [imageUrl] }),
  };
  return { record, warning: QUICK_FALLBACK_WARNING };
}
