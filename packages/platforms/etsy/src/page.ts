import type {
  JsonObject,
  ListingDetail,
  NormalizedListing,
  NormalizedReview,
  SellerDetail,
} from '@product-scout/contracts';
import { AppError } from '@product-scout/shared';

import {
  completeness,
  mergeTallies,
  tally,
  type FieldTally,
} from '@product-scout/platform-kit/dom';
import {
  absoluteUrl,
  attr,
  parseCount,
  queryAllPriority,
  queryFirst,
  text,
} from '@product-scout/platform-kit/dom';
import {
  buildEntityId,
  findFieldElement,
  listingExternalIdFromUrl,
  normalizeImageUrl,
  normalizeListingUrl,
  normalizeShopUrl,
  optionalText,
  pageSourceUrl,
  parseIsoDate,
  parsePrice,
  readFieldRaw,
  readRating,
  shopExternalIdFromUrl,
  stableHash,
  type ParsedPrice,
} from '@product-scout/platform-kit/dom';
import type {
  ExtractionResult,
  PageBlock,
  PageContext,
  PageType,
  PlatformAdapter,
  SearchPagination,
} from '@product-scout/platform-contract';
import { etsySearchSponsoredSelectors, etsySelectors, etsyShopSelectors } from './selectors.ts';

const PLATFORM = 'etsy';
const EXTRACTION_METHOD = 'dom-selector';

export const ETSY_URL_PATTERN = 'https://www.etsy.com/*';

/** Why Etsy served a page that cannot be collected. */
export type EtsyBlockReason =
  | 'captcha'
  | 'challenge'
  | 'access_denied'
  | 'rate_limited'
  | 'login_required';

export interface EtsyPageContext extends PageContext {
  platform: string;
  url: string;
  pageType: PageType;
  detectedAt: string;
  /** Present when the page is an anti-bot, access-denied or login wall. */
  blockedReason?: EtsyBlockReason;
}

function isEtsyHost(hostname: string): boolean {
  return hostname.toLowerCase() === 'www.etsy.com';
}

/** Classifies an Etsy URL without reading the page. */
export function detectEtsyPageType(url: string): PageType {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'unknown';
  }

  if (!isEtsyHost(parsed.hostname)) {
    return 'unknown';
  }

  const path = parsed.pathname.toLowerCase();
  const regional = '(?:[a-z]{2}(?:-[a-z]{2})?\\/)?';

  if (path.includes('/reviews')) {
    return 'reviews';
  }
  if (
    new RegExp(`^/${regional}search(?:/|$)`).test(path) ||
    parsed.searchParams.has('search_query')
  ) {
    return 'search';
  }
  if (path.includes('/listing/')) {
    return 'listing';
  }
  if (new RegExp(`^/${regional}(?:shop|people)/`).test(path)) {
    return 'seller';
  }
  return 'unknown';
}

function pageTypeFromDocument(document: Document): PageType {
  const marker = attr(document.querySelector('[data-page]'), 'data-page')?.toLowerCase();
  if (marker === 'search' || marker === 'listing' || marker === 'reviews') {
    return marker;
  }
  if (marker === 'shop' || marker === 'seller') {
    return 'seller';
  }

  if (queryAllPriority(document, etsySelectors.searchResult.item).length > 0) {
    return 'search';
  }
  if (queryAllPriority(document, etsySelectors.reviews.item).length > 0) {
    return 'reviews';
  }
  if (
    queryFirst(document, etsySelectors.listing.title.selector) !== null &&
    document.querySelector('link[rel="canonical"][href*="/listing/"]') !== null
  ) {
    return 'listing';
  }
  if (
    queryFirst(document, etsySelectors.shop.name.selector) !== null &&
    document.querySelector('link[rel="canonical"][href*="/shop/"]') !== null
  ) {
    return 'seller';
  }

  return 'unknown';
}

function detectPage(url: string, document: Document): EtsyPageContext {
  const detectedAt = new Date().toISOString();

  // A block page has no page type, so the host must be proven first.
  let hostIsEtsy = false;
  try {
    hostIsEtsy = isEtsyHost(new URL(url).hostname);
  } catch {
    hostIsEtsy = false;
  }
  if (!hostIsEtsy) {
    return { platform: PLATFORM, url, pageType: 'unknown', detectedAt };
  }

  const blockedReason = detectEtsyBlockReason(document);
  if (blockedReason !== undefined) {
    return {
      platform: PLATFORM,
      url,
      pageType: 'unknown',
      detectedAt,
      blockedReason,
      blocked: etsyBlockInfo(blockedReason),
    };
  }

  let pageType = detectEtsyPageType(url);

  if (pageType === 'unknown') {
    pageType = pageTypeFromDocument(document);
  }

  return {
    platform: PLATFORM,
    url,
    pageType,
    detectedAt,
  };
}

function documentBase(document: Document): string {
  const source = pageSourceUrl(document);
  return source.length > 0 ? source : document.baseURI;
}

/**
 * Resolves the next-page link to an absolute Etsy URL.
 *
 * Only same-host https links are accepted: a pagination link that points at a
 * different origin must never make the task engine navigate there.
 */
function nextSearchUrl(document: Document): string | undefined {
  const raw = readFieldRaw(document, etsySelectors.searchResult.nextPage);
  const resolved = absoluteUrl(raw, documentBase(document));
  if (resolved === undefined) {
    return undefined;
  }

  try {
    const url = new URL(resolved);
    if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'www.etsy.com') {
      return undefined;
    }
    return url.toString();
  } catch {
    return undefined;
  }
}

function currencyHint(document: Document): string | undefined {
  const meta = document.querySelector(
    'meta[property="og:price:currency"], meta[itemprop="priceCurrency"]',
  );
  const metaValue = attr(meta, 'content');
  if (metaValue !== undefined && /^[A-Za-z]{3}$/.test(metaValue)) {
    return metaValue.toUpperCase();
  }

  const element = document.querySelector('[data-currency-code]');
  const code = attr(element, 'data-currency-code');
  return code !== undefined && /^[A-Za-z]{3}$/.test(code) ? code.toUpperCase() : undefined;
}

const PRICE_CONTAINER_SELECTOR =
  '.v2-listing-card__price, .n-listing-card__price, [data-buy-box-region="price"], [data-price-container]';
