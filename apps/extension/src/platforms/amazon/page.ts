import type {
  JsonObject,
  ListingDetail,
  NormalizedListing,
  NormalizedReview,
  SellerDetail,
} from '@openscout/contracts';
import { AppError, canonicalizeUrl } from '@openscout/shared';

import { completeness, mergeTallies, tally, type FieldTally } from '../../runtime/kit/dom/index.ts';
import {
  absoluteUrl,
  attr,
  parseCount,
  queryAllPriority,
  queryFirst,
  text,
} from '../../runtime/kit/dom/index.ts';
import {
  buildEntityId,
  parsePrice,
  stableHash,
  type ParsedPrice,
} from '../../runtime/kit/dom/index.ts';
import type {
  ExtractionResult,
  PageBlock,
  PageContext,
  PageType,
  PlatformAdapter,
  SearchPagination,
} from '@openscout/contracts';
import { AMAZON_SELECTORS } from './selectors.ts';
import { extractRatingDistribution } from '../../runtime/page/rating-distribution.ts';

const PLATFORM = 'amazon';
const BASE_URL = 'https://www.amazon.com/';
const CANONICAL_BASE = 'https://www.amazon.com/dp/';
const EXTRACTION_METHOD = 'dom-selector';

/** Amazon search cards are capped well below the task engine's hard limit. */
export const AMAZON_MAX_SEARCH_ITEMS = 60;
/** Main image plus alt gallery, baked at the source instead of downstream. */
export const AMAZON_MAX_DETAIL_IMAGES = 8;
/** Feature bullets can be long; the contract accepts a bounded description. */
export const AMAZON_MAX_DESCRIPTION_LENGTH = 20_000;

const ASIN_PATTERN = /^[A-Za-z0-9]{10}$/;
const LISTING_PATH_PATTERN = /\/(?:dp|gp\/product|gp\/aw\/d)\/([A-Za-z0-9]{10})(?:\/|$)/i;
const REVIEW_PATH_PATTERN = /\/(?:product-reviews|customer-reviews)(?:\/|$)/i;
const REVIEW_ASIN_PATTERN = /\/(?:product-reviews|customer-reviews)\/([A-Za-z0-9]{10})(?:\/|$)/i;
const LOCALE_PREFIX_PATTERN = /^\/-\/[a-z]{2}(?:[_-][a-z]{2})?\//i;
const SHORT_LOCALE_PREFIX_PATTERN = /^\/[a-z]{2}(?:-[a-z]{2})?\/(?=(?:s|dp|gp)(?:\/|$))/i;

export const AMAZON_URL_PATTERN = 'https://www.amazon.com/*';

/**
 * Mirror of the connector capability matrix, kept in the adapter for parity.
 * Review extraction requires a signed-in Amazon session.
 */
export interface AmazonCapabilities {
  searchProducts: boolean;
  getProductDetail: boolean;
  getSellerDetail: boolean;
  getReviews: boolean;
  getSearchMetrics: boolean;
  getSalesMetrics: boolean;
}

export const AMAZON_CAPABILITIES = {
  searchProducts: true,
  getProductDetail: true,
  getSellerDetail: true,
  getReviews: true,
  getSearchMetrics: false,
  getSalesMetrics: false,
} as const satisfies AmazonCapabilities;

export type AmazonBlockReason =
  | 'captcha'
  | 'access_denied'
  | 'challenge'
  | 'rate_limited'
  | 'login_required';

export interface AmazonPageContext extends PageContext {
  /** Present when the page is an anti-bot or access-denied interstitial. */
  blockedReason?: AmazonBlockReason;
}

function isAmazonHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === 'amazon.com' || host === 'www.amazon.com';
}

function pageTypeFromDocument(document: Document): PageType {
  if (queryFirst(document, AMAZON_SELECTORS.seller.root) !== null) {
    return 'seller';
  }
  if (
    queryFirst(document, AMAZON_SELECTORS.search.container) !== null ||
    queryAllPriority(document, AMAZON_SELECTORS.search.resultCard).length > 0
  ) {
    return 'search';
  }
  if (
    queryFirst(document, AMAZON_SELECTORS.listing.title) !== null &&
    queryFirst(document, AMAZON_SELECTORS.listing.asin) !== null
  ) {
    return 'listing';
  }
  if (
    queryFirst(document, AMAZON_SELECTORS.reviews.container) !== null ||
    queryAllPriority(document, AMAZON_SELECTORS.reviews.item).length > 0
  ) {
    return 'reviews';
  }
  return 'unknown';
}

function stripLocalePrefix(path: string): string {
  return path.replace(LOCALE_PREFIX_PATTERN, '/').replace(SHORT_LOCALE_PREFIX_PATTERN, '/');
}

/**
 * Classifies an Amazon URL without reading the page.
 *
 * v1 supports `amazon.com` and `www.amazon.com` only. Search, product detail,
 * seller storefront and customer-review pages are collected; ccTLDs stay
 * `unknown` so no collect task targets a page type the adapter cannot read.
 */
export function detectAmazonPageType(url: string, document?: Document): PageType {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'unknown';
  }

  if (!isAmazonHost(parsed.hostname)) {
    return 'unknown';
  }

  const path = parsed.pathname;
  // Dedicated review pages share the ASIN identity with their listing, but
  // have their own DOM and must never be extracted as search or detail.
  if (REVIEW_PATH_PATTERN.test(path)) {
    return 'reviews';
  }
  const normalized = stripLocalePrefix(path);
  // Seller storefronts: /sp?seller=<id>, /seller/<id> and /stores/<name>/... .
  // They share no DOM with search or product detail, so classify before the
  // generic paths but after dedicated review pages.
  if (/^\/(?:sp|stores|seller)(?:\/|$)/i.test(normalized)) {
    return 'seller';
  }

  if (LISTING_PATH_PATTERN.test(path)) {
    return 'listing';
  }

  if (/^\/s\/?$/i.test(normalized)) {
    return 'search';
  }

  if (document !== undefined) {
    return pageTypeFromDocument(document);
  }
  return 'unknown';
}

const CAPTCHA_TEXT =
  /enter the characters you see below|type the characters you see in this image|robot check|verify (?:that )?you are (?:a )?human|are you a robot/i;
const CHALLENGE_TEXT = /just a moment|checking your browser/i;
const AUTOMATED_ACCESS_TEXT =
  /to discuss automated access to amazon data|api-services-support@amazon\.com/i;
const RATE_LIMIT_TEXT = /too many requests|service unavailable|rate limit/i;
const ACCESS_DENIED_TEXT =
  /access denied|403 forbidden|request blocked|sorry! something went wrong/i;
const LOGIN_TEXT =
  /sign in to continue|log in to continue|please (sign|log) in|you (must|need to) (sign|log) in|login required/i;

/**
 * Page-level text only.
 *
 * Amazon product/recommendation cards use `h2` for titles, so a legitimate
 * "Are You a Robot? Book" must never contribute to block matching. Block text
 * is read from the document title, a direct page-level `h1`, and explicit
 * captcha/error containers only. Broad wrappers such as `#g` are deliberately
 * excluded because they include descendant product titles.
 */
const BLOCK_TEXT_CONTAINERS =
  '#captcha-container, form[action*="/errors/validateCaptcha"], .a-alert-error, [data-testid*="error"], [data-page="error"]';

function hasCollectableContent(document: Document): boolean {
  return (
    queryFirst(document, AMAZON_SELECTORS.seller.root) !== null ||
    queryAllPriority(document, AMAZON_SELECTORS.search.resultCard).length > 0 ||
    (queryFirst(document, AMAZON_SELECTORS.listing.title) !== null &&
      queryFirst(document, AMAZON_SELECTORS.listing.asin) !== null) ||
    queryFirst(document, AMAZON_SELECTORS.reviews.container) !== null ||
    queryAllPriority(document, AMAZON_SELECTORS.reviews.item).length > 0
  );
}

const CARD_TEXT_SELECTOR =
  '[data-asin], [data-component-type*="s-search-result"], [data-component-type*="sp-"], [class*="card"], [data-testid*="card"]';

