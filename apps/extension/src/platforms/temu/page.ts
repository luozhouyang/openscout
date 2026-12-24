import type {
  JsonObject,
  ListingDetail,
  NormalizedListing,
  NormalizedReview,
  SellerDetail,
} from '@openscout/contracts';
import { AppError, canonicalizeUrl, newId, nowIso } from '@openscout/shared';

import type {
  ExtractionResult,
  PageBlock,
  PageContext,
  PageType,
  PlatformAdapter,
  SearchPagination,
} from '@openscout/contracts';
import {
  TEMU_SELECTORS,
  collectImages,
  collapseWhitespace,
  elementText,
  queryAll,
  queryFirst,
  readAttribute,
  readHref,
  readMeta,
  readPriceText,
  readText,
  resolveUrl,
  type Selector,
} from './selectors.ts';
import { extractRatingDistribution } from '../../runtime/page/rating-distribution.ts';

const PLATFORM = 'temu';
const BASE_URL = 'https://www.temu.com/';

export const TEMU_URL_PATTERN = 'https://www.temu.com/*';

export interface TemuCapabilities {
  searchProducts: boolean;
  getProductDetail: boolean;
  getSellerDetail: boolean;
  getReviews: boolean;
  getSearchMetrics: boolean;
  getSalesMetrics: boolean;
}

export const TEMU_CAPABILITIES = {
  searchProducts: true,
  getProductDetail: true,
  getSellerDetail: true,
  getReviews: true,
  getSearchMetrics: false,
  getSalesMetrics: false,
} as const satisfies TemuCapabilities;

export type TemuBlockReason = 'captcha' | 'forbidden' | 'rate_limited' | 'login';

export interface TemuPageContext extends PageContext {
  platform: string;
  url: string;
  pageType: PageType;
  detectedAt: string;
  /** Present when the page is an anti-bot, access-denied or login interstitial. */
  blockedReason?: TemuBlockReason;
}

function isTemuHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === 'temu.com' || lower.endsWith('.temu.com');
}

function classifyTemuPath(path: string, searchParams: URLSearchParams): PageType {
  if (path.includes('/reviews')) {
    return 'reviews';
  }
  // Product identity wins over search-context query parameters so a product
  // URL carrying `q` is still treated as a listing.
  if (
    path.includes('/goods/') ||
    path.includes('/product/') ||
    path.includes('-g-') ||
    searchParams.has('goods_id') ||
    searchParams.has('goodsId')
  ) {
    return 'listing';
  }
  // Store pages use four URL shapes in the wild: legacy /store/<id>,
  // /shop/<slug>, /mall/<id> and the live /mall.html?mall_id=<id> plus
  // /<slug>-m-<mallId>.html. The mall forms must be checked before search so
  // a store landing page that keeps search query parameters is not misread.
  if (
    path.startsWith('/store/') ||
    path.startsWith('/shop/') ||
    path.startsWith('/mall/') ||
    path.endsWith('/mall.html') ||
    /-m-[A-Za-z0-9_-]+(?:\.html?)?$/i.test(path) ||
    searchParams.has('mall_id') ||
    searchParams.has('store_id') ||
    searchParams.has('seller_id')
  ) {
    return 'seller';
  }
  if (
    path.startsWith('/search') ||
    path.includes('search_result') ||
    searchParams.has('search_key') ||
    searchParams.has('q')
  ) {
    return 'search';
  }
  return 'unknown';
}

function detectPageTypeFromDocument(document: Document): PageType {
  if (queryAll(document, TEMU_SELECTORS.search.resultCards).length >= 2) {
    return 'search';
  }
  if (queryFirst(document, TEMU_SELECTORS.reviews.cards) !== undefined) {
    return 'reviews';
  }
  if (
    queryFirst(document, TEMU_SELECTORS.product.title) !== undefined &&
    (queryFirst(document, TEMU_SELECTORS.product.price) !== undefined ||
      queryFirst(document, TEMU_SELECTORS.product.images) !== undefined)
  ) {
    return 'listing';
  }
  if (
    queryFirst(document, TEMU_SELECTORS.seller.id) !== undefined ||
    document.querySelector('[data-store-name], [data-mall-name], [data-store-header]') !== null
  ) {
    return 'seller';
  }
  if (
    document.querySelector(
      'input[name="search_key"], input[type="search"], [data-testid="search-results"]',
    ) !== null
  ) {
    return 'search';
  }
  return 'unknown';
}

/**
 * Classifies a Temu URL without reading the page. A rendered `document` may be
 * supplied to recognize restructured URLs from stable page landmarks.
 */
export function detectTemuPageType(url: string, document?: Document): PageType {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'unknown';
  }

  if (!isTemuHostname(parsed.hostname)) {
    return 'unknown';
  }

  const fromUrl = classifyTemuPath(parsed.pathname.toLowerCase(), parsed.searchParams);
  if (fromUrl !== 'unknown' || document === undefined) {
    return fromUrl;
  }

  return detectPageTypeFromDocument(document);
}

const CAPTCHA_TEXT =
  /(captcha|verify (that )?you are (a )?human|are you a robot|security verification|slide to verify|complete the (slider|captcha)|unusual traffic)/i;
const FORBIDDEN_TEXT = /(forbidden|access denied|request blocked|page (is )?blocked)/i;
const RATE_LIMIT_TEXT = /(too many requests|rate limit)/i;
const LOGIN_TEXT =
  /(log ?in to continue|sign ?in to continue|please (log|sign) ?in|you (must|need to) (log|sign) ?in|login required|session (has )?expired)/i;
const STATUS_TITLE = /^\s*(403|429)\b/i;

const LOGIN_SELECTORS = [
  'form[action*="/login"]',
  'form[action*="/signin"]',
  '[data-testid*="login-form"]',
  '[data-testid*="login-modal"]',
  '[data-testid*="login-dialog"]',
  '[class*="login-modal"]',
  '[class*="login-dialog"]',
  'input[autocomplete^="current-"]',
].join(', ');

/**
 * True when a real card, product detail or review rendered. Block words in a
 * title or heading are ignored on such pages: Temu products may legitimately
 * be titled "Access Denied" or "Rate Limit".
 */
function hasCollectableContent(document: Document): boolean {
  if (queryAll(document, TEMU_SELECTORS.search.resultCards).length > 0) {
    return true;
  }
  if (queryFirst(document, TEMU_SELECTORS.reviews.cards) !== undefined) {
    return true;
  }
  if (
    queryFirst(document, TEMU_SELECTORS.seller.id) !== undefined ||
    document.querySelector('[data-store-name], [data-mall-name], [data-store-header]') !== null
  ) {
    return true;
  }
  if (queryFirst(document, TEMU_SELECTORS.product.title) === undefined) {
    return false;
  }
  return (
    queryFirst(document, TEMU_SELECTORS.product.price) !== undefined ||
    queryFirst(document, TEMU_SELECTORS.product.images) !== undefined ||
    document.querySelector('[data-goods-id]') !== null ||
    parseGoodsId(readHref(document, TEMU_SELECTORS.product.canonical)) !== undefined
  );
}