const COMPARE_AT_SELECTOR =
  's, del, [class*="strikethrough"], [class*="compare-at"], [class*="original-price"], [data-compare-at-price]';
const SCREEN_READER_ONLY_SELECTOR =
  '.wt-screen-reader-only, [class*="screen-reader-only"], [class*="sr-only"]';

function isBareAmount(value: string): boolean {
  return !/[€£¥￥₹₩₽₺$]/.test(value) && /^[\d.,\u00a0\u202f\s]+$/.test(value);
}

/**
 * Visible price text only. Compare-at nodes and screen-reader labels such as
 * "Price:" are removed before parsing so a live buy box like
 * `Price:SGD 52.00+` becomes `SGD 52.00+`.
 */
function priceNodeText(element: Element): string {
  const clone = element.cloneNode(true) as Element;
  for (const removed of clone.querySelectorAll(
    `${COMPARE_AT_SELECTOR}, ${SCREEN_READER_ONLY_SELECTOR}`,
  )) {
    removed.remove();
  }
  return text(clone);
}

/**
 * Resolves the current-price text for a field.
 *
 * A declared selector may point at the bare `.currency-value` node, in which
 * case the surrounding price container supplies the currency symbol. Sale
 * cards contain a compare-at price as well; those nodes are explicitly removed
 * so `$24.00 $32.00` never reaches the parser as an ambiguous pair.
 */
function priceText(
  root: ParentNode,
  field: { selector: string; attribute?: string },
): string | undefined {
  let element = findFieldElement(root, field);
  if (
    element !== null &&
    (element.matches(COMPARE_AT_SELECTOR) || element.closest(COMPARE_AT_SELECTOR) !== null)
  ) {
    element =
      queryAllPriority(root, field.selector).find(
        (candidate) =>
          !candidate.matches(COMPARE_AT_SELECTOR) &&
          candidate.closest(COMPARE_AT_SELECTOR) === null,
      ) ?? null;
  }
  if (element === null) {
    return undefined;
  }

  let value = priceNodeText(element);
  if (value.length === 0) {
    return attr(element, 'data-price-value') ?? attr(element, 'data-price');
  }

  if (isBareAmount(value)) {
    const container = element.closest(PRICE_CONTAINER_SELECTOR) ?? element.parentElement;
    if (container !== null) {
      const combined = priceNodeText(container);
      if (combined.length > 0 && !isBareAmount(combined)) {
        return combined;
      }
      if (combined.length > 0) {
        value = combined;
      }
    }

    const code =
      attr(element, 'data-currency-code') ??
      (container === null || container === undefined
        ? undefined
        : attr(container, 'data-currency-code'));
    if (code !== undefined) {
      return `${value} ${code}`;
    }
  }

  if (element.querySelector(COMPARE_AT_SELECTOR) !== null) {
    const stripped = priceNodeText(element);
    if (stripped.length > 0) {
      return stripped;
    }
  }

  return value;
}

/**
 * Reads a price field and applies the shared locale-aware parser. Returns
 * `undefined` when the text is absent, contains promo/rating wording, or has
 * more than one numeric run. Callers must not replace it with zero.
 */
function readPrice(
  root: ParentNode,
  field: { selector: string; attribute?: string; transform?: 'text' | 'number' | 'url' },
  hint: string | undefined,
): ParsedPrice | undefined {
  const raw = priceText(root, field);
  if (raw === undefined) {
    return undefined;
  }

  // Live Etsy buy boxes mark a starting price with a trailing "+". It is not
  // a range separator and must not make the amount unparseable.
  return parsePrice(raw.replace(/\+\s*$/, '').trim(), hint);
}

/**
 * Strong page-level challenge controls. These are unambiguous even when a
 * stale search shell is still rendered, so they win over collectable nodes.
 */
const ETSY_CAPTCHA_SELECTOR =
  '#captcha-container, [data-testid="captcha"], .captcha-container, iframe[src*="captcha"], form[action*="captcha"], [data-page="captcha"]';

/** Explicit page-level error markers, independent of the rendered title. */
const ETSY_ERROR_SELECTOR =
  '[data-page="error"], [data-error-code], [data-status-code="403"], [data-status-code="429"], .error-page';

const ETSY_LOGIN_SELECTOR =
  'form[action*="/signin"], form[action*="/login"], [data-page="signin"], [data-testid="signin-form"], input[autocomplete^="current-"]';

const ETSY_CAPTCHA_TEXT =
  /just a moment|verify (that )?you are (a )?human|checking your browser|security check/i;
const ETSY_CHALLENGE_TEXT = /just a moment|checking your browser/i;
const ETSY_RATE_LIMIT_TEXT = /too many requests|rate limit/i;
const ETSY_ACCESS_DENIED_TEXT = /access denied|403 forbidden|request blocked|page (is )?blocked/i;
const ETSY_LOGIN_TEXT =
  /sign in to continue|log in to continue|please (sign|log) in|you (must|need to) (sign|log) in|login required/i;

const ETSY_BLOCK_CODES: Readonly<Record<EtsyBlockReason, PageBlock['code']>> = {
  captcha: 'CAPTCHA',
  challenge: 'CAPTCHA',
  access_denied: 'FORBIDDEN',
  rate_limited: 'RATE_LIMITED',
  login_required: 'BLOCKED',
};

const ETSY_BLOCK_REASONS: Readonly<Record<EtsyBlockReason, PageBlock['reason']>> = {
  captcha: 'captcha',
  challenge: 'challenge',
  access_denied: 'access_denied',
  rate_limited: 'rate_limited',
  // The shared reason union has no login variant; the block code still tells
  // pacing that this page needs a human.
  login_required: 'access_denied',
};

const ETSY_BLOCK_MESSAGES: Readonly<Record<EtsyBlockReason, string>> = {
  captcha: 'Etsy requires human verification before it can be extracted',
  challenge: 'Etsy is checking the browser before it can be extracted',
  access_denied: 'Etsy blocked access to the page',
  rate_limited: 'Etsy is rate limiting the request',
  login_required: 'Etsy requires the user to sign in before it can be extracted',
};

/** Structured block info shared by detection, extraction and the probe. */
export function etsyBlockInfo(reason: EtsyBlockReason): PageBlock {
  return {
    code: ETSY_BLOCK_CODES[reason],
    reason: ETSY_BLOCK_REASONS[reason],
    message: ETSY_BLOCK_MESSAGES[reason],
  };
}