function pageLevelBlockText(document: Document): string {
  const parts: string[] = [document.title ?? ''];
  for (const heading of document.querySelectorAll('h1')) {
    // Recommendation/product cards can contain an h1 too; only a page-level
    // heading is a block signal.
    if (heading.closest(CARD_TEXT_SELECTOR) !== null) {
      continue;
    }
    parts.push(text(heading));
  }
  for (const container of queryAllPriority(document, BLOCK_TEXT_CONTAINERS)) {
    const value = cleanContainerText(container);
    if (value !== undefined) {
      parts.push(value);
    }
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim().slice(0, 20_000);
}

function pathBlockReason(document: Document): AmazonBlockReason | undefined {
  let path: string;
  try {
    path = new URL(document.URL).pathname.toLowerCase();
  } catch {
    return undefined;
  }
  // Amazon sends signed-out review-page requests to /ap/signin and some
  // account flows to /gp/sign-in. Treat those as a typed login wall instead of
  // an unknown page so the UI can say "sign in required".
  if (path.includes('/ap/signin') || path.startsWith('/gp/sign-in')) {
    return 'login_required';
  }
  if (path.includes('/errors/validatecaptcha')) {
    return 'captcha';
  }
  if (path === '/sorry' || path.startsWith('/gp/error') || path.includes('/errors/')) {
    return 'access_denied';
  }
  return undefined;
}

/**
 * Classifies a captcha, sign-in, automated-access or rate-limit page.
 *
 * Amazon sometimes serves a challenge page with HTTP 200, so the DOM and title
 * are checked as well as the URL. Text matching is restricted to page-level
 * copy and skipped entirely when the page has collectable content; a product
 * titled "Access Denied" or "Are You a Robot? Book" must extract normally.
 * The sign-in form markers are checked only after that collectable-content
 * guard, so a signed-in product page with a hidden account input cannot be
 * mistaken for a login wall.
 */
export function detectAmazonBlockReason(document: Document): AmazonBlockReason | undefined {
  const byPath = pathBlockReason(document);
  if (byPath !== undefined) {
    return byPath;
  }

  // Strong captcha controls are unambiguous even if a stray result shell
  // remained rendered. Text matching is the part that must not see product
  // titles, so it is gated on the absence of collectable content below.
  if (queryFirst(document, AMAZON_SELECTORS.block.captcha) !== null) {
    return 'captcha';
  }

  if (hasCollectableContent(document)) {
    return undefined;
  }

  if (queryFirst(document, AMAZON_SELECTORS.block.login) !== null) {
    return 'login_required';
  }

  const pageText = pageLevelBlockText(document);
  if (LOGIN_TEXT.test(pageText)) {
    return 'login_required';
  }
  if (CHALLENGE_TEXT.test(pageText)) {
    return 'challenge';
  }
  if (CAPTCHA_TEXT.test(pageText)) {
    return 'captcha';
  }
  if (AUTOMATED_ACCESS_TEXT.test(pageText)) {
    return 'access_denied';
  }
  if (RATE_LIMIT_TEXT.test(pageText)) {
    return 'rate_limited';
  }
  if (ACCESS_DENIED_TEXT.test(pageText)) {
    return 'access_denied';
  }

  return queryFirst(document, AMAZON_SELECTORS.block.forbidden) === null
    ? undefined
    : 'access_denied';
}

const BLOCK_CODES: Readonly<Record<AmazonBlockReason, PageBlock['code']>> = {
  captcha: 'CAPTCHA',
  challenge: 'CAPTCHA',
  access_denied: 'FORBIDDEN',
  rate_limited: 'RATE_LIMITED',
  login_required: 'BLOCKED',
};

const BLOCK_REASONS: Readonly<Record<AmazonBlockReason, PageBlock['reason']>> = {
  captcha: 'captcha',
  challenge: 'challenge',
  access_denied: 'access_denied',
  rate_limited: 'rate_limited',
  // The shared page-block reason union has no login variant; the BLOCKED code
  // still tells pacing/UI that this needs a human, while the adapter-specific
  // `blockedReason` retains `login_required`.
  login_required: 'access_denied',
};

const BLOCK_MESSAGES: Readonly<Record<AmazonBlockReason, string>> = {
  captcha: 'Amazon requires human verification before it can be extracted',
  challenge: 'Amazon is checking the browser before it can be extracted',
  access_denied: 'Amazon blocked access to the page',
  rate_limited: 'Amazon is rate limiting the request',
  login_required: 'Amazon sign-in is required before this page can be collected',
};

/** Structured block info shared by detection, extraction and the probe. */
export function amazonBlockInfo(reason: AmazonBlockReason): PageBlock {
  return {
    code: BLOCK_CODES[reason],
    reason: BLOCK_REASONS[reason],
    message: BLOCK_MESSAGES[reason],
  };
}

function detectPage(url: string, document: Document): AmazonPageContext {
  const detectedAt = new Date().toISOString();

  // A block page has no page type, so the host must be proven before block
  // detection. Otherwise an Amazon-shaped captcha on another marketplace would
  // be claimed by this adapter.
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { platform: PLATFORM, url, pageType: 'unknown', detectedAt };
  }
  if (!isAmazonHost(parsed.hostname)) {
    return { platform: PLATFORM, url, pageType: 'unknown', detectedAt };
  }

  const blockedReason = detectAmazonBlockReason(document);
  if (blockedReason !== undefined) {
    return {
      platform: PLATFORM,
      url,
      pageType: 'unknown',
      detectedAt,
      blockedReason,
      blocked: amazonBlockInfo(blockedReason),
    };
  }

  return {
    platform: PLATFORM,
    url,
    pageType: detectAmazonPageType(url, document),
    detectedAt,
  };
}

/**
 * Extraction-time gate. Blocked pages fail non-retryably: retrying the same
 * page only makes Amazon's challenge more likely, and the extension never
 * solves it or logs in on the user's behalf.
 */
function assertReadablePage(document: Document, pageType: PageType): void {
  const reason = detectAmazonBlockReason(document);
  if (reason === undefined) {
    return;
  }

  const block = amazonBlockInfo(reason);
  throw new AppError(block.code, block.message, {
    retryable: false,
    context: { platform: PLATFORM, pageType, reason },
  });
}

/**
 * The content script only matches www.amazon.com, but the probe (and any
 * direct caller) can end up on a regional redirect. Extracting a ccTLD render
 * with amazon.com canonical URLs would silently mislabel products, so an
 * unsupported host fails instead.
 */
function assertSupportedAmazonHost(document: Document): void {
  let hostname: string;
  try {
    hostname = new URL(document.URL).hostname;
  } catch {
    hostname = '';
  }
  if (isAmazonHost(hostname)) {
    return;
  }
  throw new AppError(
    'EXTRACTION_FAILED',
    `Amazon v1 only supports amazon.com pages (got ${hostname || 'unknown host'})`,
    {
      retryable: false,
      context: { platform: PLATFORM, reason: 'unsupported_host' },
    },
  );
}

function amazonPageUrl(document: Document): string | undefined {
  try {
    const url = new URL(document.URL);
    if (url.protocol !== 'https:' || !isAmazonHost(url.hostname)) {
      return undefined;
    }
    return canonicalizeUrl(url.toString());
  } catch {
    return undefined;
  }
}

function nextSearchUrl(document: Document): string | undefined {
  const raw = attr(queryFirst(document, AMAZON_SELECTORS.search.nextPage), 'href');
  const resolved = absoluteUrl(raw, document.baseURI || BASE_URL);
  if (resolved === undefined) {
    return undefined;
  }

  try {
    const url = new URL(resolved);
    if (url.protocol !== 'https:' || !isAmazonHost(url.hostname)) {
      return undefined;
    }
    return url.toString();
  } catch {
    return undefined;
  }
}