function landmarkBlockReason(element: Element): TemuBlockReason | undefined {
  const marker = collapseWhitespace(
    [
      element.getAttribute('data-error-code') ?? '',
      element.getAttribute('data-status-code') ?? '',
      element.getAttribute('data-testid') ?? '',
      element.getAttribute('class') ?? '',
      element.textContent ?? '',
    ].join(' '),
  );

  if (CAPTCHA_TEXT.test(marker)) {
    return 'captcha';
  }
  if (RATE_LIMIT_TEXT.test(marker) || /\b429\b/.test(marker)) {
    return 'rate_limited';
  }
  if (FORBIDDEN_TEXT.test(marker) || /\b403\b/.test(marker)) {
    return 'forbidden';
  }
  return undefined;
}

/**
 * Reads title/heading and dedicated error landmarks from the rendered page.
 * Body text is never scanned, and text matching is skipped entirely once a
 * collectable card/detail/review renders, so a product title cannot block the
 * page. A login wall is only claimed when no collectable content exists.
 */
export function detectTemuBlockReason(document: Document): TemuBlockReason | undefined {
  // Strong challenge controls are unambiguous even if a stale shell remains.
  if (queryFirst(document, TEMU_SELECTORS.block.elements) !== undefined) {
    return 'captcha';
  }

  if (hasCollectableContent(document)) {
    return undefined;
  }

  const title = collapseWhitespace(document.title ?? '');
  const heading = collapseWhitespace(queryFirst(document, 'h1')?.textContent ?? '');
  const pageText = collapseWhitespace(`${title} ${heading}`);

  if (LOGIN_TEXT.test(pageText) || queryFirst(document, LOGIN_SELECTORS) !== undefined) {
    return 'login';
  }
  if (CAPTCHA_TEXT.test(pageText)) {
    return 'captcha';
  }

  const errorLandmark = queryFirst(document, TEMU_SELECTORS.block.errorElements);
  const landmark = errorLandmark === undefined ? undefined : landmarkBlockReason(errorLandmark);
  if (landmark !== undefined) {
    return landmark;
  }

  if (RATE_LIMIT_TEXT.test(pageText) || /^\s*429\b/i.test(title)) {
    return 'rate_limited';
  }
  if (FORBIDDEN_TEXT.test(pageText) || STATUS_TITLE.test(title)) {
    return 'forbidden';
  }
  return undefined;
}

const TEMU_BLOCK_CODES: Readonly<Record<TemuBlockReason, PageBlock['code']>> = {
  captcha: 'CAPTCHA',
  forbidden: 'FORBIDDEN',
  rate_limited: 'RATE_LIMITED',
  login: 'BLOCKED',
};

const TEMU_BLOCK_REASONS: Readonly<Record<TemuBlockReason, PageBlock['reason']>> = {
  captcha: 'captcha',
  forbidden: 'forbidden',
  rate_limited: 'rate_limited',
  // The shared reason union has no login variant; the BLOCKED code still tells
  // pacing that this page needs a human.
  login: 'access_denied',
};

const TEMU_BLOCK_MESSAGES: Readonly<Record<TemuBlockReason, string>> = {
  captcha: 'Temu requires human verification before it can be extracted',
  forbidden: 'Temu blocked access to the page',
  rate_limited: 'Temu is rate limiting the request',
  login: 'Temu requires the user to sign in before it can be extracted',
};

function temuBlockInfo(reason: TemuBlockReason): PageBlock {
  return {
    code: TEMU_BLOCK_CODES[reason],
    reason: TEMU_BLOCK_REASONS[reason],
    message: TEMU_BLOCK_MESSAGES[reason],
  };
}

function pageContext(url: string, document: Document): TemuPageContext {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { platform: PLATFORM, url, pageType: 'unknown', detectedAt: nowIso() };
  }
  if (!isTemuHostname(parsed.hostname)) {
    return { platform: PLATFORM, url, pageType: 'unknown', detectedAt: nowIso() };
  }

  const blockedReason = detectTemuBlockReason(document);
  if (blockedReason !== undefined) {
    return {
      platform: PLATFORM,
      url,
      pageType: 'unknown',
      detectedAt: nowIso(),
      blockedReason,
      blocked: temuBlockInfo(blockedReason),
    };
  }

  return {
    platform: PLATFORM,
    url,
    pageType: detectTemuPageType(url, document),
    detectedAt: nowIso(),
  };
}

/**
 * Extraction-time gate. `detectPage` reports blocked pages as `unknown` so the
 * registry skips them; direct extractor callers get the stable block code
 * instead of empty or fabricated data. A captcha can clear itself after the
 * user interacts, so it stays retryable; a 403/429 or login wall does not.
 */
function assertNotBlocked(document: Document): void {
  const reason = detectTemuBlockReason(document);
  if (reason === undefined) {
    return;
  }

  const block = temuBlockInfo(reason);
  throw new AppError(block.code, block.message, {
    retryable: reason === 'captcha',
    context: { reason },
  });
}

/**
 * Resolves a declared next-page link, accepting only same-platform https URLs.
 * Most Temu search pages scroll instead of paginating, so this is usually
 * absent and the adapter falls back to scroll mode.
 */
function nextSearchUrl(document: Document): string | undefined {
  const raw = readHref(document, TEMU_SELECTORS.search.nextPage);
  const resolved = resolveUrl(raw, document.baseURI);
  if (resolved === undefined) {
    return undefined;
  }

  try {
    const url = new URL(resolved);
    if (url.protocol !== 'https:' || !isTemuHostname(url.hostname)) {
      return undefined;
    }
    return url.toString();
  } catch {
    return undefined;
  }
}

function resolvePageUrl(document: Document): string {
  const actual = resolveUrl(document.URL, BASE_URL);
  if (actual !== undefined) {
    return canonicalizeUrl(actual);
  }

  const canonical = resolveUrl(readHref(document, TEMU_SELECTORS.product.canonical), BASE_URL);
  if (canonical !== undefined) {
    return canonicalizeUrl(canonical);
  }

  throw new AppError('EXTRACTION_FAILED', 'Temu page URL is unavailable', {
    context: { pageType: 'unknown' },
  });
}