const CARD_TEXT_SELECTOR = '[data-listing-id], [data-search-results] li, [data-review-id]';

/**
 * Live cards are `[data-listing-card-v2]` elements inside a list item; the
 * legacy list item selector also matches the wrapper, so collecting both
 * alternatives at once would count every live card twice. Use exactly one
 * shape: the v2 card when present, otherwise the legacy item.
 */
const SEARCH_CARD_V2_SELECTOR = '[data-search-results] [data-listing-card-v2]';
const SEARCH_CARD_LEGACY_SELECTOR = '[data-search-results] li.wt-list-unstyled';

function isSponsoredSearchCard(card: Element): boolean {
  return (
    card.matches(etsySearchSponsoredSelectors) ||
    queryFirst(card, etsySearchSponsoredSelectors) !== null
  );
}

function searchCards(document: Document): Element[] {
  const live = queryAllPriority(document, SEARCH_CARD_V2_SELECTOR);
  if (live.length > 0) {
    return live;
  }
  const legacy = queryAllPriority(document, SEARCH_CARD_LEGACY_SELECTOR);
  if (legacy.length > 0) {
    return legacy;
  }
  // Oldest captured cards put `data-listing-id` directly on the result item
  // without the `wt-list-unstyled` class or a v2 card wrapper.
  return queryAllPriority(document, '[data-search-results] [data-listing-id]');
}

/**
 * True when the page rendered a real result card, listing detail, shop header
 * or review. Block text is never trusted on such a page: a product can be
 * titled "Access Denied" or "Too Many Requests".
 */
function hasCollectableContent(document: Document): boolean {
  if (queryAllPriority(document, etsySelectors.searchResult.item).length > 0) {
    return true;
  }
  if (queryAllPriority(document, etsySelectors.reviews.item).length > 0) {
    return true;
  }
  if (document.querySelector('[data-listing-id]') !== null) {
    return true;
  }

  // Detail fields prove a listing even when Etsy omits its canonical tag
  // (for example during an A/B render): title plus a price, gallery image or
  // description is collectable content, not an error shell.
  if (queryFirst(document, etsySelectors.listing.title.selector) !== null) {
    if (
      queryFirst(document, etsySelectors.listing.price.selector) !== null ||
      queryAllPriority(document, etsySelectors.listing.images.selector).length > 0 ||
      queryFirst(document, etsySelectors.listing.description.selector) !== null
    ) {
      return true;
    }
  }

  const canonical = canonicalHref(document);
  if (canonical === undefined) {
    return false;
  }
  if (
    canonical.includes('/listing/') &&
    queryFirst(document, etsySelectors.listing.title.selector) !== null
  ) {
    return true;
  }
  return (
    canonical.includes('/shop/') && queryFirst(document, etsySelectors.shop.name.selector) !== null
  );
}

/**
 * Reads only page-level copy: the document title, headings outside a card or
 * detail node, and explicit error containers. Body text is deliberately never
 * scanned.
 */