/**
 * Resolves the dedicated review document for a listing page.
 *
 * The desktop starts a review task from the listing's own URL because every
 * platform reaches reviews differently. Amazon is the platform that needs a
 * second navigation: the detail page is not the authoritative review list.
 * `sortBy=recent` asks Amazon for the newest reviews first, which is what the
 * 100-review sample budget needs.
 */
function reviewDocumentUrl(document: Document): string | undefined {
  let current: URL;
  try {
    current = new URL(document.URL);
  } catch {
    return undefined;
  }
  if (!isAmazonHost(current.hostname) || REVIEW_PATH_PATTERN.test(current.pathname)) {
    return undefined;
  }

  const asin = readAsin(document) ?? readReviewAsin(document);
  if (asin === undefined) {
    return undefined;
  }
  const target = new URL(`/product-reviews/${asin}`, BASE_URL);
  target.searchParams.set('sortBy', 'recent');
  return target.toString();
}

/**
 * Resolves the next review page inside the supported Amazon host.
 *
 * The real 2022 reviews page renders the next link in
 * `#cm_cr-pagination_bar li.a-last a`; newer pages moved the same anchor under
 * `[data-hook="cr-pagination"]`. An off-host or self-referential link is
 * dropped so a reviews task cannot wander off Amazon or loop forever.
 */
function nextReviewUrl(document: Document): string | undefined {
  const raw = attr(queryFirst(document, AMAZON_SELECTORS.reviews.nextPage), 'href');
  const resolved = absoluteUrl(raw, document.baseURI || BASE_URL);
  if (resolved === undefined) {
    return undefined;
  }

  try {
    const url = new URL(resolved);
    if (url.protocol !== 'https:' || !isAmazonHost(url.hostname)) {
      return undefined;
    }
    if (canonicalizeUrl(url.toString()) === canonicalizeUrl(document.URL)) {
      return undefined;
    }
    return url.toString();
  } catch {
    return undefined;
  }
}

const CURRENCY_CODES = new Set([
  'USD',
  'EUR',
  'GBP',
  'JPY',
  'CNY',
  'CAD',
  'AUD',
  'NZD',
  'INR',
  'BRL',
  'MXN',
  'KRW',
  'SEK',
  'NOK',
  'DKK',
  'CHF',
  'PLN',
  'SGD',
  'HKD',
  'TWD',
  'TRY',
  'ZAR',
]);

const SYMBOL_CURRENCIES: ReadonlyArray<readonly [string, string]> = [
  ['US$', 'USD'],
  ['CA$', 'CAD'],
  ['C$', 'CAD'],
  ['A$', 'AUD'],
  ['AU$', 'AUD'],
  ['NZ$', 'NZD'],
  ['R$', 'BRL'],
  ['MX$', 'MXN'],
  ['HK$', 'HKD'],
  ['S$', 'SGD'],
  ['€', 'EUR'],
  ['£', 'GBP'],
  ['¥', 'JPY'],
  ['￥', 'CNY'],
  ['₹', 'INR'],
  ['₩', 'KRW'],
  ['₽', 'RUB'],
  ['₺', 'TRY'],
  ['$', 'USD'],
];

const CURRENCY_TOKEN_PATTERN =
  /US\$|CA\$|C\$|A\$|AU\$|NZ\$|R\$|MX\$|HK\$|S\$|[€£¥￥₹₩₽₺$]|\b[A-Z]{3}\b/g;

function currencyFromCode(value: string): string | undefined {
  const upper = value.toUpperCase();
  for (const code of CURRENCY_CODES) {
    if (new RegExp(`(^|[^A-Z])${code}([^A-Z]|$)`).test(upper)) {
      return code;
    }
  }
  return undefined;
}

function currencyFromSymbol(value: string): string | undefined {
  for (const [symbol, currency] of SYMBOL_CURRENCIES) {
    if (value.includes(symbol)) {
      return currency;
    }
  }
  return undefined;
}

function currencyHint(value: string | undefined): string | undefined {
  const normalized = value?.trim().toUpperCase();
  return normalized !== undefined && CURRENCY_CODES.has(normalized) ? normalized : undefined;
}

/** `JPY5,659` carries no space; insert one so the shared parser sees the code. */
function normalizeCurrencySpacing(value: string): string {
  return value.replace(/([A-Za-z]{3})(?=\d)/g, '$1 ');
}

/**
 * Locale-safe Amazon price parser.
 *
 * Priority: explicit ISO code in the text, then the page's currency hint
 * (`input#currencyOfPreference`), then the symbol. The symbol is last because
 * `￥` and `$` are ambiguous across Amazon's delivery countries. The amount is
 * re-emitted with the resolved code and parsed by the shared parser, which
 * already understands zero-decimal JPY/KRW and comma-decimal locales.
 */
export function parseAmazonPrice(raw: string, hint?: string): ParsedPrice | undefined {
  if (typeof raw !== 'string') {
    return undefined;
  }

  const value = normalizeCurrencySpacing(raw.replace(/[\u00a0\u202f]/g, ' ')).trim();
  if (value.length === 0 || value.includes('%')) {
    return undefined;
  }

  const currency = currencyFromCode(value) ?? currencyHint(hint) ?? currencyFromSymbol(value);
  if (currency === undefined) {
    return undefined;
  }

  const amountText = value.replace(CURRENCY_TOKEN_PATTERN, ' ').replace(/\s+/g, ' ').trim();
  if (!/\d/.test(amountText)) {
    return undefined;
  }

  return parsePrice(`${currency} ${amountText}`, currency);
}

const RATING_CONTEXT =
  /([0-5](?:[.,]\d)?)\s*(?:out\s+of\s*(?:5|five)(?:\s*stars?)?|stars?|颗星|星)/i;
const EXACT_RATING = /^([0-5](?:[.,]\d)?)$/;

/** Reads `4.3 out of 5 stars`, `4.3 颗星，最多 5 颗星` or a bare `4.3`. */
export function parseAmazonRating(raw: string | undefined): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const value = raw.replace(/[\u00a0\u202f]/g, ' ').trim();
  if (value.length === 0) {
    return undefined;
  }

  const match = RATING_CONTEXT.exec(value);
  const token = match?.[1] ?? EXACT_RATING.exec(value)?.[1];
  if (token === undefined) {
    return undefined;
  }

  const rating = Number(token.replace(',', '.'));
  return Number.isFinite(rating) && rating >= 0 && rating <= 5
    ? Math.round(rating * 10) / 10
    : undefined;
}

const RATING_ONLY_TEXT = /(?:out\s+of\s*5|\bstars?\b|颗星)/i;
const REVIEW_COUNT_CONTEXT = /ratings?|reviews?|评论|条评价|评分/i;

/**
 * Prefers an explicit count (`3,457 ratings`, `3,457 评论`, `(3.4K)`) and
 * refuses rating-only text such as `4.3 out of 5 stars`.
 */
export function parseAmazonReviewCount(raw: string | undefined): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const value = raw
    .replace(/[\u00a0\u202f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (value.length === 0) {
    return undefined;
  }
  if (RATING_ONLY_TEXT.test(value) && !REVIEW_COUNT_CONTEXT.test(value)) {
    return undefined;
  }
  return parseCount(value);
}

export interface AmazonReviewDate {
  createdAt: string;
  /** Country/region copied from `Reviewed in <place> on <date>` when present. */
  country?: string;
}

const REVIEW_DATE_PREFIX = /^Reviewed in (?:the )?(.+?)\s+on\s+(.+)$/i;
const MONTH_NAMES = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
] as const;
const ENGLISH_DATE = /([A-Za-z]+)\s+(\d{1,2}),\s+(\d{4})/;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const CHINESE_DATE =
  /(\d{4})年(\d{1,2})月(\d{1,2})日\s*(?:[在於于]\s*([^评評]+?)(?:评论|評論|评价|評價))?/;

function stripRegionFlag(value: string): string {
  return value
    .replace(/[\u{1F1E6}-\u{1F1FF}]{2}/gu, '')
    .replace(/\uFE0F/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function utcNoon(year: number, month: number, day: number): string | undefined {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return undefined;
  }
  const parsed = new Date(Date.UTC(year, month, day, 12, 0, 0, 0));
  // Reject impossible dates such as February 31 instead of letting them roll
  // over into March.
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month ||
    parsed.getUTCDate() !== day
  ) {
    return undefined;
  }
  return parsed.toISOString();
}