function stableHash(value: string): string {
  let hash = 2_166_136_261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16_777_619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function stripHtmlSuffix(value: string): string {
  return value.replace(/\.html?$/i, '');
}

function parseIdentifierFromUrl(
  value: string | undefined,
  kind: 'goods' | 'store',
): string | undefined {
  if (value === undefined) {
    return undefined;
  }

  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return undefined;
  }

  if (kind === 'goods') {
    // Live Temu URLs are `/<locale>/<slug>-g-<id>.html`. Accept the bare
    // slug/path too: a full URL, a path and a `data-goods-id`-style value must
    // all resolve to the same id instead of the whole slug being used as an id.
    // Full URLs are parsed below so a `-g-` inside a query never looks like an
    // id.
    const isUrl = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed);
    // Parse only the last `-g-<digits>` marker, anchored at the end, so a slug
    // like `dog-g-toy-set-g-605...html` yields the digits and a non-digit tail
    // is rejected instead of becoming an opaque id.
    const legacy = /(?:^|-)g-(\d+)(?:\.html?)?$/i.exec(trimmed);
    if (!isUrl) {
      if (legacy?.[1] !== undefined) {
        return legacy[1];
      }
      if (/-g-/i.test(trimmed)) {
        return undefined;
      }
    }
  }

  const direct = /^[A-Za-z0-9_-]+$/.test(trimmed) ? trimmed : undefined;
  if (direct !== undefined) {
    return direct;
  }

  try {
    const url = new URL(trimmed, BASE_URL);
    if (kind === 'goods') {
      const liveMatch = url.pathname.match(/-g-(\d+)(?:\.html?)?$/i);
      if (liveMatch?.[1] !== undefined) {
        return liveMatch[1];
      }
      // A path that advertises a `-g-` suffix but does not end in digits is
      // not a product id; do not fall through to the query-string fallback.
      if (/-g-/i.test(url.pathname)) {
        return undefined;
      }
      const pathMatch = url.pathname.match(/\/(?:goods|product)\/([^/?#]+)/i);
      if (pathMatch?.[1] !== undefined) {
        return stripHtmlSuffix(decodeURIComponent(pathMatch[1]));
      }
      const parameter =
        url.searchParams.get('goods_id') ??
        url.searchParams.get('goodsId') ??
        url.searchParams.get('product_id');
      if (parameter !== null && parameter.length > 0) {
        return parameter;
      }
      return undefined;
    }

    const liveMallMatch = url.pathname.match(/-m-([A-Za-z0-9_-]+?)(?:\.html?)?$/i);
    if (liveMallMatch?.[1] !== undefined) {
      return liveMallMatch[1];
    }
    const pathMatch = url.pathname.match(/\/(?:store|shop|mall)\/([^/?#]+)/i);
    if (pathMatch?.[1] !== undefined) {
      return stripHtmlSuffix(decodeURIComponent(pathMatch[1]));
    }
    const parameter =
      url.searchParams.get('mall_id') ??
      url.searchParams.get('store_id') ??
      url.searchParams.get('seller_id');
    return parameter !== null && parameter.length > 0 ? parameter : undefined;
  } catch {
    return undefined;
  }
}

function parseGoodsId(value: string | undefined): string | undefined {
  return parseIdentifierFromUrl(value, 'goods');
}

/**
 * Extracts the goods id from any Temu product reference, including the live
 * `/<locale>/<slug>-g-<id>.html` shape, `/goods/<id>.html`, and the
 * `goods_id` query parameter. Returns `undefined` for search/review/home
 * URLs so a page URL can never be mistaken for an id.
 */
export function parseTemuGoodsId(value: string | undefined): string | undefined {
  return parseGoodsId(value);
}

/**
 * Resolves the product id that review records join on.
 *
 * Only an explicit id attribute or the canonical product URL may mint it. A
 * page URL is never accepted: emitting a URL in `listingId` silently breaks
 * the review-join key, so an unprovable id must skip the reviews instead.
 */
function reviewListingId(document: Document): string | undefined {
  const explicit =
    readAttribute(document, TEMU_SELECTORS.reviews.listingId, 'data-listing-id') ??
    readAttribute(document, '[data-goods-id]', 'data-goods-id') ??
    readAttribute(document, '[data-product-id]', 'data-product-id');
  const fromAttribute = parseGoodsId(explicit);
  if (fromAttribute !== undefined) {
    return fromAttribute;
  }

  const canonical =
    readHref(document, TEMU_SELECTORS.reviews.canonical) ??
    readMeta(document, ['meta[property="og:url"]']);
  return parseGoodsId(canonical);
}

function cleanTitle(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const cleaned = collapseWhitespace(raw)
    .replace(/\s*[|–-]\s*Temu\s*$/i, '')
    .trim();
  return cleaned.length > 0 ? cleaned : undefined;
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

const SEPARATOR_CHARS = /[\s\u00a0\u202f]/g;
const ZERO_DECIMAL_CURRENCIES = new Set(['JPY', 'KRW']);
const COMMA_DECIMAL_CURRENCIES = new Set(['EUR', 'BRL', 'TRY', 'PLN', 'SEK', 'NOK', 'DKK', 'RUB']);

export interface ParsedTemuPrice {
  amount: number;
  currency: string;
}

function currencyFromCode(text: string): string | undefined {
  const upper = text.toUpperCase();
  for (const code of CURRENCY_CODES) {
    if (new RegExp(`(^|[^A-Z])${code}([^A-Z]|$)`).test(upper)) {
      return code;
    }
  }
  return undefined;
}

function currencyFromSymbol(text: string): string | undefined {
  for (const [symbol, currency] of SYMBOL_CURRENCIES) {
    if (text.includes(symbol)) {
      return currency;
    }
  }
  return undefined;
}

function decimalSeparatorFor(currency: string): '.' | ',' {
  return COMMA_DECIMAL_CURRENCIES.has(currency) ? ',' : '.';
}

function parseAmount(digits: string, currency: string): number | undefined {
  const cleaned = digits.replace(/[^\d.,]/g, '');
  if (!/\d/.test(cleaned)) {
    return undefined;
  }

  const lastDot = cleaned.lastIndexOf('.');
  const lastComma = cleaned.lastIndexOf(',');

  if (lastDot !== -1 && lastComma !== -1) {
    const separatorIndex = Math.max(lastDot, lastComma);
    const fraction = cleaned.slice(separatorIndex + 1);
    const integer = cleaned.slice(0, separatorIndex).replace(/[.,]/g, '');

    if (fraction.length === 0 || fraction.length > 4) {
      return undefined;
    }

    const amount = Number(`${integer}.${fraction}`);
    return Number.isFinite(amount) ? amount : undefined;
  }

  const separatorIndex = Math.max(lastDot, lastComma);
  if (separatorIndex === -1) {
    const amount = Number(cleaned);
    return Number.isFinite(amount) ? amount : undefined;
  }

  const separator = cleaned.charAt(separatorIndex);
  const fraction = cleaned.slice(separatorIndex + 1);
  const groups = cleaned.split(separator);

  if (groups.length > 2) {
    if (groups.slice(1).every((group) => group.length === 3)) {
      const amount = Number(groups.join(''));
      return Number.isFinite(amount) ? amount : undefined;
    }
    return undefined;
  }

  const integer = groups[0] ?? '';

  if (fraction.length === 0) {
    const amount = Number(integer);
    return Number.isFinite(amount) ? amount : undefined;
  }

  if (fraction.length <= 2) {
    const amount = Number(`${integer}.${fraction}`);
    return Number.isFinite(amount) ? amount : undefined;
  }

  if (fraction.length === 3) {
    if (ZERO_DECIMAL_CURRENCIES.has(currency)) {
      const amount = Number(`${integer}${fraction}`);
      return Number.isFinite(amount) ? amount : undefined;
    }

    // A three-digit group after the currency's decimal separator is fractional
    // (`€24,500` -> 24.5 in EU display); the opposite separator is grouping
    // (`$1,234` -> 1234).
    if (separator === decimalSeparatorFor(currency)) {
      const amount = Number(`${integer}.${fraction}`);
      return Number.isFinite(amount) ? amount : undefined;
    }

    const amount = Number(`${integer}${fraction}`);
    return Number.isFinite(amount) ? amount : undefined;
  }

  if (fraction.length > 3 && fraction.length <= 4) {
    const amount = Number(`${integer}.${fraction}`);
    return Number.isFinite(amount) ? amount : undefined;
  }

  return undefined;
}

/**
 * Locale-aware Temu price parser. Three fractional digits on the currency's
 * decimal separator stay fractional (`US$19.999` -> 19.999) instead of being
 * inflated to 19999.
 */
export function parseTemuPrice(raw: string, currencyHint?: string): ParsedTemuPrice | undefined {
  if (typeof raw !== 'string') {
    return undefined;
  }

  const text = raw.trim();
  if (text.length === 0) {
    return undefined;
  }

  const normalizedHint = currencyHint?.trim().toUpperCase();
  const hinted =
    normalizedHint !== undefined && CURRENCY_CODES.has(normalizedHint) ? normalizedHint : undefined;

  const currency = currencyFromCode(text) ?? currencyFromSymbol(text) ?? hinted;
  if (currency === undefined) {
    return undefined;
  }

  const amountText = text
    .replace(/US\$|CA\$|C\$|A\$|AU\$|NZ\$|R\$|MX\$|HK\$|S\$|[€£¥￥₹₩₽₺$]/g, ' ')
    .replace(SEPARATOR_CHARS, ' ')
    .trim();

  if (amountText.includes('-')) {
    return undefined;
  }

  const amount = parseAmount(amountText, currency);
  if (amount === undefined || !Number.isFinite(amount) || amount < 0) {
    return undefined;
  }

  return { amount, currency };
}

interface PriceRead {
  price?: { amount: number; currency: string };
  warning?: string;
}

function readListingPrice(
  root: ParentNode,
  document: Document,
  selectors: {
    price: Selector;
    priceAmountMeta?: Selector;
    priceCurrencyMeta?: Selector;
  },
): PriceRead {
  const metaHint =
    selectors.priceCurrencyMeta === undefined
      ? undefined
      : readMeta(document, selectors.priceCurrencyMeta);
  const hint = metaHint ?? readAttribute(root, selectors.price, 'data-currency');
  const text = readPriceText(root, selectors.price);

  if (text !== undefined) {
    const parsed = parseTemuPrice(text, hint);
    if (parsed !== undefined) {
      return { price: parsed };
    }
  }

  const amount =
    selectors.priceAmountMeta === undefined
      ? undefined
      : readMeta(document, selectors.priceAmountMeta);
  if (amount !== undefined && hint !== undefined) {
    const parsed = parseTemuPrice(`${hint} ${amount}`, hint);
    if (parsed !== undefined) {
      return { price: parsed };
    }
  }

  return { warning: 'price missing or unparseable' };
}

function parseRatingToken(raw: string | undefined): number | undefined {
  if (raw === undefined) {
    return undefined;
  }

  const text = raw.trim();
  if (text.length === 0) {
    return undefined;
  }

  const outOfFive = /([0-5](?:[.,]\d+)?)\s*(?:out of|\/)\s*5(?:\.0)?/i.exec(text);
  let token = outOfFive?.[1];

  if (token === undefined && /^[0-5](?:[.,]\d+)?$/.test(text)) {
    token = text;
  }

  if (token === undefined) {
    const filledStars = text.match(/★/g);
    if (filledStars !== null && filledStars.length > 0 && filledStars.length <= 5) {
      return filledStars.length;
    }
    return undefined;
  }

  const value = Number(token.replace(',', '.'));
  return Number.isFinite(value) && value >= 0 && value <= 5 ? value : undefined;
}

function countFilledStars(element: Element): number | undefined {
  const stars = element.querySelectorAll('[class*="star"]');
  if (stars.length === 0 || stars.length > 5) {
    return undefined;
  }

  let score = 0;
  for (const star of stars) {
    const className = star.getAttribute('class')?.toLowerCase() ?? '';
    if (/empty|off|gray|inactive|unfilled/.test(className)) {
      continue;
    }
    score += /half/.test(className) ? 0.5 : 1;
  }

  return score > 0 && score <= 5 ? score : undefined;
}

function readRating(root: ParentNode, selector: Selector): number | undefined {
  const element = queryFirst(root, selector);
  if (element === undefined) {
    return undefined;
  }

  for (const attribute of ['data-rating', 'data-score', 'aria-label', 'title']) {
    const value = element.getAttribute(attribute);
    const rating = parseRatingToken(value ?? undefined);
    if (rating !== undefined) {
      return rating;
    }
  }

  return parseRatingToken(elementText(element)) ?? countFilledStars(element);
}

function parseReviewCount(raw: string | undefined): number | undefined {
  if (raw === undefined) {
    return undefined;
  }

  const withoutThousandsSeparators = raw
    .replace(/,/g, '')
    .replace(/(\d)\.(?=\d{3}(?:\D|$))/g, '$1');
  const match = /(\d+(?:\.\d+)?)\s*([km])?/i.exec(withoutThousandsSeparators);
  if (match?.[1] === undefined) {
    return undefined;
  }

  const base = Number(match[1]);
  if (!Number.isFinite(base)) {
    return undefined;
  }

  const suffix = match[2]?.toLowerCase();
  const multiplier = suffix === 'k' ? 1_000 : suffix === 'm' ? 1_000_000 : 1;
  const count = Math.round(base * multiplier);
  return Number.isInteger(count) && count >= 0 ? count : undefined;
}

function readReviewCount(
  root: ParentNode,
  reviewSelector: Selector,
  ratingSelector: Selector,
): number | undefined {
  const ratingElement = queryFirst(root, ratingSelector);
  const reviewElement = queryFirst(root, reviewSelector);

  const directCount = parseReviewCount(
    reviewElement?.getAttribute('data-review-count') ?? undefined,
  );
  if (directCount !== undefined) {
    return directCount;
  }

  // Do not read a count from the rating element through the broad review
  // selector. A dedicated count element must either mention "review(s)" or
  // contain only a count token.
  if (reviewElement !== undefined && reviewElement !== ratingElement) {
    const directText = elementText(reviewElement);
    if (
      directText !== undefined &&
      (/reviews?/i.test(directText) || /^[\d.,]+[km]?$/i.test(directText))
    ) {
      const directTextCount = parseReviewCount(directText);
      if (directTextCount !== undefined) {
        return directTextCount;
      }
    }
  }

  // A rating element is only a count source when its text explicitly mentions
  // reviews and numbers the count next to that keyword. Otherwise the normal
  // "review count missing" warning fires; a bare rating like "4.6" must never
  // be rounded into a fake count.
  const ratingText = elementText(ratingElement);
  if (ratingText === undefined || !/reviews?/i.test(ratingText)) {
    return undefined;
  }

  const adjacent = /([\d.,]+[km]?)\s*reviews?/i.exec(ratingText);
  return parseReviewCount(adjacent?.[1]);
}

interface SellerRead {
  externalId: string;
  name?: string;
}

function readSeller(
  root: ParentNode,
  nameSelector: Selector,
  idSelector: Selector,
): SellerRead | undefined {
  const idElement = queryFirst(root, idSelector);
  const explicitId =
    idElement?.getAttribute('data-seller-id') ??
    idElement?.getAttribute('data-store-id') ??
    idElement?.getAttribute('data-id');
  const externalId =
    explicitId !== undefined && explicitId !== null && explicitId.trim().length > 0
      ? explicitId.trim()
      : parseIdentifierFromUrl(idElement?.getAttribute('href') ?? undefined, 'store');

  if (externalId === undefined) {
    return undefined;
  }

  const name = readText(root, nameSelector);
  return name === undefined ? { externalId } : { externalId, name };
}

function parseIsoDate(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined;
  }

  const text = collapseWhitespace(raw);
  if (text.length === 0) {
    return undefined;
  }

  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return `${text}T00:00:00.000Z`;
  }

  const timestamp = Date.parse(text);
  return Number.isNaN(timestamp) ? undefined : new Date(timestamp).toISOString();
}

function completenessFrom(checks: readonly boolean[]): number {
  if (checks.length === 0) {
    return 0;
  }
  const present = checks.filter(Boolean).length;
  return Math.round((present / checks.length) * 100) / 100;
}

interface JsonLdStoreData {
  name?: string;
  logoUrl?: string;
  description?: string;
  location?: string;
  country?: string;
  rating?: number;
  reviewCount?: number;
  storeId?: string;
  url?: string;
}

function jsonRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function jsonText(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = collapseWhitespace(value);
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
}

function jsonNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string') {
    const parsed = Number(value.replace(/,/g, ''));
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function jsonImageUrl(value: unknown): string | undefined {
  const direct = jsonText(value);
  if (direct !== undefined) {
    return direct;
  }
  const record = jsonRecord(value);
  return record === undefined
    ? undefined
    : (jsonText(record['url']) ?? jsonText(record['contentUrl']));
}

function jsonTypes(value: unknown): string[] {
  if (typeof value === 'string') {
    return [value.toLowerCase()];
  }
  if (Array.isArray(value)) {
    return value.flatMap((entry) => jsonTypes(entry));
  }
  return [];
}

function collectJsonLdNodes(value: unknown, nodes: Record<string, unknown>[], depth = 0): void {
  if (depth > 4) {
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      collectJsonLdNodes(entry, nodes, depth + 1);
    }
    return;
  }
  const record = jsonRecord(value);
  if (record === undefined) {
    return;
  }
  nodes.push(record);
  if (record['@graph'] !== undefined) {
    collectJsonLdNodes(record['@graph'], nodes, depth + 1);
  }
}

/**
 * Reads the Store/Organization JSON-LD block Temu renders on store pages.
 *
 * The visible header is heavily hashed and can hydrate late; the structured
 * block is the most stable source for the profile name, logo, description,
 * address and aggregate rating. It never invents an id: store identity still
 * has to come from the URL or an explicit data hook.
 */
function readJsonLdStore(document: Document): JsonLdStoreData | undefined {
  const nodes: Record<string, unknown>[] = [];
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    const raw = script.textContent?.trim();
    if (raw === undefined || raw.length === 0) {
      continue;
    }
    try {
      collectJsonLdNodes(JSON.parse(raw), nodes);
    } catch {
      // A broken marketing snippet must not stop the store extraction.
    }
  }

  const hasType = (candidate: Record<string, unknown>, pattern: RegExp): boolean =>
    jsonTypes(candidate['@type']).some((type) => pattern.test(type));
  const node =
    nodes.find((candidate) => hasType(candidate, /store|onlinestore/)) ??
    nodes.find(
      (candidate) =>
        hasType(candidate, /organization|localbusiness/) &&
        (candidate['aggregateRating'] !== undefined ||
          candidate['address'] !== undefined ||
          candidate['logo'] !== undefined),
    ) ??
    nodes.find(
      (candidate) =>
        candidate['name'] !== undefined &&
        (candidate['aggregateRating'] !== undefined ||
          candidate['logo'] !== undefined ||
          candidate['address'] !== undefined),
    );
  if (node === undefined) {
    return undefined;
  }

  const addressRecord = jsonRecord(node['address']);
  const countryRecord = jsonRecord(addressRecord?.['addressCountry']);
  const addressParts =
    addressRecord === undefined
      ? []
      : [
          jsonText(addressRecord['streetAddress']),
          jsonText(addressRecord['addressLocality']),
          jsonText(addressRecord['addressRegion']),
          jsonText(addressRecord['postalCode']),
          jsonText(addressRecord['addressCountry']) ?? jsonText(countryRecord?.['name']),
        ].filter((part): part is string => part !== undefined);
  const aggregate = jsonRecord(node['aggregateRating']);
  const rating = jsonNumber(aggregate?.['ratingValue']);
  const reviewCount = jsonNumber(aggregate?.['reviewCount'] ?? aggregate?.['ratingCount']);
  const identifier = jsonRecord(node['identifier']);
  const storeId =
    jsonText(node['storeId']) ??
    jsonText(node['mallId']) ??
    jsonText(node['identifier']) ??
    jsonText(identifier?.['value']) ??
    undefined;
  const url = jsonText(node['url']) ?? jsonText(node['@id']);
  const name = jsonText(node['name']);
  const logoUrl = jsonImageUrl(node['logo']) ?? jsonImageUrl(node['image']);
  const description = jsonText(node['description']);
  const country = jsonText(addressRecord?.['addressCountry']) ?? jsonText(countryRecord?.['name']);

  return {
    ...(name === undefined ? {} : { name }),
    ...(logoUrl === undefined ? {} : { logoUrl }),
    ...(description === undefined ? {} : { description }),
    ...(addressParts.length === 0 ? {} : { location: addressParts.join(', ') }),
    ...(country === undefined ? {} : { country }),
    ...(rating === undefined || rating < 0 || rating > 5 ? {} : { rating }),
    ...(reviewCount === undefined || reviewCount < 0
      ? {}
      : { reviewCount: Math.round(reviewCount) }),
    ...(storeId === undefined ? {} : { storeId }),
    ...(url === undefined ? {} : { url }),
  };
}

function cleanStoreName(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const cleaned = collapseWhitespace(raw)
    .replace(/\s*[|–-]\s*Temu\s*$/i, '')
    .trim();
  return cleaned.length > 0 && !/^temu$/i.test(cleaned) ? cleaned : undefined;
}

function storeIdFromUrl(value: string | undefined): string | undefined {
  return value === undefined ? undefined : parseIdentifierFromUrl(value, 'store');
}

function readStoreId(
  document: Document,
  urls: readonly (string | undefined)[],
  jsonLd: JsonLdStoreData | undefined,
): string | undefined {
  for (const url of urls) {
    const id = storeIdFromUrl(url);
    if (id !== undefined) {
      return id;
    }
  }

  const element = queryFirst(document, TEMU_SELECTORS.seller.id);
  const explicit =
    element?.getAttribute('data-store-id') ??
    element?.getAttribute('data-mall-id') ??
    element?.getAttribute('data-id') ??
    undefined;
  if (explicit !== undefined && explicit.trim().length > 0) {
    return explicit.trim();
  }

  return jsonLd?.storeId ?? storeIdFromUrl(jsonLd?.url);
}

function readStoreCount(
  root: ParentNode,
  selector: Selector,
  attributes: readonly string[],
): number | undefined {
  const element = queryFirst(root, selector);
  if (element === undefined) {
    return undefined;
  }
  for (const name of attributes) {
    const parsed = parseReviewCount(element.getAttribute(name) ?? undefined);
    if (parsed !== undefined) {
      return parsed;
    }
  }
  return parseReviewCount(elementText(element));
}

function parseYear(value: string | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const match = /\b((?:19|20)\d{2})\b/.exec(value);
  if (match?.[1] === undefined) {
    return undefined;
  }
  const year = Number(match[1]);
  return Number.isInteger(year) && year >= 1990 && year <= 2100 ? year : undefined;
}

function readJoinedYear(root: ParentNode): { year?: number; display?: string } {
  const element = queryFirst(root, TEMU_SELECTORS.seller.joined);
  if (element === undefined) {
    return {};
  }
  const display = elementText(element);
  const explicit =
    parseYear(element.getAttribute('data-joined-year') ?? undefined) ?? parseYear(display);
  if (explicit !== undefined) {
    return { year: explicit, ...(display === undefined ? {} : { display }) };
  }
  const yearsAgo = /(\d{1,2})\s*(?:\+)?\s*years?\s*(?:ago|on temu)/i.exec(display ?? '');
  if (yearsAgo?.[1] !== undefined) {
    const year = new Date().getUTCFullYear() - Number(yearsAgo[1]);
    if (Number.isInteger(year) && year >= 1990 && year <= 2100) {
      return { year, ...(display === undefined ? {} : { display }) };
    }
  }
  return display === undefined ? {} : { display };
}

function sellerWarnings(fields: ReadonlyArray<readonly [string, unknown]>): string[] {
  return fields
    .filter(([, value]) => value === undefined)
    .map(([name]) => `store: missing ${name}`);
}

function buildResult<T>(
  data: T[],
  sourceUrl: string,
  warnings: string[],
  completeness: number,
): ExtractionResult<T> {
  return {
    data,
    sourceUrl,
    extractedAt: nowIso(),
    completeness,
    warnings,
  };
}

function listingLabel(externalId: string, title: string | undefined, index: number): string {
  return title ?? externalId ?? `result ${index + 1}`;
}

/**
 * Live search titles live in `h2[aria-label]`; the h2 text can include a
 * preceding badge ("Top pick"). The aria-label is the clean product title, so
 * it wins over text content and the trailing "Open in new tab." hint is
 * removed.
 */
function searchCardTitle(card: Element): string | undefined {
  const aria = queryFirst(card, 'h2[aria-label]')?.getAttribute('aria-label') ?? undefined;
  if (aria !== undefined && aria.trim().length > 0) {
    return aria.replace(/\s*,?\s*open in new tab\.?\s*$/i, '');
  }
  return readText(card, TEMU_SELECTORS.search.title);
}

function cardLink(card: Element): string | undefined {
  const nested = queryFirst(card, TEMU_SELECTORS.search.link);
  const nestedHref = nested?.getAttribute('href') ?? undefined;
  const selfHref =
    card.tagName.toLowerCase() === 'a' ? (card.getAttribute('href') ?? undefined) : undefined;
  return nestedHref ?? selfHref;
}

function isSponsoredSearchCard(card: Element): boolean {
  const selector = TEMU_SELECTORS.search.sponsored;
  const candidates = typeof selector === 'string' ? [selector] : selector;
  return candidates.some((candidate) => {
    try {
      return card.matches(candidate) || card.querySelector(candidate) !== null;
    } catch {
      return false;
    }
  });
}

function buildSearchListing(
  card: Element,
  index: number,
  sourceUrl: string,
  warnings: string[],
): { listing?: NormalizedListing; checks: boolean[] } {
  const title = cleanTitle(searchCardTitle(card));
  const url = resolveUrl(cardLink(card), sourceUrl);
  const externalId = card.getAttribute('data-goods-id')?.trim() ?? parseGoodsId(url) ?? undefined;

  const checks = [
    title !== undefined,
    url !== undefined,
    externalId !== undefined,
    false,
    false,
    false,
  ];
  const label = listingLabel(externalId ?? 'unknown', title, index);

  if (title === undefined || url === undefined || externalId === undefined) {
    if (title === undefined) {
      warnings.push(`${label}: title missing`);
    }
    if (url === undefined) {
      warnings.push(`${label}: URL missing`);
    }
    if (externalId === undefined) {
      warnings.push(`${label}: product id missing`);
    }
    return { checks };
  }

  const priceRead = readListingPrice(card, card.ownerDocument, TEMU_SELECTORS.search);
  if (priceRead.price === undefined) {
    warnings.push(`${label}: ${priceRead.warning ?? 'price missing'}`);
  }
  checks[3] = priceRead.price !== undefined;

  const rating = readRating(card, TEMU_SELECTORS.search.rating);
  if (rating === undefined) {
    warnings.push(`${label}: rating missing`);
  }
  checks[4] = rating !== undefined;

  const reviewCount = readReviewCount(
    card,
    TEMU_SELECTORS.search.reviewCount,
    TEMU_SELECTORS.search.rating,
  );
  if (reviewCount === undefined) {
    warnings.push(`${label}: review count missing`);
  }
  checks[5] = reviewCount !== undefined;

  const images = collectImages(card, TEMU_SELECTORS.search.image, sourceUrl);
  const seller = readSeller(card, TEMU_SELECTORS.search.sellerName, TEMU_SELECTORS.search.sellerId);
  const attributes: JsonObject = { goodsId: externalId };

  const listing: NormalizedListing = {
    platform: PLATFORM,
    externalId,
    title,
    url,
    searchPosition: index + 1,
    searchResultType: isSponsoredSearchCard(card) ? 'sponsored' : 'unknown',
    rankKind: 'search_position',
    images,
    attributes,
    ...(priceRead.price === undefined ? {} : { price: priceRead.price }),
    ...(rating === undefined ? {} : { rating }),
    ...(reviewCount === undefined ? {} : { reviewCount }),
    ...(seller === undefined ? {} : { seller }),
    source: {
      sourceUrl,
      collectedAt: nowIso(),
      extractionMethod: 'dom',
    },
  };

  return { listing, checks };
}

/**
 * Product-specific nodes only. A metadata-only SPA shell still has a title,
 * canonical URL and social images, but none of these hooks; treating it as a
 * product would emit a record with a real id and no actual detail data.
 */
const TEMU_PRODUCT_CONTENT_SELECTOR = [
  '[data-goods-id]',
  '[data-testid="product-title"]',
  '[data-testid="product-name"]',
  '[class*="product-title"]',
  '[class*="product-name"]',
  '[data-price]',
  '[data-testid="product-price"]',
  '[class*="product-price"]',
  '[data-testid="product-description"]',
  '[class*="product-description"]',
].join(', ');

function hasProductDetailContent(document: Document): boolean {
  return queryFirst(document, TEMU_PRODUCT_CONTENT_SELECTOR) !== undefined;
}

function buildListingDetail(
  document: Document,
  sourceUrl: string,
  warnings: string[],
): { detail?: ListingDetail; completeness: number } {
  const title = cleanTitle(
    readText(document, TEMU_SELECTORS.product.title) ??
      readMeta(document, TEMU_SELECTORS.product.ogTitle) ??
      document.title,
  );
  const url =
    resolveUrl(readHref(document, TEMU_SELECTORS.product.canonical), sourceUrl) ??
    resolveUrl(readMeta(document, TEMU_SELECTORS.product.ogUrl), sourceUrl) ??
    sourceUrl;
  const externalId =
    readAttribute(document, '[data-goods-id]', 'data-goods-id') ?? parseGoodsId(url);

  if (title === undefined || externalId === undefined) {
    if (title === undefined) {
      warnings.push('product title missing');
    }
    if (externalId === undefined) {
      warnings.push('product id missing');
    }
    return { completeness: 0 };
  }

  const priceRead = readListingPrice(document, document, TEMU_SELECTORS.product);
  if (priceRead.price === undefined) {
    warnings.push(priceRead.warning ?? 'price missing');
  }

  const rating = readRating(document, TEMU_SELECTORS.product.rating);
  if (rating === undefined) {
    warnings.push('rating missing');
  }
  const ratingDistribution = extractRatingDistribution(document, [
    TEMU_SELECTORS.product.ratingDistribution,
  ]);

  const reviewCount = readReviewCount(
    document,
    TEMU_SELECTORS.product.reviewCount,
    TEMU_SELECTORS.product.rating,
  );
  if (reviewCount === undefined) {
    warnings.push('review count missing');
  }

  const images = collectImages(document, TEMU_SELECTORS.product.images, sourceUrl);
  const ogImage = resolveUrl(readMeta(document, TEMU_SELECTORS.product.ogImage), sourceUrl);
  if (ogImage !== undefined && !images.includes(ogImage)) {
    images.push(ogImage);
  }
  if (images.length === 0) {
    warnings.push('product images missing');
  }

  const description =
    readText(document, TEMU_SELECTORS.product.description) ??
    readMeta(document, TEMU_SELECTORS.product.ogDescription);
  const seller = readSeller(
    document,
    TEMU_SELECTORS.product.sellerName,
    TEMU_SELECTORS.product.sellerId,
  );
  const category = readText(document, TEMU_SELECTORS.product.category);
  const timestamp = nowIso();
  const attributes: JsonObject = { goodsId: externalId };

  const detail: ListingDetail = {
    id: `${PLATFORM}-${externalId}`,
    platformId: PLATFORM,
    externalId,
    title,
    url,
    images,
    imageUrls: images,
    attributes,
    firstSeenAt: timestamp,
    lastSeenAt: timestamp,
    ...(description === undefined ? {} : { description }),
    ...(priceRead.price === undefined
      ? {}
      : { price: priceRead.price.amount, currency: priceRead.price.currency }),
    ...(rating === undefined ? {} : { rating }),
    ...(reviewCount === undefined ? {} : { reviewCount }),
    ...(ratingDistribution === undefined ? {} : { ratingDistribution }),
    ...(seller === undefined ? {} : { seller, sellerId: seller.externalId }),
    ...(category === undefined ? {} : { category }),
  };

  const completeness = completenessFrom([
    title !== undefined,
    url !== undefined,
    priceRead.price !== undefined,
    images.length > 0,
    rating !== undefined,
    reviewCount !== undefined,
  ]);

  return { detail, completeness };
}

function buildReview(
  card: Element,
  listingId: string,
  sourceUrl: string,
  warnings: string[],
): { review?: NormalizedReview; checks: boolean[] } {
  const directId = card.getAttribute('data-review-id')?.trim() ?? undefined;
  const rating = readRating(card, TEMU_SELECTORS.reviews.rating);
  const content = readText(card, TEMU_SELECTORS.reviews.content);
  const dateText =
    readAttribute(card, TEMU_SELECTORS.reviews.date, 'datetime') ??
    readText(card, TEMU_SELECTORS.reviews.date);
  const createdAt = parseIsoDate(dateText);

  const externalId =
    directId ??
    `review-${stableHash(
      [listingId, rating ?? '', content ?? '', createdAt ?? '', String(sourceUrl)].join('|'),
    )}`;
  const checks = [
    directId !== undefined,
    rating !== undefined,
    content !== undefined,
    createdAt !== undefined,
  ];
  const label = directId ?? 'review';

  if (directId === undefined) {
    warnings.push(`${label}: review id missing; derived a stable id`);
  }
  if (rating === undefined) {
    warnings.push(`${label}: rating missing`);
  }
  if (content === undefined) {
    warnings.push(`${label}: content missing`);
  }
  if (createdAt === undefined) {
    warnings.push(`${label}: date missing`);
  }

  if (rating === undefined || content === undefined || createdAt === undefined) {
    return { checks };
  }

  const country =
    readAttribute(card, TEMU_SELECTORS.reviews.country, 'data-country') ??
    readText(card, TEMU_SELECTORS.reviews.country);
  const language =
    card.getAttribute('lang') ??
    card.ownerDocument.documentElement.getAttribute('lang') ??
    undefined;
  const collectedAt = nowIso();

  const review: NormalizedReview = {
    id: newId(),
    listingId,
    externalId,
    rating,
    content,
    createdAt,
    collectedAt,
    ...(language === undefined || language.trim().length === 0
      ? {}
      : { language: language.trim() }),
    ...(country === undefined ? {} : { country }),
  };

  return { review, checks };
}

export class TemuAdapter implements PlatformAdapter {
  readonly platform = PLATFORM;
  readonly capabilities = TEMU_CAPABILITIES;

  detectPage(url: string, document: Document): TemuPageContext {
    return pageContext(url, document);
  }

  async extractSearchResults(document: Document): Promise<ExtractionResult<NormalizedListing>> {
    assertNotBlocked(document);
    const sourceUrl = resolvePageUrl(document);
    const cards = queryAll(document, TEMU_SELECTORS.search.resultCards);

    if (cards.length === 0) {
      return {
        ...buildResult([], sourceUrl, ['No search results found on the page'], 0),
        done: true,
      };
    }

    const warnings: string[] = [];
    const checks: boolean[] = [];
    const listings: NormalizedListing[] = [];
    const seen = new Set<string>();

    for (const [index, card] of cards.entries()) {
      const built = buildSearchListing(card, index, sourceUrl, warnings);
      checks.push(...built.checks);

      if (built.listing === undefined || seen.has(built.listing.externalId)) {
        continue;
      }
      seen.add(built.listing.externalId);
      listings.push(built.listing);
    }

    if (listings.length === 0) {
      warnings.push('No search result records could be built from the page');
    }

    const nextUrl = nextSearchUrl(document);
    return {
      ...buildResult(listings, sourceUrl, warnings, completenessFrom(checks)),
      ...(nextUrl === undefined ? {} : { nextUrl }),
    };
  }

  searchPagination(document: Document): SearchPagination {
    // Spec 6.2: Temu search pages prefer incremental scrolling. A stray
    // "next" link (recommendation rail, A/B markup) must not turn the task
    // into multi-page navigation.
    if (queryAll(document, TEMU_SELECTORS.search.resultCards).length === 0) {
      return { mode: 'none' };
    }
    return {
      mode: 'scroll',
      scrollTarget: queryFirst(document, TEMU_SELECTORS.search.scrollContainer) ?? null,
    };
  }

  async extractListingDetail(document: Document): Promise<ExtractionResult<ListingDetail>> {
    assertNotBlocked(document);

    if (!hasProductDetailContent(document)) {
      // The live capture can serve only an app shell. Failing explicitly is
      // safer than emitting a metadata-only record that looks collectable.
      throw new AppError(
        'EXTRACTION_FAILED',
        'Temu product detail did not render (empty SPA shell)',
        {
          retryable: false,
          context: { platform: PLATFORM, pageType: 'listing', reason: 'empty_spa_shell' },
        },
      );
    }

    const sourceUrl = resolvePageUrl(document);
    const warnings: string[] = [];
    const { detail, completeness } = buildListingDetail(document, sourceUrl, warnings);

    return buildResult(detail === undefined ? [] : [detail], sourceUrl, warnings, completeness);
  }

  async extractReviews(document: Document): Promise<ExtractionResult<NormalizedReview>> {
    assertNotBlocked(document);
    const sourceUrl = resolvePageUrl(document);
    const cards = queryAll(document, TEMU_SELECTORS.reviews.cards);

    if (cards.length === 0) {
      // The product document is not Temu's review list. Navigate once to the
      // platform's review path derived from the product id; a redirect back to
      // the homepage is then detected as an unsupported/blocked page instead
      // of being reported as a legitimate zero-review sample.
      const listingId = reviewListingId(document);
      const nextUrl =
        listingId === undefined || /\/reviews(?:\/|$)/i.test(new URL(document.URL).pathname)
          ? undefined
          : `${BASE_URL}goods/${encodeURIComponent(listingId)}/reviews`;
      if (nextUrl !== undefined) {
        return {
          ...buildResult([], sourceUrl, [], 0),
          nextUrl,
        };
      }
      return buildResult([], sourceUrl, ['No review cards found on the page'], 0);
    }

    const listingId = reviewListingId(document);
    if (listingId === undefined) {
      // Never emit a page URL here: reviews without a proven product id cannot
      // be joined and would pollute the detail-page signal bucket.
      return buildResult(
        [],
        sourceUrl,
        ['review cards found but no listing id; skipping unjoinable reviews'],
        0,
      );
    }

    const warnings: string[] = [];
    const checks: boolean[] = [];
    const reviews: NormalizedReview[] = [];

    for (const card of cards) {
      const built = buildReview(card, listingId, sourceUrl, warnings);
      checks.push(...built.checks);
      if (built.review !== undefined) {
        reviews.push(built.review);
      }
    }

    return buildResult(reviews, sourceUrl, warnings, completenessFrom(checks));
  }

  async extractSellerDetail(document: Document): Promise<ExtractionResult<SellerDetail>> {
    assertNotBlocked(document);

    const sourceUrl = resolvePageUrl(document);
    const jsonLd = readJsonLdStore(document);
    const header = queryFirst(document, TEMU_SELECTORS.seller.root);
    const root = header ?? document;
    const canonical = resolveUrl(readHref(document, TEMU_SELECTORS.seller.canonical), sourceUrl);
    const shopUrl = canonical ?? resolveUrl(document.URL, BASE_URL) ?? sourceUrl;
    const externalId = readStoreId(
      document,
      [shopUrl, sourceUrl, canonical, document.URL, jsonLd?.url],
      jsonLd,
    );

    if (externalId === undefined) {
      return buildResult(
        [],
        sourceUrl,
        ['store: cannot determine the store id from the URL or page data'],
        0,
      );
    }

    // Prefer the explicit store-header container so a product card in the
    // store grid can never donate its rating or review count. When the header
    // has not rendered, the JSON-LD block is the trustworthy source.
    const scopedName =
      header === undefined
        ? undefined
        : cleanStoreName(readText(header, TEMU_SELECTORS.seller.name));
    const name = (
      scopedName ??
      cleanStoreName(jsonLd?.name) ??
      (header === undefined
        ? cleanStoreName(readText(document, TEMU_SELECTORS.seller.name))
        : undefined)
    )?.slice(0, 500);

    const logoUrl =
      collectImages(root, TEMU_SELECTORS.seller.logo, shopUrl)[0] ??
      resolveUrl(jsonLd?.logoUrl, shopUrl) ??
      resolveUrl(readMeta(document, TEMU_SELECTORS.seller.ogImage), shopUrl);

    const rating =
      (header === undefined ? undefined : readRating(header, TEMU_SELECTORS.seller.rating)) ??
      jsonLd?.rating;

    const reviewCount =
      (header === undefined
        ? undefined
        : readStoreCount(header, TEMU_SELECTORS.seller.reviewCount, [
            'data-review-count',
            'data-store-review-count',
          ])) ?? jsonLd?.reviewCount;

    const salesCount =
      header !== undefined
        ? readStoreCount(header, TEMU_SELECTORS.seller.salesCount, [
            'data-sales-count',
            'data-store-sales-count',
            'data-store-sold-count',
          ])
        : readStoreCount(
            document,
            '[data-store-sales-count], [data-store-sold-count], [data-sales-count]',
            ['data-sales-count', 'data-store-sales-count', 'data-store-sold-count'],
          );

    const followerCount =
      header !== undefined
        ? readStoreCount(header, TEMU_SELECTORS.seller.followerCount, [
            'data-follower-count',
            'data-store-follower-count',
          ])
        : readStoreCount(
            document,
            '[data-store-follower-count], [data-follower-count], [data-store-followers]',
            ['data-follower-count', 'data-store-follower-count'],
          );

    const listingCount = readStoreCount(root, TEMU_SELECTORS.seller.listingCount, [
      'data-listing-count',
      'data-product-count',
    ]);
    const joined = readJoinedYear(root);
    const description = (
      readText(root, TEMU_SELECTORS.seller.description) ?? jsonLd?.description
    )?.slice(0, 20_000);
    const announcement = readText(root, TEMU_SELECTORS.seller.announcement)?.slice(0, 20_000);
    const country = (readText(root, TEMU_SELECTORS.seller.country) ?? jsonLd?.country)?.slice(
      0,
      200,
    );
    const badges = queryAll(root, TEMU_SELECTORS.seller.badge)
      .map((element) => elementText(element))
      .filter((value): value is string => value !== undefined);
    const salesElement = queryFirst(root, TEMU_SELECTORS.seller.salesCount);
    const salesDisplay = elementText(salesElement);
    const joinedElement = queryFirst(root, TEMU_SELECTORS.seller.joined);
    const joinedDisplay = elementText(joinedElement);

    const warnings = sellerWarnings([
      ['name', name],
      ['logo', logoUrl],
      ['rating', rating],
      ['review count', reviewCount],
      ['sales count', salesCount],
      ['follower count', followerCount],
      ['description', description],
    ]);

    const metadata: JsonObject = {
      ...(badges.length === 0 ? {} : { badges }),
      ...(salesDisplay === undefined ? {} : { salesDisplay }),
      ...(joinedDisplay === undefined ? {} : { joinedDisplay }),
      ...(announcement === undefined ? {} : { announcement }),
    };

    const detail: SellerDetail = {
      id: `${PLATFORM}-seller-${externalId}`,
      platformId: PLATFORM,
      externalId,
      shopUrl,
      ...(name === undefined ? {} : { name }),
      ...(country === undefined ? {} : { country }),
      ...(logoUrl === undefined ? {} : { logoUrl }),
      ...(description === undefined ? {} : { description }),
      ...(announcement === undefined ? {} : { announcement }),
      ...(jsonLd?.location === undefined ? {} : { location: jsonLd.location.slice(0, 300) }),
      ...(rating === undefined ? {} : { rating }),
      ...(reviewCount === undefined ? {} : { reviewCount }),
      ...(salesCount === undefined ? {} : { salesCount }),
      ...(followerCount === undefined ? {} : { followerCount }),
      ...(listingCount === undefined ? {} : { listingCount }),
      ...(joined.year === undefined ? {} : { joinedYear: joined.year }),
      profileUpdatedAt: nowIso(),
      metadata,
    };

    return buildResult(
      [detail],
      sourceUrl,
      warnings,
      completenessFrom([
        name !== undefined,
        externalId.length > 0,
        shopUrl.length > 0,
        logoUrl !== undefined,
        rating !== undefined,
        reviewCount !== undefined,
        salesCount !== undefined,
        followerCount !== undefined,
      ]),
    );
  }
}

export const temuAdapter = new TemuAdapter();