function pageLevelBlockText(document: Document): string {
  const parts: string[] = [document.title ?? ''];
  for (const heading of document.querySelectorAll('h1, h2')) {
    if (heading.closest(CARD_TEXT_SELECTOR) !== null) {
      continue;
    }
    const value = text(heading);
    if (value.length > 0) {
      parts.push(value);
    }
  }
  for (const container of queryAllPriority(document, ETSY_ERROR_SELECTOR)) {
    const value = text(container);
    if (value.length > 0) {
      parts.push(value);
    }
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim().slice(0, 20_000);
}

function textBlockReason(value: string): EtsyBlockReason | undefined {
  if (ETSY_LOGIN_TEXT.test(value)) {
    return 'login_required';
  }
  if (ETSY_CAPTCHA_TEXT.test(value)) {
    return ETSY_CHALLENGE_TEXT.test(value) ? 'challenge' : 'captcha';
  }
  if (ETSY_RATE_LIMIT_TEXT.test(value) || /\b429\b/.test(value)) {
    return 'rate_limited';
  }
  if (ETSY_ACCESS_DENIED_TEXT.test(value) || /\b403\b/.test(value)) {
    return 'access_denied';
  }
  return undefined;
}

function explicitBlockReason(document: Document): EtsyBlockReason | undefined {
  for (const element of document.querySelectorAll('[data-error-code], [data-status-code]')) {
    // A card-level marker is not a page-level error; only page-level nodes can
    // outrank collectable content.
    if (element.closest(CARD_TEXT_SELECTOR) !== null) {
      continue;
    }
    const code = attr(element, 'data-error-code') ?? attr(element, 'data-status-code');
    if (code === '429') {
      return 'rate_limited';
    }
    if (code === '403' || code === '401') {
      return 'access_denied';
    }
    if (code !== undefined && /captcha|challenge/i.test(code)) {
      return 'captcha';
    }
  }

  const errorMarker = document.querySelector('[data-page="error"], .error-page');
  if (errorMarker !== null) {
    const fromText = textBlockReason(text(errorMarker));
    return fromText ?? 'access_denied';
  }
  return undefined;
}

/**
 * Classifies the rendered Etsy document as a typed block page.
 *
 * Etsy sometimes serves interstitials with HTTP 200, so the DOM is checked as
 * well as the URL. A word in the title or a product heading is never enough on
 * its own: text is only considered when no collectable node rendered, or an
 * explicit page-level error/challenge marker corroborates it.
 */
export function detectEtsyBlockReason(document: Document): EtsyBlockReason | undefined {
  if (queryFirst(document, ETSY_CAPTCHA_SELECTOR) !== null) {
    return 'captcha';
  }

  const explicit = explicitBlockReason(document);
  if (explicit !== undefined) {
    return explicit;
  }

  if (queryFirst(document, ETSY_LOGIN_SELECTOR) !== null) {
    return 'login_required';
  }

  if (hasCollectableContent(document)) {
    return undefined;
  }

  return textBlockReason(pageLevelBlockText(document));
}

/**
 * Reads Etsy's authoritative listing review count.
 *
 * Etsy's own analytics element carries `listing_rating_count`. When a listing
 * has no reviews, JSON-LD `aggregateRating` can fall back to the shop's count,
 * and the visible "N reviews" anchor may point at shop reviews. The analytics
 * value therefore wins whenever it is present, including an explicit zero.
 */
function listingRatingCount(document: ParentNode): number | undefined {
  for (const element of document.querySelectorAll('[data-appears-event-data]')) {
    const raw = attr(element, 'data-appears-event-data');
    if (raw === undefined) {
      continue;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    if (typeof parsed !== 'object' || parsed === null) {
      continue;
    }

    const value = (parsed as Record<string, unknown>)['listing_rating_count'];
    const count =
      typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
    if (Number.isInteger(count) && count >= 0) {
      return count;
    }
  }
  return undefined;
}

/** True when Etsy explicitly reports that the listing has no reviews yet. */
function hasNoReviews(document: Document): boolean {
  if (listingRatingCount(document) === 0) {
    return true;
  }
  return /be the first to review this item/i.test(document.body?.textContent ?? '');
}

/**
 * Extraction-time gate. Blocked pages fail with their stable CAPTCHA/
 * FORBIDDEN/RATE_LIMITED/BLOCKED code and are never retried automatically:
 * retrying does not solve a challenge or a login wall, and the extension never
 * bypasses either on the user's behalf.
 */
function assertReadablePage(document: Document, pageType: PageType): void {
  const reason = detectEtsyBlockReason(document);
  if (reason === undefined) {
    return;
  }

  const block = etsyBlockInfo(reason);
  throw new AppError(block.code, block.message, {
    retryable: false,
    context: { platform: PLATFORM, pageType, reason },
  });
}

function missingFieldWarnings(
  scope: string,
  fields: ReadonlyArray<readonly [string, unknown]>,
): string[] {
  return fields
    .filter(([, value]) => value === undefined || (Array.isArray(value) && value.length === 0))
    .map(([name]) => `${scope}: missing ${name}`);
}

function collectImages(document: Document, selector: string, base: string): string[] {
  const seen = new Set<string>();
  const images: string[] = [];

  for (const element of queryAllPriority(document, selector)) {
    const raw = attr(element, 'src') ?? attr(element, 'data-src');
    const normalized = normalizeImageUrl(raw, base);
    if (normalized === undefined || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    images.push(normalized);
  }

  return images;
}

function canonicalHref(document: Document): string | undefined {
  return attr(document.querySelector('link[rel="canonical"]'), 'href');
}

/**
 * JSON-LD shop entities. Etsy puts the authoritative profile on the shop page:
 * the `Organization` block carries the canonical name, description, logo,
 * cover image, location, slogan and aggregate rating before the visible DOM has
 * finished hydrating.
 */
type JsonLdNode = Record<string, unknown>;

interface JsonLdShop {
  name?: string;
  description?: string;
  url?: string;
  logo?: string;
  image?: string;
  location?: string;
  slogan?: string;
  rating?: number;
  reviewCount?: number;
}

const SHOP_JSON_LD_TYPES = new Set(['organization', 'onlinestore', 'store', 'localbusiness']);

function isJsonLdNode(value: unknown): value is JsonLdNode {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function collectJsonLdNodes(value: unknown, nodes: JsonLdNode[], depth = 0): void {
  if (depth > 5) {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectJsonLdNodes(item, nodes, depth + 1);
    }
    return;
  }
  if (!isJsonLdNode(value)) {
    return;
  }
  nodes.push(value);
  if ('@graph' in value) {
    collectJsonLdNodes(value['@graph'], nodes, depth + 1);
  }
}

function jsonLdNodes(document: Document): JsonLdNode[] {
  const nodes: JsonLdNode[] = [];
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      collectJsonLdNodes(JSON.parse(script.textContent ?? ''), nodes);
    } catch {
      // A malformed block is not fatal: the DOM fallbacks still run.
    }
  }
  return nodes;
}

function jsonLdTypes(node: JsonLdNode): string[] {
  const type = node['@type'];
  if (typeof type === 'string') {
    return [type];
  }
  if (Array.isArray(type)) {
    return type.filter((entry): entry is string => typeof entry === 'string');
  }
  return [];
}

function jsonLdTextValue(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return optionalText(value);
  }
  if (isJsonLdNode(value)) {
    const name = value['name'];
    if (typeof name === 'string') {
      return optionalText(name);
    }
    const url = value['url'] ?? value['contentUrl'] ?? value['@id'];
    if (typeof url === 'string') {
      return optionalText(url);
    }
  }
  return undefined;
}

function jsonLdText(node: JsonLdNode, key: string): string | undefined {
  const value = node[key];
  if (typeof value === 'string') {
    return optionalText(value);
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      const textValue = jsonLdTextValue(entry);
      if (textValue !== undefined) {
        return textValue;
      }
    }
    return undefined;
  }
  return jsonLdTextValue(value);
}