function countryOrUndefined(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const cleaned = stripRegionFlag(value);
  return cleaned.length === 0 ? undefined : cleaned;
}

/**
 * Parses Amazon's review date line.
 *
 * English lines look like `Reviewed in the United States 🇺🇸 on December 13,
 * 2022` or a bare `December 13, 2022`. Chinese pages render
 * `2022年12月13日在美国评论` without the "Reviewed in" prefix. Both are
 * normalized to UTC noon so results do not depend on the machine timezone.
 * ISO date-only values are accepted too; a missing or impossible date is never
 * invented.
 */
export function parseAmazonReviewDate(raw: string | undefined): AmazonReviewDate | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const value = raw
    .replace(/[\u00a0\u202f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (value.length === 0) {
    return undefined;
  }

  const prefixed = REVIEW_DATE_PREFIX.exec(value);
  const dateText = (prefixed?.[2] ?? value).trim();
  // The English "Reviewed in" prefix is the strongest country signal. The
  // Chinese suffix (`在美国评论`) is used when that prefix is absent.
  const prefixedCountry = countryOrUndefined(prefixed?.[1]);

  const chinese = CHINESE_DATE.exec(dateText);
  if (chinese !== null) {
    const createdAt = utcNoon(Number(chinese[1]), Number(chinese[2]) - 1, Number(chinese[3]));
    if (createdAt === undefined) {
      return undefined;
    }
    const country = prefixedCountry ?? countryOrUndefined(chinese[4]);
    return { createdAt, ...(country === undefined ? {} : { country }) };
  }

  const english = ENGLISH_DATE.exec(dateText);
  if (english !== null) {
    const month = MONTH_NAMES.indexOf(
      (english[1] ?? '').toLowerCase() as (typeof MONTH_NAMES)[number],
    );
    if (month === -1) {
      return undefined;
    }
    const createdAt = utcNoon(Number(english[3]), month, Number(english[2]));
    if (createdAt === undefined) {
      return undefined;
    }
    return {
      createdAt,
      ...(prefixedCountry === undefined ? {} : { country: prefixedCountry }),
    };
  }

  const iso = ISO_DATE.exec(dateText);
  if (iso !== null) {
    const createdAt = utcNoon(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
    if (createdAt === undefined) {
      return undefined;
    }
    return {
      createdAt,
      ...(prefixedCountry === undefined ? {} : { country: prefixedCountry }),
    };
  }

  const timestamp = Date.parse(dateText);
  if (Number.isNaN(timestamp)) {
    return undefined;
  }
  return {
    createdAt: new Date(timestamp).toISOString(),
    ...(prefixedCountry === undefined ? {} : { country: prefixedCountry }),
  };
}

function readTextElement(root: ParentNode, selector: string): string | undefined {
  const value = text(queryFirst(root, selector));
  return value.length > 0 ? value : undefined;
}

const STAR_CLASS_PATTERN = /\ba-star-([1-5])(?:-([05]))?\b/;

/**
 * Locale-independent rating fallback.
 *
 * Amazon renders the same star widget in every locale; the visible copy may be
 * Chinese, Japanese or absent from the captured DOM. The stable class carries
 * the score (`a-star-4`, `a-star-4-5` for a half star), so it is used only
 * when the aria/title/text candidates cannot be parsed.
 */
function ratingFromStarClass(element: Element): number | undefined {
  const candidates: Array<Element | null | undefined> = [
    element,
    element.querySelector('i[class*="a-star-"], .a-icon-star[class*="a-star-"]'),
  ];
  for (const candidate of candidates) {
    const className = candidate?.getAttribute('class') ?? '';
    const match = STAR_CLASS_PATTERN.exec(className);
    if (match === null) {
      continue;
    }
    const base = Number(match[1]);
    if (!Number.isFinite(base)) {
      continue;
    }
    const rating = match[2] === '5' ? base + 0.5 : base;
    if (rating >= 0 && rating <= 5) {
      return Math.round(rating * 10) / 10;
    }
  }
  return undefined;
}

function readRating(root: ParentNode, selector: string): number | undefined {
  for (const element of queryAllPriority(root, selector)) {
    const candidates = [
      attr(element, 'aria-label'),
      attr(element, 'title'),
      text(element.querySelector('.a-icon-alt') ?? element),
      text(element),
    ];
    for (const candidate of candidates) {
      const rating = parseAmazonRating(candidate);
      if (rating !== undefined) {
        return rating;
      }
    }
    const classRating = ratingFromStarClass(element);
    if (classRating !== undefined) {
      return classRating;
    }
  }
  return undefined;
}

function readReviewCount(root: ParentNode, selector: string): number | undefined {
  for (const element of queryAllPriority(root, selector)) {
    for (const candidate of [attr(element, 'aria-label'), text(element)]) {
      const count = parseAmazonReviewCount(candidate);
      if (count !== undefined) {
        return count;
      }
    }
  }
  return undefined;
}

const LIST_PRICE_SELECTOR = '.a-text-price, .basisPrice, [data-a-color="secondary"]';

/**
 * Reads the current price, skipping list/strikethrough prices.
 *
 * A declared selector may point at `.a-price`, its `.a-offscreen` child or a
 * bare text node. The hidden `aria-hidden` copy inside `.a-price` duplicates
 * the digits, so each candidate element is parsed before the container
 * fallback assembles symbol + whole + fraction.
 */
function readPrice(
  root: ParentNode,
  selector: string,
  hint: string | undefined,
): ParsedPrice | undefined {
  for (const element of queryAllPriority(root, selector)) {
    if (element.closest(LIST_PRICE_SELECTOR) !== null) {
      continue;
    }

    const direct = text(element);
    if (direct.length > 0) {
      const parsed = parseAmazonPrice(direct, hint);
      if (parsed !== undefined) {
        return parsed;
      }
    }

    const container = element.matches('.a-price') ? element : element.closest('.a-price');
    if (container === null) {
      continue;
    }

    const offscreen = text(container.querySelector('.a-offscreen'));
    if (offscreen.length > 0) {
      const parsed = parseAmazonPrice(offscreen, hint);
      if (parsed !== undefined) {
        return parsed;
      }
      // An offscreen range ("$12.99 - $24.99") or promo must not be replaced
      // by the container's first whole/fraction pair; that would silently pick
      // one end of the range.
      continue;
    }

    const symbol = text(container.querySelector(AMAZON_SELECTORS.listing.priceSymbol));
    const whole = text(container.querySelector(AMAZON_SELECTORS.listing.priceWhole));
    const fraction = text(container.querySelector(AMAZON_SELECTORS.listing.priceFraction));
    if (whole.length > 0) {
      const amount = whole.endsWith('.') ? `${whole}${fraction}` : `${whole}.${fraction}`;
      const parsed = parseAmazonPrice(`${symbol} ${amount}`, hint);
      if (parsed !== undefined) {
        return parsed;
      }
    }
  }
  return undefined;
}

function imageUrl(raw: string | undefined, base: string): string | undefined {
  const resolved = absoluteUrl(raw, base);
  if (resolved === undefined) {
    return undefined;
  }
  try {
    const url = new URL(resolved);
    if (url.protocol !== 'https:') {
      return undefined;
    }
    url.hash = '';
    return url.toString();
  } catch {
    return undefined;
  }
}

function readImage(element: Element | null | undefined, base: string): string | undefined {
  if (element === null || element === undefined) {
    return undefined;
  }
  return (
    imageUrl(attr(element, 'data-old-hires'), base) ??
    imageUrl(attr(element, 'data-src'), base) ??
    imageUrl(attr(element, 'src'), base)
  );
}

function collectListingImages(document: Document, base: string): string[] {
  const images: string[] = [];
  const seen = new Set<string>();

  const add = (value: string | undefined): void => {
    if (value === undefined || seen.has(value) || images.length >= AMAZON_MAX_DETAIL_IMAGES) {
      return;
    }
    seen.add(value);
    images.push(value);
  };

  add(readImage(queryFirst(document, AMAZON_SELECTORS.listing.images), base));
  for (const element of queryAllPriority(document, AMAZON_SELECTORS.listing.altImages)) {
    add(readImage(element, base));
    if (images.length >= AMAZON_MAX_DETAIL_IMAGES) {
      break;
    }
  }
  return images;
}

function cleanContainerText(element: Element | null | undefined): string | undefined {
  if (element === null || element === undefined) {
    return undefined;
  }
  const clone = element.cloneNode(true) as Element;
  for (const nested of clone.querySelectorAll('script, style, noscript')) {
    nested.remove();
  }
  const value = text(clone);
  return value.length > 0 ? value : undefined;
}

function featureBullets(document: Document): string | undefined {
  const bullets = queryAllPriority(document, '#feature-bullets li')
    .map((element) => text(element))
    .filter((value) => value.length > 0);
  if (bullets.length > 0) {
    return bullets.join('\n');
  }
  return cleanContainerText(queryFirst(document, '#productDescription'));
}

function categoryText(document: Document): string | undefined {
  const crumbs = queryAllPriority(document, AMAZON_SELECTORS.listing.category)
    .map((element) => text(element))
    .filter((value) => value.length > 0);
  if (crumbs.length > 0) {
    return crumbs.join(' > ');
  }
  return cleanContainerText(queryFirst(document, AMAZON_SELECTORS.listing.categoryFallback));
}

function sellerIdFromHref(href: string | undefined): string | undefined {
  if (href === undefined) {
    return undefined;
  }
  try {
    const url = new URL(href, BASE_URL);
    const fromQuery =
      url.searchParams.get('seller') ??
      url.searchParams.get('sellerID') ??
      url.searchParams.get('sellerId') ??
      url.searchParams.get('me') ??
      undefined;
    if (fromQuery !== undefined && /^[\w-]+$/.test(fromQuery.trim())) {
      return fromQuery.trim();
    }
    const fromPath = url.pathname.match(/\/(?:seller|sp\/seller)\/([\w-]+)/i)?.[1];
    return fromPath !== undefined && fromPath.length > 0 ? fromPath : undefined;
  } catch {
    return undefined;
  }
}

function readAsin(document: Document): string | undefined {
  for (const element of queryAllPriority(document, AMAZON_SELECTORS.listing.asin)) {
    const value = attr(element, 'value');
    if (value !== undefined && ASIN_PATTERN.test(value)) {
      return value.toUpperCase();
    }
  }

  try {
    const match = new URL(document.URL).pathname.match(LISTING_PATH_PATTERN);
    const value = match?.[1];
    return value !== undefined && ASIN_PATTERN.test(value) ? value.toUpperCase() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Resolves the review page's listing ASIN without ever using the page URL as
 * an id.
 *
 * Priority: review path ASIN, explicit `asin` query parameter (Amazon review
 * permalinks carry it), a data-asin marker on a card/container, then the
 * product link's `/dp/<ASIN>` path. `listingId` must stay a real ASIN so the
 * pipeline can join reviews to the listing row written by the detail task.
 */
function readReviewAsin(document: Document): string | undefined {
  try {
    const url = new URL(document.URL);
    if (isAmazonHost(url.hostname)) {
      const fromPath = url.pathname.match(REVIEW_ASIN_PATTERN)?.[1];
      if (fromPath !== undefined && ASIN_PATTERN.test(fromPath)) {
        return fromPath.toUpperCase();
      }
      const fromQuery = url.searchParams.get('asin') ?? url.searchParams.get('ASIN') ?? undefined;
      if (fromQuery !== undefined && ASIN_PATTERN.test(fromQuery)) {
        return fromQuery.toUpperCase();
      }
    }
  } catch {
    // A malformed document URL falls through to the rendered markers.
  }

  for (const card of queryAllPriority(document, AMAZON_SELECTORS.reviews.item)) {
    const value = attr(card, 'data-asin');
    if (value !== undefined && ASIN_PATTERN.test(value)) {
      return value.toUpperCase();
    }
  }

  for (const link of queryAllPriority(document, AMAZON_SELECTORS.reviews.productLink)) {
    const href = attr(link, 'href');
    const fromHref = href?.match(LISTING_PATH_PATTERN)?.[1];
    if (fromHref !== undefined && ASIN_PATTERN.test(fromHref)) {
      return fromHref.toUpperCase();
    }
  }

  return undefined;
}

function currencyOfPreference(document: Document): string | undefined {
  return currencyHint(attr(queryFirst(document, AMAZON_SELECTORS.listing.currency), 'value'));
}

/** A hidden ancestor means the badge is not a positive signal. */
function hasVisiblePrimeBadge(document: Document): boolean {
  for (const element of queryAllPriority(document, AMAZON_SELECTORS.listing.prime)) {
    if (element.closest('.aok-hidden, [hidden]') === null) {
      return true;
    }
  }
  return false;
}

function isSponsored(card: Element): boolean {
  return (
    card.matches(AMAZON_SELECTORS.search.sponsored) ||
    queryFirst(card, AMAZON_SELECTORS.search.sponsored) !== null
  );
}

function missingFieldWarnings(
  scope: string,
  fields: ReadonlyArray<readonly [string, unknown]>,
): string[] {
  return fields
    .filter(([, value]) => value === undefined || (Array.isArray(value) && value.length === 0))
    .map(([name]) => `${scope}: missing ${name}`);
}

interface BuiltListing {
  listing?: NormalizedListing;
  checks: boolean[];
}

function buildSearchListing(
  card: Element,
  index: number,
  sourceUrl: string,
  warnings: string[],
): BuiltListing {
  const scope = `search result ${index + 1}`;
  const searchResultType = isSponsored(card) ? 'sponsored' : 'unknown';
  const rawAsin = attr(card, 'data-asin');
  const asin =
    rawAsin !== undefined && ASIN_PATTERN.test(rawAsin) ? rawAsin.toUpperCase() : undefined;
  const title = readTextElement(card, AMAZON_SELECTORS.search.title);
  const url = asin === undefined ? undefined : `${CANONICAL_BASE}${asin}`;

  if (asin === undefined || title === undefined) {
    warnings.push(
      ...missingFieldWarnings(scope, [
        ['ASIN', asin],
        ['title', title],
      ]),
    );
    return { checks: [false, false, false, false, false, false] };
  }

  const price = readPrice(card, AMAZON_SELECTORS.search.price, undefined);
  const rating = readRating(card, AMAZON_SELECTORS.search.rating);
  const reviewCount = readReviewCount(card, AMAZON_SELECTORS.search.reviewCount);
  const image = readImage(queryFirst(card, AMAZON_SELECTORS.search.image), sourceUrl);
  const coupon = readTextElement(card, AMAZON_SELECTORS.search.coupon);
  const sellerAnchor = queryFirst(card, AMAZON_SELECTORS.search.seller);
  const sellerId = sellerIdFromHref(attr(sellerAnchor, 'href'));
  const sellerName = text(sellerAnchor);
  const seller =
    sellerId === undefined
      ? undefined
      : {
          externalId: sellerId,
          ...(sellerName.length === 0 ? {} : { name: sellerName }),
        };

  warnings.push(
    ...missingFieldWarnings(scope, [
      ['price', price],
      ['rating', rating],
      ['review count', reviewCount],
      ['image', image],
    ]),
  );

  const attributes: JsonObject = {
    asin,
    ...(coupon === undefined ? {} : { couponText: coupon }),
  };

  return {
    listing: {
      platform: PLATFORM,
      externalId: asin,
      title,
      url: url as string,
      searchPosition: index + 1,
      searchResultType,
      rankKind: 'search_position',
      ...(price === undefined ? {} : { price }),
      ...(rating === undefined ? {} : { rating }),
      ...(reviewCount === undefined ? {} : { reviewCount }),
      ...(seller === undefined ? {} : { seller }),
      images: image === undefined ? [] : [image],
      attributes,
      source: {
        sourceUrl,
        collectedAt: new Date().toISOString(),
        extractionMethod: EXTRACTION_METHOD,
      },
    },
    checks: [
      title !== undefined,
      url !== undefined,
      asin !== undefined,
      price !== undefined,
      rating !== undefined,
      reviewCount !== undefined,
    ],
  };
}

interface BuiltDetail {
  detail?: ListingDetail;
  completeness: number;
}

function buildListingDetail(
  document: Document,
  sourceUrl: string,
  warnings: string[],
): BuiltDetail {
  const asin = readAsin(document);
  const title = readTextElement(document, AMAZON_SELECTORS.listing.title);

  if (asin === undefined || title === undefined) {
    warnings.push(
      ...missingFieldWarnings('listing', [
        ['ASIN', asin],
        ['title', title],
      ]),
    );
    return { completeness: 0 };
  }

  // The page's link[rel=canonical] is `/clp/<ASIN>`; the ASIN is the only
  // stable identity, so the canonical listing URL is always `/dp/<ASIN>`.
  const url = `${CANONICAL_BASE}${asin}`;
  const hint = currencyOfPreference(document);
  const price = readPrice(document, AMAZON_SELECTORS.listing.price, hint);
  const rating = readRating(document, AMAZON_SELECTORS.listing.rating);
  const reviewCount = readReviewCount(document, AMAZON_SELECTORS.listing.reviewCount);
  const ratingDistribution = extractRatingDistribution(document, [
    AMAZON_SELECTORS.listing.ratingDistribution,
  ]);
  const images = collectListingImages(document, sourceUrl);
  const description = featureBullets(document);
  const category = categoryText(document);
  const availability =
    cleanContainerText(queryFirst(document, '#availability .primary-availability-message')) ??
    cleanContainerText(queryFirst(document, AMAZON_SELECTORS.listing.availability));
  const soldBy = cleanContainerText(queryFirst(document, AMAZON_SELECTORS.listing.merchant));
  const shipsFrom = cleanContainerText(queryFirst(document, AMAZON_SELECTORS.listing.fulfiller));
  const sellerAnchor = queryFirst(document, AMAZON_SELECTORS.listing.seller);
  const sellerId = sellerIdFromHref(attr(sellerAnchor, 'href'));
  const sellerName = text(sellerAnchor);
  const seller =
    sellerId === undefined
      ? undefined
      : {
          externalId: sellerId,
          ...(sellerName.length === 0 ? {} : { name: sellerName }),
        };
  const coupon = cleanContainerText(queryFirst(document, AMAZON_SELECTORS.listing.coupon));
  const primeEligible = hasVisiblePrimeBadge(document);

  warnings.push(
    ...missingFieldWarnings('listing', [
      ['price', price],
      ['rating', rating],
      ['review count', reviewCount],
      ['images', images],
      ['description', description],
      ['category', category],
      ['availability', availability],
      ['seller', seller],
    ]),
  );

  const attributes: JsonObject = {
    asin,
    ...(availability === undefined ? {} : { availability }),
    ...(soldBy === undefined ? {} : { soldBy }),
    ...(shipsFrom === undefined ? {} : { shipsFrom }),
    ...(coupon === undefined ? {} : { coupon }),
    ...(primeEligible ? { primeEligible: true } : {}),
  };

  const timestamp = new Date().toISOString();
  const detail: ListingDetail = {
    id: buildEntityId(PLATFORM, 'listing', asin),
    platformId: PLATFORM,
    externalId: asin,
    url,
    title,
    ...(description === undefined
      ? {}
      : { description: description.slice(0, AMAZON_MAX_DESCRIPTION_LENGTH) }),
    ...(price === undefined ? {} : { price: price.amount, currency: price.currency }),
    ...(seller === undefined ? {} : { seller }),
    ...(sellerId === undefined ? {} : { sellerId: buildEntityId(PLATFORM, 'seller', sellerId) }),
    ...(rating === undefined ? {} : { rating }),
    ...(reviewCount === undefined ? {} : { reviewCount }),
    ...(ratingDistribution === undefined ? {} : { ratingDistribution }),
    ...(category === undefined ? {} : { category }),
    imageUrls: images,
    images,
    attributes,
    firstSeenAt: timestamp,
    lastSeenAt: timestamp,
  };

  const total = tally([title, asin, url, price, images]);
  return { detail, completeness: completeness(total.required, total.present) };
}

const AMAZON_MAX_REVIEW_WARNINGS = 20;
const NO_REVIEWS_TEXT =
  /no customer reviews|be the first to review|there are no customer reviews yet|还没有客户评论/i;

/**
 * Adds at most one warning per incomplete review plus a single suppression
 * notice for unusually broken markup. Review pages can render hundreds of
 * cards, so warnings must stay bounded.
 */
function addReviewWarning(warnings: string[], message: string): void {
  if (warnings.length < AMAZON_MAX_REVIEW_WARNINGS) {
    warnings.push(message);
  } else if (warnings.length === AMAZON_MAX_REVIEW_WARNINGS) {
    warnings.push('reviews: further incomplete-review warnings suppressed');
  }
}

/**
 * Reads the review title without the star-rating copy newer Amazon markup
 * nests inside `[data-hook="review-title"]`.
 */
function cleanReviewTitle(card: Element): string | undefined {
  const element = queryFirst(card, AMAZON_SELECTORS.reviews.title);
  if (element === null) {
    return undefined;
  }
  const clone = element.cloneNode(true) as Element;
  for (const nested of clone.querySelectorAll(
    'script, style, noscript, [data-hook^="review-star-rating"], i.a-icon-star, .a-icon-alt',
  )) {
    nested.remove();
  }
  const value = text(clone);
  return value.length > 0 ? value : undefined;
}

function reviewAuthor(card: Element): string | undefined {
  return readTextElement(card, AMAZON_SELECTORS.reviews.author);
}

interface BuiltReview {
  review?: NormalizedReview;
  /** Identity/content checks used for result completeness. */
  checks: boolean[];
  /** Human-readable missing fields when the record was skipped. */
  missing?: string;
}

function buildReview(card: Element, listingId: string, collectedAt: string): BuiltReview {
  const rating = readRating(card, AMAZON_SELECTORS.reviews.rating);
  const title = cleanReviewTitle(card);
  const body = cleanContainerText(queryFirst(card, AMAZON_SELECTORS.reviews.body));
  const dateRaw = readTextElement(card, AMAZON_SELECTORS.reviews.date);
  const date = parseAmazonReviewDate(dateRaw);
  const author = reviewAuthor(card);

  // Review permalinks expose the review id as `data-review-id`; the captured
  // dedicated-review page instead puts it on the card's `id`. Both are stable
  // platform identities. The fallback is a hash of listing, date and author
  // text only; a URL never becomes a review id.
  const directId = attr(card, 'data-review-id') ?? attr(card, 'id');
  const externalId =
    directId ??
    (date === undefined
      ? undefined
      : `review-${stableHash([listingId, date.createdAt, author ?? ''].join('\u0001'))}`);

  const missing: string[] = [];
  if (rating === undefined) {
    missing.push('rating');
  }
  if (body === undefined) {
    missing.push('content');
  }
  if (date === undefined) {
    missing.push('date');
  }
  if (externalId === undefined) {
    missing.push('review id');
  }

  const checks = [
    rating !== undefined,
    body !== undefined,
    date !== undefined,
    externalId !== undefined,
    listingId.length > 0,
  ];
  if (
    rating === undefined ||
    body === undefined ||
    date === undefined ||
    externalId === undefined
  ) {
    return { checks, missing: missing.join(', ') };
  }

  // The review contract has no title field. Prepend it to `content` so the
  // rendered title is not silently dropped; the body remains the substantive
  // text and an empty body still skips the record.
  const content = title === undefined ? body : `${title}\n\n${body}`;

  // The date line names a place, not a language. `language` stays absent
  // instead of being inferred from the country or the page locale.

  return {
    review: {
      id: buildEntityId(PLATFORM, 'review', externalId),
      listingId,
      externalId,
      rating,
      content,
      createdAt: date.createdAt,
      collectedAt,
      ...(date.country === undefined ? {} : { country: date.country }),
    },
    checks,
  };
}

function hasExplicitNoReviews(document: Document): boolean {
  if (queryFirst(document, AMAZON_SELECTORS.reviews.noReviews) !== null) {
    return true;
  }
  const container = queryFirst(document, AMAZON_SELECTORS.reviews.container);
  return container !== null && NO_REVIEWS_TEXT.test(text(container));
}

function hasEmptySearchState(document: Document): boolean {
  if (queryFirst(document, AMAZON_SELECTORS.search.empty) !== null) {
    return true;
  }
  const slot = queryFirst(document, '.s-main-slot');
  return /no results for your search query/i.test(text(slot));
}

interface AmazonSellerDetails {
  businessName?: string;
  businessAddress?: string;
  vatNumber?: string;
  location?: string;
  country?: string;
}

const SELLER_BUSINESS_NAME_LABEL =
  /business\s*name|company\s*name|seller\s*name|公司名称|公司名稱/i;
const SELLER_ADDRESS_LABEL = /business\s*address|company\s*address|公司地址|注册地址|註冊地址/i;
const SELLER_VAT_LABEL = /vat|tax\s*id|gst|增值税|增值稅|税号|稅號/i;
const SELLER_ID_PATTERN = /^[\w-]+$/;

/**
 * Reads the localized "detailed seller information" rows.
 *
 * Amazon labels are localized but the row structure is stable: a bold label
 * span, an optional same-row value, then indented address lines. VAT/business
 * name are exposed only when the page renders them.
 */
function readSellerDetails(document: Document): AmazonSellerDetails {
  const section = queryFirst(document, AMAZON_SELECTORS.seller.details);
  if (section === null) {
    return {};
  }

  let businessName: string | undefined;
  let businessAddress: string | undefined;
  let vatNumber: string | undefined;

  for (const row of Array.from(section.querySelectorAll('.a-row'))) {
    const labelElement = row.querySelector('.a-text-bold');
    if (labelElement === null) {
      continue;
    }
    const label = text(labelElement)
      .replace(/[：:]\s*$/, '')
      .toLowerCase();
    const parts: string[] = [];
    const clone = row.cloneNode(true) as Element;
    clone.querySelector('.a-text-bold')?.remove();
    const direct = cleanContainerText(clone);
    if (direct !== undefined) {
      parts.push(direct);
    }

    let sibling = row.nextElementSibling;
    while (
      sibling !== null &&
      sibling.matches('.a-row') &&
      (sibling.matches('.indent-left') || sibling.querySelector('.indent-left') !== null)
    ) {
      const value = cleanContainerText(sibling);
      if (value !== undefined) {
        parts.push(value);
      }
      sibling = sibling.nextElementSibling;
    }

    const value = parts.join(', ');
    if (value.length === 0) {
      continue;
    }
    if (SELLER_BUSINESS_NAME_LABEL.test(label)) {
      businessName = value;
    } else if (SELLER_ADDRESS_LABEL.test(label)) {
      businessAddress = value;
    } else if (SELLER_VAT_LABEL.test(label)) {
      vatNumber = value;
    }
  }

  const addressLines =
    businessAddress === undefined
      ? []
      : businessAddress
          .split(/\s*,\s*/)
          .map((line) => line.trim())
          .filter((line) => line.length > 0);
  const lastLine = addressLines.at(-1);
  const country = lastLine !== undefined && /^[A-Z]{2}$/.test(lastLine) ? lastLine : undefined;

  return {
    ...(businessName === undefined ? {} : { businessName }),
    ...(businessAddress === undefined ? {} : { businessAddress }),
    ...(vatNumber === undefined ? {} : { vatNumber }),
    ...(businessAddress === undefined ? {} : { location: businessAddress.slice(0, 300) }),
    ...(country === undefined ? {} : { country }),
  };
}

/** Reads the seller id from the page URL, storefront/contact links or a data hook. */
function sellerExternalIdFromPage(document: Document): string | undefined {
  const references = [
    document.URL,
    attr(queryFirst(document, AMAZON_SELECTORS.seller.storefront), 'href'),
    attr(queryFirst(document, AMAZON_SELECTORS.seller.contact), 'href'),
  ];

  for (const reference of references) {
    const id = sellerIdFromHref(reference);
    if (id !== undefined && SELLER_ID_PATTERN.test(id)) {
      return id;
    }
  }

  const explicit = attr(queryFirst(document, '[data-seller-id]'), 'data-seller-id');
  return explicit !== undefined && SELLER_ID_PATTERN.test(explicit) ? explicit : undefined;
}

function readPositiveFeedbackPercent(document: Document): number | undefined {
  const summary = queryFirst(document, AMAZON_SELECTORS.seller.feedbackSummary);
  const value = text(summary);
  const match = /(\d{1,3}(?:[.,]\d+)?)\s*%\s*(?:positive|好评|好評)/i.exec(value);
  if (match?.[1] === undefined) {
    return undefined;
  }
  const percent = Number(match[1].replace(',', '.'));
  return Number.isFinite(percent) && percent >= 0 && percent <= 100 ? percent : undefined;
}

/** Reads a count only from feedback copy that labels it reviews/ratings. */
function readFeedbackReviewCount(document: Document): number | undefined {
  const summary = queryFirst(document, AMAZON_SELECTORS.seller.feedbackSummary);
  const value = text(summary);
  const match =
    /(?:based\s+on|from|共|of)\s*([\d.,]+)\s*(?:reviews?|ratings?|评价|評級)/i.exec(value) ??
    /([\d.,]+)\s*(?:reviews?|ratings?|评价|評級)/i.exec(value);
  return match?.[1] === undefined ? undefined : parseCount(match[1]);
}

interface BuiltSellerDetail {
  detail?: SellerDetail;
  completeness: number;
}

function buildSellerDetail(
  document: Document,
  sourceUrl: string,
  warnings: string[],
): BuiltSellerDetail {
  const externalId = sellerExternalIdFromPage(document);
  if (externalId === undefined) {
    warnings.push('seller: cannot determine the seller id from the URL or page data');
    return { completeness: 0 };
  }

  const name = readTextElement(document, AMAZON_SELECTORS.seller.name)?.slice(0, 500);
  // A seller profile URL is stable across locale prefixes and storefront
  // redirects; always emit the canonical /sp form.
  const shopUrl = BASE_URL + 'sp?seller=' + encodeURIComponent(externalId);
  const logoUrl = readImage(queryFirst(document, AMAZON_SELECTORS.seller.logo), sourceUrl);
  const rating = readRating(document, AMAZON_SELECTORS.seller.rating);
  const reviewCount =
    parseCount(text(queryFirst(document, AMAZON_SELECTORS.seller.reviewCount))) ??
    readFeedbackReviewCount(document);
  const positiveFeedbackPercent = readPositiveFeedbackPercent(document);
  const ratingPeriod = readTextElement(document, AMAZON_SELECTORS.seller.ratingPeriod);
  const description = cleanContainerText(
    queryFirst(document, AMAZON_SELECTORS.seller.about),
  )?.slice(0, AMAZON_MAX_DESCRIPTION_LENGTH);
  const details = readSellerDetails(document);

  warnings.push(
    ...missingFieldWarnings('seller', [
      ['name', name],
      ['logo', logoUrl],
      ['rating', rating],
      ['review count', reviewCount],
      ['positive feedback percent', positiveFeedbackPercent],
      ['description', description],
      ['business name', details.businessName],
      ['location', details.location],
    ]),
  );

  const metadata: JsonObject = {
    ...(positiveFeedbackPercent === undefined ? {} : { positiveFeedbackPercent }),
    ...(ratingPeriod === undefined ? {} : { ratingPeriod }),
    ...(details.businessName === undefined ? {} : { businessName: details.businessName }),
    ...(details.businessAddress === undefined ? {} : { businessAddress: details.businessAddress }),
    ...(details.vatNumber === undefined ? {} : { vatNumber: details.vatNumber }),
  };

  const detail: SellerDetail = {
    id: buildEntityId(PLATFORM, 'seller', externalId),
    platformId: PLATFORM,
    externalId,
    shopUrl,
    ...(name === undefined ? {} : { name }),
    ...(logoUrl === undefined ? {} : { logoUrl }),
    ...(description === undefined ? {} : { description }),
    ...(details.location === undefined ? {} : { location: details.location }),
    ...(details.country === undefined ? {} : { country: details.country }),
    ...(rating === undefined ? {} : { rating }),
    ...(reviewCount === undefined ? {} : { reviewCount }),
    profileUpdatedAt: new Date().toISOString(),
    metadata,
  };

  const total = tally([name, externalId, shopUrl, rating, reviewCount]);
  return { detail, completeness: completeness(total.required, total.present) };
}

/**
 * Amazon adapter for search results, product detail, seller storefronts and
 * customer reviews.
 *
 * Search cards keep their 1-based page slot and positive-marker sponsored
 * classification (absence is never reported as organic),
 * prices/ratings are localized-safe, review records require rating, body and
 * date, and a captcha/rate-limit page fails non-retryably instead of returning
 * an empty success.
 */
export class AmazonAdapter implements PlatformAdapter {
  readonly platform = PLATFORM;

  readonly capabilities = AMAZON_CAPABILITIES;

  detectPage(url: string, document: Document): AmazonPageContext {
    return detectPage(url, document);
  }

  detectBlock(document: Document): PageBlock | undefined {
    const reason = detectAmazonBlockReason(document);
    return reason === undefined ? undefined : amazonBlockInfo(reason);
  }

  async extractSearchResults(document: Document): Promise<ExtractionResult<NormalizedListing>> {
    assertReadablePage(document, 'search');
    assertSupportedAmazonHost(document);

    const extractedAt = new Date().toISOString();
    const sourceUrl = amazonPageUrl(document) ?? `${BASE_URL}s`;
    const cards = queryAllPriority(document, AMAZON_SELECTORS.search.resultCard);

    if (cards.length === 0) {
      return {
        data: [],
        sourceUrl,
        extractedAt,
        completeness: 0,
        warnings: hasEmptySearchState(document)
          ? []
          : ['search: no result cards found; Amazon markup may have changed'],
        done: true,
      };
    }

    const data: NormalizedListing[] = [];
    const warnings: string[] = [];
    const tallies: FieldTally[] = [];
    const seen = new Set<string>();
    let truncated = false;

    cards.forEach((card, index) => {
      if (data.length >= AMAZON_MAX_SEARCH_ITEMS) {
        truncated = true;
        return;
      }
      const built = buildSearchListing(card, index, sourceUrl, warnings);
      if (built.listing === undefined || seen.has(built.listing.externalId)) {
        return;
      }
      seen.add(built.listing.externalId);
      tallies.push(tally(built.checks));
      data.push(built.listing);
    });

    if (truncated) {
      warnings.push(`search: capped at ${AMAZON_MAX_SEARCH_ITEMS} results`);
    }
    if (data.length === 0) {
      warnings.push('search: no search result records could be built from the page');
    }

    const total = mergeTallies(tallies);
    const nextUrl = nextSearchUrl(document);
    return {
      data,
      sourceUrl,
      extractedAt,
      completeness: data.length === 0 ? 0 : completeness(total.required, total.present),
      warnings,
      ...(nextUrl === undefined ? { done: true } : { nextUrl }),
    };
  }

  searchPagination(document: Document): SearchPagination {
    if (queryAllPriority(document, AMAZON_SELECTORS.search.resultCard).length === 0) {
      return { mode: 'none' };
    }
    const nextUrl = nextSearchUrl(document);
    return nextUrl === undefined ? { mode: 'none' } : { mode: 'next', nextUrl };
  }

  async extractListingDetail(document: Document): Promise<ExtractionResult<ListingDetail>> {
    assertReadablePage(document, 'listing');
    assertSupportedAmazonHost(document);

    const extractedAt = new Date().toISOString();
    const warnings: string[] = [];
    const asin = readAsin(document);
    const sourceUrl =
      amazonPageUrl(document) ?? (asin === undefined ? BASE_URL : `${CANONICAL_BASE}${asin}`);
    const { detail, completeness: score } = buildListingDetail(document, sourceUrl, warnings);

    return {
      data: detail === undefined ? [] : [detail],
      sourceUrl,
      extractedAt,
      completeness: score,
      warnings,
    };
  }

  async extractSellerDetail(document: Document): Promise<ExtractionResult<SellerDetail>> {
    assertReadablePage(document, 'seller');
    assertSupportedAmazonHost(document);

    const extractedAt = new Date().toISOString();
    const warnings: string[] = [];
    const sourceUrl = amazonPageUrl(document) ?? BASE_URL;
    const { detail, completeness: score } = buildSellerDetail(document, sourceUrl, warnings);

    return {
      data: detail === undefined ? [] : [detail],
      sourceUrl,
      extractedAt,
      completeness: score,
      warnings,
    };
  }

  async extractReviews(document: Document): Promise<ExtractionResult<NormalizedReview>> {
    assertReadablePage(document, 'reviews');
    assertSupportedAmazonHost(document);

    const extractedAt = new Date().toISOString();
    const sourceUrl = amazonPageUrl(document) ?? BASE_URL;
    const listingId = readReviewAsin(document);
    const cards = queryAllPriority(document, AMAZON_SELECTORS.reviews.item);

    if (cards.length === 0) {
      // A listing page is not Amazon's authoritative review document. Hand the
      // runner the dedicated review URL instead of reporting a false empty
      // sample; the next page owns the real review list and its pagination.
      const nextUrl = reviewDocumentUrl(document);
      if (nextUrl !== undefined) {
        return {
          data: [],
          sourceUrl,
          extractedAt,
          completeness: 0,
          warnings: [],
          nextUrl,
        };
      }
    }

    if (listingId === undefined) {
      return {
        data: [],
        sourceUrl,
        extractedAt,
        completeness: 0,
        warnings: ['reviews: cannot determine the listing ASIN for these reviews'],
        done: true,
      };
    }

    if (cards.length === 0) {
      return {
        data: [],
        sourceUrl,
        extractedAt,
        completeness: 0,
        warnings: hasExplicitNoReviews(document)
          ? []
          : ['reviews: no review cards found; Amazon markup may have changed'],
        done: true,
      };
    }

    const data: NormalizedReview[] = [];
    const warnings: string[] = [];
    const tallies: FieldTally[] = [];
    const seen = new Set<string>();
    let skipped = 0;

    cards.forEach((card, index) => {
      const built = buildReview(card, listingId, extractedAt);
      if (built.review === undefined) {
        skipped += 1;
        addReviewWarning(
          warnings,
          `review ${index + 1}: skipped incomplete review (missing ${built.missing ?? 'required fields'})`,
        );
        return;
      }
      if (seen.has(built.review.externalId)) {
        return;
      }
      seen.add(built.review.externalId);
      tallies.push(tally(built.checks));
      data.push(built.review);
    });

    if (skipped > 0) {
      addReviewWarning(warnings, `reviews: skipped ${skipped} incomplete review(s)`);
    }
    if (data.length === 0) {
      warnings.push('reviews: no complete review records could be built from the page');
    }

    const total = mergeTallies(tallies);
    const nextUrl = nextReviewUrl(document);
    return {
      data,
      sourceUrl,
      extractedAt,
      completeness: data.length === 0 ? 0 : completeness(total.required, total.present),
      warnings,
      ...(nextUrl === undefined ? { done: true } : { nextUrl }),
    };
  }
}

/** Adapter instance registered by the extension's built-in registry. */
export const amazonAdapter: AmazonAdapter = new AmazonAdapter();
