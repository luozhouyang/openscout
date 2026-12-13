/**
 * Field extraction helpers shared by marketplace adapters.
 *
 * The price parser intentionally mirrors the rules in
 * `packages/data-engine/src/normalization/price-parser.ts` instead of importing
 * the data engine into a content script. Keep the two in sync: same currency
 * markers, the same decimal-separator decision, and the same refusal to parse
 * text that carries no currency signal.
 */
import { canonicalizeUrl } from '@product-scout/shared';

import type { FieldSelector } from '../adapters/base/selectors.ts';
import { absoluteUrl, attr, parseRating, queryFirst, text } from './dom.ts';

export interface ParsedPrice {
  amount: number;
  currency: string;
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

const SYMBOL_CURRENCIES: Array<[string, string]> = [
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

const CURRENCY_SYMBOL_PATTERN = /US\$|CA\$|C\$|A\$|AU\$|NZ\$|R\$|MX\$|HK\$|S\$|[€£¥￥₹₩₽₺$]/g;

/**
 * After removing currency symbols/codes, digits and grouping separators, no
 * letters may remain. This prevents promo copy such as "Save 20% off" or
 * "4.9 out of 5 stars" from being interpreted as a price.
 */
function hasOnlyCurrencyTokens(value: string): boolean {
  const withoutSymbols = value.replace(CURRENCY_SYMBOL_PATTERN, ' ');
  const withoutCodes = withoutSymbols.replace(/\b[A-Za-z]{3}\b/g, (token) =>
    CURRENCY_CODES.has(token.toUpperCase()) ? ' ' : token,
  );
  return withoutCodes.replace(/[\d.,\s]/g, '').length === 0;
}

/**
 * Counts independent numeric runs. Whitespace-separated groups are treated as
 * separate numbers; only non-breaking spaces may group thousands. Multiple
 * runs mean the text is a price range, sale pair or promo line, not one price.
 */
function numericRunCount(value: string): number {
  return (value.match(/\d[\d.,\u00a0\u202f]*/g) ?? []).length;
}

const ZERO_DECIMAL_CURRENCIES = new Set(['JPY', 'KRW']);
const COMMA_DECIMAL_CURRENCIES = new Set(['EUR', 'BRL', 'TRY', 'PLN', 'SEK', 'NOK', 'DKK', 'RUB']);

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

/** Parses a marketplace price, refusing text without a currency signal. */
export function parsePrice(raw: string, currencyHint?: string): ParsedPrice | undefined {
  if (typeof raw !== 'string') {
    return undefined;
  }

  const value = raw.trim();
  if (value.length === 0) {
    return undefined;
  }

  if (value.includes('%') || numericRunCount(value) !== 1) {
    return undefined;
  }

  const normalizedHint = currencyHint?.trim().toUpperCase();
  const hinted =
    normalizedHint !== undefined && CURRENCY_CODES.has(normalizedHint) ? normalizedHint : undefined;

  const code = currencyFromCode(value);
  const symbol = currencyFromSymbol(value);
  const currency = code ?? symbol ?? hinted;

  if (currency === undefined || !hasOnlyCurrencyTokens(value)) {
    return undefined;
  }

  const amountText = value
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

export function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

export function optionalText(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const collapsed = collapseWhitespace(value);
  return collapsed.length > 0 ? collapsed : undefined;
}

function isEtsyHost(hostname: string): boolean {
  return hostname.toLowerCase() === 'www.etsy.com';
}

/**
 * Etsy regionalizes paths with a locale prefix (`/uk/listing/...`,
 * `/de/shop/...`, `/en-gb/...`). The prefix is presentation, not identity, so
 * canonicalizers accept one prefix and strip it.
 */
const LISTING_PATH_PATTERN = /^(?:\/[a-z]{2}(?:[-_][a-z]{2})?)?\/listing\/(\d+)/i;
const SHOP_PATH_PATTERN = /^(?:\/[a-z]{2}(?:[-_][a-z]{2})?)?\/shop\/([^/]+)/i;

/**
 * Canonicalizes a listing reference to the stable `/listing/<id>` form so card
 * tracking parameters, slugs and review anchors do not create duplicates.
 */
export function normalizeListingUrl(
  raw: string | null | undefined,
  base?: string | null,
): string | undefined {
  const resolved = absoluteUrl(raw, base);
  if (resolved === undefined) {
    return undefined;
  }

  let url: URL;
  try {
    url = new URL(resolved);
  } catch {
    return undefined;
  }

  if (!isEtsyHost(url.hostname)) {
    return undefined;
  }

  const match = LISTING_PATH_PATTERN.exec(url.pathname);
  return match?.[1] === undefined ? undefined : `https://www.etsy.com/listing/${match[1]}`;
}

/** Canonicalizes a shop reference to `https://www.etsy.com/shop/<slug>`. */
export function normalizeShopUrl(
  raw: string | null | undefined,
  base?: string | null,
): string | undefined {
  const resolved = absoluteUrl(raw, base);
  if (resolved === undefined) {
    return undefined;
  }

  let url: URL;
  try {
    url = new URL(resolved);
  } catch {
    return undefined;
  }

  if (!isEtsyHost(url.hostname)) {
    return undefined;
  }

  const match = SHOP_PATH_PATTERN.exec(url.pathname);
  const slug = match?.[1];
  return slug === undefined ? undefined : `https://www.etsy.com/shop/${slug}`;
}

/**
 * Removes query strings and fragments from image URLs. Etsy signs image
 * variants with query parameters and those signatures change between page
 * renders; the path alone identifies the asset for our purposes.
 */
export function normalizeImageUrl(
  raw: string | null | undefined,
  base?: string | null,
): string | undefined {
  const resolved = absoluteUrl(raw, base);
  if (resolved === undefined) {
    return undefined;
  }

  let url: URL;
  try {
    url = new URL(resolved);
  } catch {
    return undefined;
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return undefined;
  }

  url.hash = '';
  url.search = '';
  return url.toString();
}

/** Extracts the numeric Etsy listing id from any listing URL shape. */
export function listingExternalIdFromUrl(raw: string | null | undefined): string | undefined {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  return /\/listing\/(\d+)/.exec(raw)?.[1];
}

/** Extracts the shop slug from an Etsy shop URL. */
export function shopExternalIdFromUrl(raw: string | null | undefined): string | undefined {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  const match = /\/shop\/([^/?#]+)/.exec(raw);
  const slug = match?.[1];
  if (slug === undefined) {
    return undefined;
  }
  try {
    return decodeURIComponent(slug);
  } catch {
    return slug;
  }
}

const MONTHS: Readonly<Record<string, number>> = {
  jan: 0,
  feb: 1,
  mar: 2,
  apr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  aug: 7,
  sep: 8,
  oct: 9,
  nov: 10,
  dec: 11,
};

const DAY_MONTH_YEAR = /^(\d{1,2})\s+([A-Za-z]+),?\s+(\d{4})$/;
const MONTH_DAY_YEAR = /^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})$/;

function monthIndex(name: string): number | undefined {
  return MONTHS[name.slice(0, 3).toLowerCase()];
}

/**
 * Date-only text has no timezone. Reading it through `Date.parse` interprets
 * it as local midnight, so the UTC date can drift a day for users east of UTC.
 * Anchor these forms at 12:00 UTC instead: it keeps the calendar day stable in
 * every timezone band Etsy renders.
 */
function parseDateOnlyUtc(value: string): string | null | undefined {
  const dayFirst = DAY_MONTH_YEAR.exec(value);
  const monthFirst = dayFirst === null ? MONTH_DAY_YEAR.exec(value) : null;

  // `undefined` means "not a date-only form"; `null` means the form matched but
  // the calendar date is invalid and must not fall through to Date.parse.
  if (dayFirst === null && monthFirst === null) {
    return undefined;
  }

  let year: number;
  let month: number | undefined;
  let day: number;

  if (dayFirst !== null) {
    day = Number(dayFirst[1]);
    month = monthIndex(dayFirst[2] ?? '');
    year = Number(dayFirst[3]);
  } else {
    month = monthIndex(monthFirst?.[1] ?? '');
    day = Number(monthFirst?.[2]);
    year = Number(monthFirst?.[3]);
  }

  if (month === undefined) {
    return null;
  }

  const timestamp = Date.UTC(year, month, day, 12);
  const date = new Date(timestamp);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month || date.getUTCDate() !== day) {
    return null;
  }
  return date.toISOString();
}

/** Parses a visible or machine-readable date and normalizes it to ISO-8601. */
export function parseIsoDate(raw: string | null | undefined): string | undefined {
  const value = raw?.trim();
  if (value === undefined || value.length === 0) {
    return undefined;
  }

  const dateOnly = parseDateOnlyUtc(value);
  if (dateOnly === null) {
    return undefined;
  }
  if (dateOnly !== undefined) {
    return dateOnly;
  }

  const timestamp = Date.parse(value);
  if (Number.isNaN(timestamp)) {
    return undefined;
  }
  return new Date(timestamp).toISOString();
}

/** Stable id for records produced by DOM extraction. */
export function buildEntityId(platform: string, kind: string, externalId: string): string {
  return `${platform}-${kind}-${externalId}`;
}

/** FNV-1a hash used for deterministic fallback ids when Etsy omits one. */
export function stableHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

const DATA_VALUE_ATTRIBUTES = [
  'data-value',
  'data-text',
  'data-count',
  'data-rating',
  'data-review-count',
  'data-listing-count',
  'data-shop-country',
  'data-price-value',
  'data-price',
  'data-src',
];

/** Finds the first matching element for a field selector in priority order. */
export function findFieldElement(root: ParentNode, field: FieldSelector): Element | null {
  return queryFirst(root, field.selector);
}

/**
 * Reads the raw string for a field.
 *
 * An explicit attribute wins (for example `href`), then visible text, then
 * common `data-*` mirrors that Etsy uses when text is rendered by script. For
 * attribute-based fields a text fallback is still allowed so a `<time>` without
 * `datetime` can fall back to its visible date.
 */
export function readFieldRaw(
  root: ParentNode,
  field: FieldSelector | undefined,
): string | undefined {
  if (field === undefined) {
    return undefined;
  }

  const element = findFieldElement(root, field);
  if (element === null) {
    return undefined;
  }

  if (field.attribute !== undefined) {
    const explicit = attr(element, field.attribute);
    if (explicit !== undefined) {
      return explicit;
    }
  } else {
    const visible = text(element);
    if (visible.length > 0) {
      return visible;
    }
  }

  for (const name of DATA_VALUE_ATTRIBUTES) {
    const value = attr(element, name);
    if (value !== undefined) {
      return value;
    }
  }

  if (field.attribute !== undefined) {
    const visible = text(element);
    if (visible.length > 0) {
      return visible;
    }
  }

  return undefined;
}

/**
 * Ratings are often exposed through `aria-label` rather than text, so they get
 * a dedicated reader instead of the generic field transform.
 */
export function readRating(root: ParentNode, field: FieldSelector | undefined): number | undefined {
  if (field === undefined) {
    return undefined;
  }

  const element = findFieldElement(root, field);
  if (element === null) {
    return undefined;
  }

  const raw =
    field.attribute !== undefined
      ? attr(element, field.attribute)
      : (attr(element, 'data-rating') ?? attr(element, 'aria-label') ?? text(element));
  return raw === undefined ? undefined : parseRating(raw);
}

/** Tracks the last-known canonical URL for a captured page. */
export function pageSourceUrl(document: Document): string {
  const canonical = attr(document.querySelector('link[rel="canonical"]'), 'href');
  const resolved = absoluteUrl(canonical, document.baseURI);
  if (resolved !== undefined) {
    return canonicalizeUrl(resolved);
  }

  const url = document.URL;
  if (url && url !== 'about:blank') {
    return canonicalizeUrl(url);
  }

  return '';
}