function jsonLdNumber(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === 'string') {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function readJsonLdShop(document: Document): JsonLdShop {
  const shop = jsonLdNodes(document).find((node) =>
    jsonLdTypes(node).some((type) => SHOP_JSON_LD_TYPES.has(type.toLowerCase())),
  );
  if (shop === undefined) {
    return {};
  }

  const name = jsonLdText(shop, 'name');
  const description = jsonLdText(shop, 'description');
  const url = jsonLdText(shop, 'url');
  const logo = jsonLdText(shop, 'logo');
  const image = jsonLdText(shop, 'image');
  const location = jsonLdText(shop, 'location');
  const slogan = jsonLdText(shop, 'slogan');
  const aggregate = isJsonLdNode(shop['aggregateRating']) ? shop['aggregateRating'] : undefined;
  const rating = aggregate === undefined ? undefined : jsonLdNumber(aggregate['ratingValue']);
  const reviewCount = aggregate === undefined ? undefined : jsonLdNumber(aggregate['reviewCount']);

  return {
    ...(name === undefined ? {} : { name: name.slice(0, 500) }),
    ...(description === undefined ? {} : { description: description.slice(0, 20_000) }),
    ...(url === undefined ? {} : { url }),
    ...(logo === undefined ? {} : { logo }),
    ...(image === undefined ? {} : { image }),
    ...(location === undefined ? {} : { location: location.slice(0, 300) }),
    ...(slogan === undefined ? {} : { slogan: slogan.slice(0, 500) }),
    ...(rating === undefined || rating < 0 || rating > 5 ? {} : { rating }),
    ...(reviewCount === undefined || !Number.isInteger(reviewCount) || reviewCount < 0
      ? {}
      : { reviewCount }),
  };
}

/** Reads the first element in a selector list whose text parses as a count. */
function firstCount(root: ParentNode, selector: string): number | undefined {
  for (const element of queryAllPriority(root, selector)) {
    const value = parseCount(text(element));
    if (value !== undefined) {
      return value;
    }
  }
  return undefined;
}

/**
 * The live shop search input announces the shop total in its placeholder
 * ("Search all 9 items"). There is no visible listing-count node, so the label
 * is the safest live source; the old data hook still wins when present.
 */
function listingCountFromSearch(document: Document): number | undefined {
  for (const input of queryAllPriority(document, etsyShopSelectors.listingCountSearch)) {
    const label = attr(input, 'placeholder') ?? attr(input, 'aria-label');
    if (label === undefined) {
      continue;
    }
    const match = /all\s+([\d.,]+(?:\s*[km])?)\s+items?/i.exec(label);
    const value = match?.[1] === undefined ? undefined : parseCount(match[1]);
    if (value !== undefined) {
      return value;
    }
  }
  return undefined;
}

/** "Gold Coast, Australia" -> "Australia"; a bare country is kept as-is. */
function countryFromLocation(location: string | undefined): string | undefined {
  if (location === undefined) {
    return undefined;
  }
  const segments = location
    .split(',')
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
  const country = segments.at(-1);
  return country === undefined ? undefined : country.slice(0, 200);
}

const FOUR_DIGIT_YEAR = /((?:19|20)\d{2})/;
const ON_ETSY_SINCE = /on\s+etsy\s+since\D{0,20}((?:19|20)\d{2})/i;
const YEARS_ON_ETSY = /(\d{1,2})\s*years?/i;

interface JoinedYear {
  year?: number;
  label?: string;
}

function isJoinedYear(year: number): boolean {
  return Number.isInteger(year) && year >= 1990 && year <= 2100;
}

/**
 * The live highlight says "8 years on Etsy"; the About section says
 * "On Etsy since 2018". The explicit year wins because it cannot drift with the
 * current clock. The tenure text is kept in metadata for audit either way.
 */
function readJoinedYear(document: Document, extractedAt: string): JoinedYear {
  const label = optionalText(readFieldRaw(document, { selector: etsyShopSelectors.joined }));
  const labelYear = label === undefined ? undefined : FOUR_DIGIT_YEAR.exec(label)?.[1];
  if (labelYear !== undefined) {
    const year = Number(labelYear);
    return { ...(isJoinedYear(year) ? { year } : {}), ...(label === undefined ? {} : { label }) };
  }

  const pageText = document.body?.textContent ?? '';
  const pageYear = ON_ETSY_SINCE.exec(pageText)?.[1];
  if (pageYear !== undefined) {
    const year = Number(pageYear);
    return { ...(isJoinedYear(year) ? { year } : {}), ...(label === undefined ? {} : { label }) };
  }

  const years = label === undefined ? undefined : YEARS_ON_ETSY.exec(label)?.[1];
  if (years !== undefined) {
    const currentYear = new Date(extractedAt).getUTCFullYear();
    const year = currentYear - Number(years);
    return { ...(isJoinedYear(year) ? { year } : {}), ...(label === undefined ? {} : { label }) };
  }

  return label === undefined ? {} : { label };
}

function listingIdentity(
  document: Document,
  base: string,
): { url: string | undefined; externalId: string | undefined } {
  const url =
    normalizeListingUrl(canonicalHref(document), base) ?? normalizeListingUrl(document.URL, base);
  const externalId =
    listingExternalIdFromUrl(url) ??
    listingExternalIdFromUrl(canonicalHref(document)) ??
    attr(document.querySelector('[data-listing-id]'), 'data-listing-id');

  return { url, externalId };
}

/**
 * Review permalinks and content are stable across renders, so they can mint a
 * deterministic fallback id when Etsy omits `data-review-id`.
 */
function reviewExternalId(
  item: Element,
  author: string | undefined,
  createdAt: string | undefined,
  content: string | undefined,
): string | undefined {
  const direct = attr(item, 'data-review-id') ?? attr(item, 'data-review-region');
  if (direct !== undefined) {
    return direct;
  }

  const permalink = attr(queryFirst(item, 'a[href*="/reviews/"], a[href*="#review"]'), 'href');
  if (permalink !== undefined) {
    return `fallback-${stableHash(permalink)}`;
  }

  if (createdAt !== undefined && content !== undefined) {
    return `fallback-${stableHash([author ?? '', createdAt, content].join('\u0001'))}`;
  }

  return undefined;
}

/**
 * Live cards expose the shop URL as `data-shop-url` on the seller-name span,
 * while legacy cards use a nested `a[href]`. A FieldSelector can carry only
 * one attribute name, so the authoritative hook is read here first.
 */
function cardShopHref(card: Element): string | undefined {
  const live = attr(queryFirst(card, '[data-shop-url]'), 'data-shop-url');
  return live ?? readFieldRaw(card, etsySelectors.searchResult.shopUrl);
}

function cardRating(card: Element): number | undefined {
  return (
    readRating(card, { selector: 'clg-static-review-stars', attribute: 'rating' }) ??
    readRating(card, etsySelectors.searchResult.rating)
  );
}

function cardReviewCount(card: Element): number | undefined {
  const raw =
    readFieldRaw(card, {
      selector: 'clg-static-review-stars',
      attribute: 'review-count-text',
    }) ?? readFieldRaw(card, etsySelectors.searchResult.reviewCount);
  return raw === undefined ? undefined : parseCount(raw);
}

/**
 * Live listing pages carry the authoritative rating on a hidden input inside
 * the '#reviews' anchor. The legacy `[data-rating]` fallback also matches
 * per-star icons (values 0-4), so it must never win over the hidden input.
 */
function listingRating(document: Document): number | undefined {
  return (
    readRating(document, {
      selector: 'a[href*="#reviews"] input[name="rating"]',
      attribute: 'value',
    }) ?? readRating(document, etsySelectors.listing.rating)
  );
}

function reviewRating(item: Element): number | undefined {
  return (
    readRating(item, { selector: 'input[name="rating"]', attribute: 'value' }) ??
    readRating(item, {
      selector:
        '[data-stars-svg-container] .wt-screen-reader-only, [data-rating], .review-rating, [aria-label*="out of 5 stars"]',
    })
  );
}

/**
 * Inline review dates render as a bare text node next to the author
 * ("buyer 2 Dec, 2025"), so the author prefix is stripped before parsing.
 */
function reviewDate(item: Element, author: string | undefined): string | undefined {
  const raw = readFieldRaw(item, etsySelectors.reviews.date);
  if (raw === undefined) {
    return undefined;
  }
  if (author !== undefined && raw.startsWith(`${author} `)) {
    const remainder = raw.slice(author.length).trim();
    if (remainder.length > 0) {
      return remainder;
    }
  }
  return raw;
}

const REVIEW_RENDER_TIMEOUT_MS = 8_000;
const REVIEW_RENDER_POLL_MS = 100;

/**
 * Waits for the inline review module to render before declaring an empty
 * sample.
 *
 * Etsy serves the listing chrome first and hydrates reviews afterwards. The
 * page runner only waits for the listing readiness hooks, so extracting
 * immediately used to produce a successful-but-empty review task on listings
 * that do have reviews. The wait is bounded and only applies once the review
 * container exists; a page without the module still returns immediately.
 */
async function waitForReviewContent(document: Document): Promise<void> {
  if (document.querySelector('[data-reviews]') === null) {
    return;
  }
  if (queryAllPriority(document, etsySelectors.reviews.item).length > 0 || hasNoReviews(document)) {
    return;
  }

  const deadline = Date.now() + REVIEW_RENDER_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, REVIEW_RENDER_POLL_MS));
    if (
      queryAllPriority(document, etsySelectors.reviews.item).length > 0 ||
      hasNoReviews(document)
    ) {
      return;
    }
  }
}

