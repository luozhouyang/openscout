import type {
  JsonObject,
  ListingDetail,
  NormalizedListing,
  NormalizedReview,
  SellerDetail,
} from '@product-scout/contracts';
import { AppError, canonicalizeUrl, newId, nowIso } from '@product-scout/shared';

import type {
  ExtractionResult,
  PageBlock,
  PageContext,
  PageType,
  PlatformAdapter,
  SearchPagination,
} from '../base/adapter';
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
} from './selectors';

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
  getSellerDetail: false,
  getReviews: true,
  getSearchMetrics: false,
  getSalesMetrics: false,
} as const satisfies TemuCapabilities;

export type TemuBlockReason = 'captcha' | 'forbidden';

export interface TemuPageContext extends PageContext {
  platform: string;
  url: string;
  pageType: PageType;
  detectedAt: string;
  /** Present when the page is an anti-bot or access-denied interstitial. */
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
  if (path.startsWith('/store/') || path.startsWith('/shop/') || path.startsWith('/mall/')) {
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
const FORBIDDEN_TEXT =
  /(forbidden|access denied|request blocked|too many requests|page (is )?blocked)/i;
const FORBIDDEN_STATUS_TITLE = /^\s*(403|429)\b/i;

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
  if (FORBIDDEN_TEXT.test(marker) || /\b(403|429)\b/.test(marker)) {
    return 'forbidden';
  }
  return undefined;
}

/**
 * Reads title/heading and dedicated error landmarks from the rendered page.
 * Body text is not scanned: a product model number or marketing phrase must
 * not turn a legitimate page into a blocked page.
 */
export function detectTemuBlockReason(document: Document): TemuBlockReason | undefined {
  const title = collapseWhitespace(document.title ?? '');
  const heading = collapseWhitespace(queryFirst(document, 'h1')?.textContent ?? '');

  if (CAPTCHA_TEXT.test(title) || CAPTCHA_TEXT.test(heading)) {
    return 'captcha';
  }
  if (
    FORBIDDEN_TEXT.test(title) ||
    FORBIDDEN_STATUS_TITLE.test(title) ||
    FORBIDDEN_TEXT.test(heading)
  ) {
    return 'forbidden';
  }

  if (queryFirst(document, TEMU_SELECTORS.block.elements) !== undefined) {
    return 'captcha';
  }

  const errorLandmark = queryFirst(document, TEMU_SELECTORS.block.errorElements);
  return errorLandmark === undefined ? undefined : landmarkBlockReason(errorLandmark);
}

function temuBlockInfo(reason: TemuBlockReason): PageBlock {
  return {
    code: reason === 'captcha' ? 'CAPTCHA' : 'FORBIDDEN',
    reason,
    message: `Temu page is blocked (${reason})`,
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
 * registry skips them; direct extractor callers get `EXTRACTION_FAILED`
 * instead of empty or fabricated data. Captcha is treated as transient.
 */
function assertNotBlocked(document: Document): void {
  const reason = detectTemuBlockReason(document);
  if (reason === undefined) {
    return;
  }

  throw new AppError('EXTRACTION_FAILED', `Temu page is blocked (${reason})`, {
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

  const direct = /^[A-Za-z0-9_-]+$/.test(trimmed) ? trimmed : undefined;
  if (direct !== undefined) {
    return direct;
  }

  try {
    const url = new URL(trimmed, BASE_URL);
    if (kind === 'goods') {
      const pathMatch = url.pathname.match(/\/(?:goods|product)\/([^/?#]+)/i);
      if (pathMatch?.[1] !== undefined) {
        return stripHtmlSuffix(decodeURIComponent(pathMatch[1]));
      }
      const legacyMatch = url.pathname.match(/-g-([^/?#]+)/i);
      if (legacyMatch?.[1] !== undefined) {
        return stripHtmlSuffix(decodeURIComponent(legacyMatch[1]));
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

    const pathMatch = url.pathname.match(/\/(?:store|shop|mall)\/([^/?#]+)/i);
    if (pathMatch?.[1] !== undefined) {
      return stripHtmlSuffix(decodeURIComponent(pathMatch[1]));
    }
    const parameter = url.searchParams.get('store_id') ?? url.searchParams.get('seller_id');
    return parameter !== null && parameter.length > 0 ? parameter : undefined;
  } catch {
    return undefined;
  }
}

function parseGoodsId(value: string | undefined): string | undefined {
  return parseIdentifierFromUrl(value, 'goods');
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

function cardLink(card: Element): string | undefined {
  const nested = queryFirst(card, TEMU_SELECTORS.search.link);
  const nestedHref = nested?.getAttribute('href') ?? undefined;
  const selfHref =
    card.tagName.toLowerCase() === 'a' ? (card.getAttribute('href') ?? undefined) : undefined;
  return nestedHref ?? selfHref;
}

function buildSearchListing(
  card: Element,
  index: number,
  sourceUrl: string,
  warnings: string[],
): { listing?: NormalizedListing; checks: boolean[] } {
  const title = cleanTitle(readText(card, TEMU_SELECTORS.search.title));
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
    platform: PLATFORM,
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
      return buildResult([], sourceUrl, ['No review cards found on the page'], 0);
    }

    const listingId =
      readAttribute(document, TEMU_SELECTORS.reviews.listingId, 'data-listing-id') ??
      parseGoodsId(
        readHref(document, TEMU_SELECTORS.reviews.canonical) ??
          (queryFirst(document, TEMU_SELECTORS.reviews.listingId) !== undefined
            ? undefined
            : sourceUrl),
      ) ??
      sourceUrl;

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

  async extractSellerDetail(_document: Document): Promise<ExtractionResult<SellerDetail>> {
    return Promise.reject(
      new AppError('NOT_IMPLEMENTED', 'Temu seller extraction is not supported', {
        context: { capability: 'getSellerDetail' },
      }),
    );
  }
}

export const temuAdapter = new TemuAdapter();