const REVIEW_SORT_MENU_SELECTOR = '#sort-reviews-menu';
const REVIEW_SORT_RECENT_SELECTOR = '[data-sort-option="Recency"]';

/** Stable order of the first few inline cards, used to detect a sort refresh. */
function reviewCardOrder(document: Document): string {
  return Array.from(document.querySelectorAll('[data-reviews] .review-card'))
    .slice(0, 4)
    .map(
      (item) =>
        item.getAttribute('data-review-region') ?? item.getAttribute('data-review-id') ?? '',
    )
    .join('|');
}

async function waitForReviewOrderChange(
  document: Document,
  before: string,
  timeoutMs: number,
): Promise<void> {
  if (before.length === 0) {
    return;
  }
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    if (reviewCardOrder(document) !== before) {
      return;
    }
  }
}

/**
 * Etsy's inline reviews default to "Suggested". The product workspace asks for
 * a recent sample, so switch the menu to "Most recent" when it is present.
 * Sorting is best-effort: a missing or unresponsive menu keeps the current
 * order instead of failing the whole extraction.
 */
async function preferRecentReviews(document: Document): Promise<void> {
  const menu = document.querySelector<HTMLElement>(REVIEW_SORT_MENU_SELECTOR);
  const recent = menu?.querySelector<HTMLElement>(REVIEW_SORT_RECENT_SELECTOR) ?? null;
  if (menu === null || recent === null || recent.getAttribute('aria-checked') === 'true') {
    return;
  }

  const before = reviewCardOrder(document);
  menu.querySelector<HTMLElement>('[data-wt-menu-trigger]')?.click();
  recent.click();
  await waitForReviewOrderChange(document, before, 900);
}

/**
 * Etsy adapter for search, listing, shop and review pages.
 *
 * Extraction is selector-driven and field-by-field: a missing optional field is
 * omitted with a warning, while blocked pages fail with their stable
 * CAPTCHA/FORBIDDEN/RATE_LIMITED/BLOCKED code. Nothing is defaulted to zero or
 * an empty string.
 */
export class EtsyAdapter implements PlatformAdapter {
  readonly platform = PLATFORM;

  detectPage(url: string, document: Document): EtsyPageContext {
    return detectPage(url, document);
  }

  detectBlock(document: Document): PageBlock | undefined {
    const reason = detectEtsyBlockReason(document);
    return reason === undefined ? undefined : etsyBlockInfo(reason);
  }

  async extractSearchResults(document: Document): Promise<ExtractionResult<NormalizedListing>> {
    assertReadablePage(document, 'search');

    const extractedAt = new Date().toISOString();
    const sourceUrl = pageSourceUrl(document);
    const base = documentBase(document);
    const hint = currencyHint(document);
    const cards = searchCards(document);

    if (cards.length === 0) {
      return {
        data: [],
        sourceUrl,
        extractedAt,
        completeness: 0,
        warnings: ['search: no result cards found; Etsy markup may have changed'],
        done: true,
      };
    }

    const data: NormalizedListing[] = [];
    const warnings: string[] = [];
    const tallies: FieldTally[] = [];
    const seen = new Set<string>();

    cards.forEach((card, index) => {
      const scope = `search result ${index + 1}`;
      const title = readFieldRaw(card, etsySelectors.searchResult.title);
      const url = normalizeListingUrl(readFieldRaw(card, etsySelectors.searchResult.url), base);
      const externalId =
        listingExternalIdFromUrl(url) ?? attr(card, 'data-listing-id') ?? undefined;
      const price = readPrice(card, etsySelectors.searchResult.price, hint);
      const shop = readFieldRaw(card, etsySelectors.searchResult.shop);
      const shopHref = cardShopHref(card);
      const shopUrl = normalizeShopUrl(shopHref, base);
      const shopExternalId =
        shopExternalIdFromUrl(shopUrl ?? shopHref) ?? optionalText(attr(card, 'data-shop-id'));
      const image = normalizeImageUrl(readFieldRaw(card, etsySelectors.searchResult.image), base);
      const rating = cardRating(card);
      const reviewCount = cardReviewCount(card);

      warnings.push(
        ...missingFieldWarnings(scope, [
          ['title', title],
          ['url', url],
          ['external id', externalId],
          ['price', price],
          ['image', image],
          ['shop', shop],
          ['seller id', shopExternalId],
          ['rating', rating],
          ['review count', reviewCount],
        ]),
      );

      if (title === undefined || url === undefined || externalId === undefined) {
        return;
      }
      // Duplicate cards can render in more than one rail on the same page; the
      // listing id is the identity, so emit it once.
      if (seen.has(externalId)) {
        return;
      }
      seen.add(externalId);

      // Only emitted records contribute to completeness, so skipped cards can
      // never report a healthy score with no data.
      tallies.push(tally([title, url, externalId, price, image]));

      const seller =
        shopExternalId === undefined
          ? undefined
          : {
              externalId: shopExternalId,
              ...(shop === undefined ? {} : { name: shop }),
            };
      const attributes =
        shop !== undefined && shopExternalId === undefined ? { shopName: shop } : {};

      data.push({
        platform: PLATFORM,
        externalId,
        title,
        url,
        searchPosition: index + 1,
        searchResultType: isSponsoredSearchCard(card) ? 'sponsored' : 'unknown',
        rankKind: 'search_position',
        ...(price === undefined ? {} : { price }),
        ...(rating === undefined ? {} : { rating }),
        ...(reviewCount === undefined ? {} : { reviewCount }),
        ...(seller === undefined ? {} : { seller }),
        images: image === undefined ? [] : [image],
        attributes,
        source: {
          sourceUrl: sourceUrl.length > 0 ? sourceUrl : url,
          collectedAt: extractedAt,
          extractionMethod: EXTRACTION_METHOD,
        },
      });
    });

    const total = mergeTallies(tallies);
    const nextUrl = nextSearchUrl(document);
    return {
      data,
      sourceUrl,
      extractedAt,
      completeness: data.length === 0 ? 0 : completeness(total.required, total.present),
      warnings,
      // The next navigation target is adapter-owned: the content script only
      // relays it, and the background decides whether to follow it.
      ...(nextUrl === undefined ? { done: true } : { nextUrl }),
    };
  }

  searchPagination(document: Document): SearchPagination {
    const nextUrl = nextSearchUrl(document);
    return nextUrl === undefined ? { mode: 'none' } : { mode: 'next', nextUrl };
  }

  async extractListingDetail(document: Document): Promise<ExtractionResult<ListingDetail>> {
    assertReadablePage(document, 'listing');

    const extractedAt = new Date().toISOString();
    const sourceUrl = pageSourceUrl(document);
    const base = documentBase(document);
    const hint = currencyHint(document);
    const { url, externalId } = listingIdentity(document, base);
    const title = readFieldRaw(document, etsySelectors.listing.title);
    const warnings: string[] = [];

    warnings.push(
      ...missingFieldWarnings('listing', [
        ['title', title],
        ['url', url],
        ['external id', externalId],
      ]),
    );

    if (title === undefined || url === undefined || externalId === undefined) {
      return {
        data: [],
        sourceUrl,
        extractedAt,
        completeness: 0,
        warnings,
      };
    }

    const price = readPrice(document, etsySelectors.listing.price, hint);
    const description = optionalText(readFieldRaw(document, etsySelectors.listing.description));
    const images = collectImages(document, etsySelectors.listing.images.selector, base);
    const sellerElement = findFieldElement(document, etsySelectors.listing.seller);
    const sellerElementHref = attr(sellerElement, 'href');
    const sellerName = optionalText(text(sellerElement));
    const sellerUrl = normalizeShopUrl(sellerElementHref, base);
    const sellerExternalId =
      shopExternalIdFromUrl(sellerUrl) ?? shopExternalIdFromUrl(sellerElementHref);
    const seller =
      sellerExternalId === undefined
        ? undefined
        : {
            externalId: sellerExternalId,
            ...(sellerName === undefined ? {} : { name: sellerName }),
          };
    const rating = listingRating(document);
    const reviewCountRaw = readFieldRaw(document, etsySelectors.listing.reviewCount);
    const reviewCount =
      listingRatingCount(document) ??
      (reviewCountRaw === undefined ? undefined : parseCount(reviewCountRaw));
    const category = optionalText(readFieldRaw(document, etsySelectors.listing.category));

    warnings.push(
      ...missingFieldWarnings('listing', [
        ['price', price],
        ['description', description],
        ['images', images],
        ['seller', seller],
        ['rating', rating],
        ['review count', reviewCount],
        ['category', category],
      ]),
    );

    // Required identity/value fields only; optional metadata is warned about
    // but does not make a record look incomplete.
    const total = tally([title, url, externalId, price, images]);

    const detail: ListingDetail = {
      id: buildEntityId(PLATFORM, 'listing', externalId),
      platform: PLATFORM,
      externalId,
      url,
      title,
      ...(description === undefined ? {} : { description }),
      ...(price === undefined ? {} : { price: price.amount, currency: price.currency }),
      ...(seller === undefined ? {} : { seller }),
      ...(sellerExternalId === undefined
        ? {}
        : { sellerId: buildEntityId(PLATFORM, 'seller', sellerExternalId) }),
      ...(rating === undefined ? {} : { rating }),
      ...(reviewCount === undefined ? {} : { reviewCount }),
      ...(category === undefined ? {} : { category }),
      imageUrls: images,
      images,
      attributes: {},
      firstSeenAt: extractedAt,
      lastSeenAt: extractedAt,
    };

    return {
      data: [detail],
      sourceUrl: sourceUrl.length > 0 ? sourceUrl : url,
      extractedAt,
      completeness: completeness(total.required, total.present),
      warnings,
    };
  }

  async extractSellerDetail(document: Document): Promise<ExtractionResult<SellerDetail>> {
    assertReadablePage(document, 'seller');

    const extractedAt = new Date().toISOString();
    const sourceUrl = pageSourceUrl(document);
    const base = documentBase(document);
    const jsonLd = readJsonLdShop(document);

    const name = jsonLd.name ?? optionalText(readFieldRaw(document, etsySelectors.shop.name));
    const shopUrl =
      normalizeShopUrl(jsonLd.url, base) ??
      normalizeShopUrl(canonicalHref(document), base) ??
      normalizeShopUrl(document.URL, base);
    const externalId =
      shopExternalIdFromUrl(shopUrl) ?? shopExternalIdFromUrl(canonicalHref(document)) ?? name;

    const logoUrl = normalizeImageUrl(
      jsonLd.logo ?? readFieldRaw(document, { selector: etsyShopSelectors.logo, attribute: 'src' }),
      base,
    );
    const bannerUrl = normalizeImageUrl(
      jsonLd.image ??
        readFieldRaw(document, { selector: etsyShopSelectors.banner, attribute: 'src' }),
      base,
    );
    const description =
      jsonLd.description ??
      optionalText(readFieldRaw(document, { selector: etsyShopSelectors.description }));
    const location =
      jsonLd.location ??
      optionalText(readFieldRaw(document, { selector: etsyShopSelectors.location }));
    const country =
      countryFromLocation(location) ??
      optionalText(readFieldRaw(document, etsySelectors.shop.country));
    const slogan =
      jsonLd.slogan ?? optionalText(readFieldRaw(document, { selector: etsyShopSelectors.slogan }));
    const announcement = optionalText(
      readFieldRaw(document, { selector: etsyShopSelectors.announcement }),
    );

    const domRating =
      jsonLd.rating === undefined ? readRating(document, etsySelectors.shop.rating) : undefined;
    const rating = jsonLd.rating ?? domRating;
    const reviewCount = jsonLd.reviewCount ?? firstCount(document, etsyShopSelectors.reviewCount);
    const salesCount = firstCount(document, etsyShopSelectors.sales);
    const followerCount = firstCount(document, etsyShopSelectors.followers);
    const listingCountRaw = readFieldRaw(document, etsySelectors.shop.listingCount);
    const listingCount =
      (listingCountRaw === undefined ? undefined : parseCount(listingCountRaw)) ??
      listingCountFromSearch(document);
    const joined = readJoinedYear(document, extractedAt);

    // Identity is the only part that can make the record unjoinable. Optional
    // profile fields are omitted silently instead of warning on every sparse
    // shop page.
    const warnings = missingFieldWarnings('shop', [
      ['name', name],
      ['shop url', shopUrl],
      ['external id', externalId],
    ]);

    if (externalId === undefined) {
      return { data: [], sourceUrl, extractedAt, completeness: 0, warnings };
    }

    const metadata: JsonObject = {
      ...(joined.label === undefined ? {} : { joinedLabel: joined.label }),
      ...(rating === undefined
        ? {}
        : { ratingSource: jsonLd.rating === undefined ? 'dom' : 'json-ld' }),
      ...(slogan === undefined ? {} : { slogan }),
    };

    const total = tally([name, externalId, shopUrl]);
    const detail: SellerDetail = {
      id: buildEntityId(PLATFORM, 'seller', externalId),
      platform: PLATFORM,
      externalId,
      ...(name === undefined ? {} : { name }),
      ...(country === undefined ? {} : { country }),
      ...(shopUrl === undefined ? {} : { shopUrl }),
      ...(logoUrl === undefined ? {} : { logoUrl }),
      ...(bannerUrl === undefined ? {} : { bannerUrl }),
      ...(description === undefined ? {} : { description }),
      ...(announcement === undefined ? {} : { announcement }),
      ...(location === undefined ? {} : { location }),
      ...(salesCount === undefined ? {} : { salesCount }),
      ...(reviewCount === undefined ? {} : { reviewCount }),
      ...(rating === undefined ? {} : { rating }),
      ...(followerCount === undefined ? {} : { followerCount }),
      ...(listingCount === undefined ? {} : { listingCount }),
      ...(joined.year === undefined ? {} : { joinedYear: joined.year }),
      profileUpdatedAt: extractedAt,
      metadata,
    };

    return {
      data: [detail],
      sourceUrl: sourceUrl.length > 0 ? sourceUrl : (shopUrl ?? ''),
      extractedAt,
      completeness: completeness(total.required, total.present),
      warnings,
    };
  }

  async extractReviews(document: Document): Promise<ExtractionResult<NormalizedReview>> {
    assertReadablePage(document, 'reviews');

    await waitForReviewContent(document);

    try {
      await preferRecentReviews(document);
    } catch {
      // Ordering is a preference; extraction must still return the visible page.
    }

    const extractedAt = new Date().toISOString();
    const sourceUrl = pageSourceUrl(document);
    const base = documentBase(document);
    const listing = listingIdentity(document, base);
    const items = queryAllPriority(document, etsySelectors.reviews.item);

    if (listing.externalId === undefined) {
      return {
        data: [],
        sourceUrl,
        extractedAt,
        completeness: 0,
        warnings: ['reviews: cannot determine the listing id for these reviews'],
      };
    }

    if (items.length === 0) {
      // A listing with no reviews is a valid empty result. Without this guard
      // the generic markup-drift warning would make a legitimate zero-review
      // listing look like a failed extraction.
      if (hasNoReviews(document)) {
        return { data: [], sourceUrl, extractedAt, completeness: 0, warnings: [] };
      }
      return {
        data: [],
        sourceUrl,
        extractedAt,
        completeness: 0,
        warnings: ['reviews: no review cards found; Etsy markup may have changed'],
      };
    }

    const data: NormalizedReview[] = [];
    const warnings: string[] = [];
    const tallies: FieldTally[] = [];

    items.forEach((item, index) => {
      const scope = `review ${index + 1}`;
      const rating = reviewRating(item);
      const content = optionalText(readFieldRaw(item, etsySelectors.reviews.content));
      const author = optionalText(readFieldRaw(item, etsySelectors.reviews.author));
      const createdAt = parseIsoDate(reviewDate(item, author));
      const externalId = reviewExternalId(item, author, createdAt, content);

      warnings.push(
        ...missingFieldWarnings(scope, [
          ['rating', rating],
          ['content', content],
          ['date', createdAt],
          ['review id', externalId],
        ]),
      );

      if (
        rating === undefined ||
        content === undefined ||
        createdAt === undefined ||
        externalId === undefined
      ) {
        return;
      }

      // Tally only emitted records, including the identity fields that make the
      // record joinable to its listing.
      tallies.push(tally([rating, content, createdAt, externalId, listing.externalId]));

      data.push({
        id: buildEntityId(PLATFORM, 'review', externalId),
        // `listingId` is Etsy's external listing id (same value as
        // `ListingDetail.externalId`), so the data pipeline can match it to
        // `PipelineRawReview.listingExternalId`; it is not the synthetic
        // `etsy-listing-…` entity id.
        listingId: listing.externalId as string,
        externalId,
        rating,
        content,
        createdAt,
        collectedAt: extractedAt,
      });
    });

    const total = mergeTallies(tallies);
    return {
      data,
      sourceUrl,
      extractedAt,
      completeness: data.length === 0 ? 0 : completeness(total.required, total.present),
      warnings,
    };
  }
}

/** Adapter instance registered by the extension's built-in registry. */
export const etsyAdapter: PlatformAdapter = new EtsyAdapter();
