import type {
  ListingDetail,
  NormalizedListing,
  NormalizedReview,
  SellerDetail,
} from '@product-scout/contracts';
import { AppError } from '@product-scout/shared';

import { completeness, mergeTallies, tally, type FieldTally } from '../../extractors/completeness';
import {
  absoluteUrl,
  attr,
  parseCount,
  queryAllPriority,
  queryFirst,
  text,
} from '../../extractors/dom';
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
} from '../../extractors/fields';
import type {
  ExtractionResult,
  PageContext,
  PageType,
  PlatformAdapter,
  SearchPagination,
} from '../base/adapter';
import { etsySelectors } from './selectors';

const PLATFORM = 'etsy';
const EXTRACTION_METHOD = 'dom-selector';

export const ETSY_URL_PATTERN = 'https://www.etsy.com/*';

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

function detectPage(url: string, document: Document): PageContext {
  let pageType = detectEtsyPageType(url);

  if (pageType === 'unknown') {
    try {
      const host = new URL(url).hostname;
      pageType = isEtsyHost(host) ? pageTypeFromDocument(document) : 'unknown';
    } catch {
      pageType = 'unknown';
    }
  }

  return {
    platform: PLATFORM,
    url,
    pageType,
    detectedAt: new Date().toISOString(),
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
  '.v2-listing-card__price, [data-buy-box-region="price"], [data-price-container]';
const COMPARE_AT_SELECTOR =
  's, del, [class*="strikethrough"], [class*="compare-at"], [data-compare-at-price]';

function isBareAmount(value: string): boolean {
  return !/[€£¥￥₹₩₽₺$]/.test(value) && /^[\d.,\u00a0\u202f\s]+$/.test(value);
}

function stripCompareAt(element: Element): string {
  const clone = element.cloneNode(true) as Element;
  for (const compareAt of clone.querySelectorAll(COMPARE_AT_SELECTOR)) {
    compareAt.remove();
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

  let value = text(element);
  if (value.length === 0) {
    return attr(element, 'data-price-value') ?? attr(element, 'data-price');
  }

  if (isBareAmount(value)) {
    const container = element.closest(PRICE_CONTAINER_SELECTOR) ?? element.parentElement;
    if (container !== null) {
      const combined = stripCompareAt(container);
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
    const stripped = stripCompareAt(element);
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

  return parsePrice(raw, hint);
}

/**
 * Stops extraction when Etsy serves a captcha, an access-denied page or a
 * bot-check interstitial. The task engine treats the error as terminal for the
 * task rather than trying to bypass the control.
 */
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

function assertReadablePage(document: Document, pageType: string): void {
  const title = (document.title ?? '').toLowerCase();
  const errorContainer = queryFirst(
    document,
    '#captcha-container, [data-testid="captcha"], .captcha-container, iframe[src*="captcha"], [data-page="error"], [data-error-code], .error-page',
  );
  const errorText = (errorContainer?.textContent ?? '').toLowerCase();
  const combined = `${title} ${errorText}`;

  const captcha =
    queryFirst(
      document,
      '#captcha-container, [data-testid="captcha"], .captcha-container, iframe[src*="captcha"]',
    ) !== null;
  const forbidden =
    queryFirst(document, '[data-error-code="403"], [data-error-code="429"]') !== null;
  const challenge =
    /just a moment|verify you are human|checking your browser|access denied|403 forbidden|too many requests/.test(
      combined,
    );

  if (captcha || forbidden || challenge) {
    throw new AppError('EXTRACTION_FAILED', 'Etsy returned a blocked or interstitial page', {
      retryable: true,
      context: {
        platform: PLATFORM,
        pageType,
        reason: captcha ? 'captcha' : forbidden ? 'access_denied' : 'challenge',
      },
    });
  }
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
  const direct = attr(item, 'data-review-id');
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
 * Etsy adapter for search, listing, shop and review pages.
 *
 * Extraction is selector-driven and field-by-field: a missing optional field is
 * omitted with a warning, while blocked pages fail with `EXTRACTION_FAILED`.
 * Nothing is defaulted to zero or an empty string.
 */
export class EtsyAdapter implements PlatformAdapter {
  readonly platform = PLATFORM;

  detectPage(url: string, document: Document): PageContext {
    return detectPage(url, document);
  }

  async extractSearchResults(document: Document): Promise<ExtractionResult<NormalizedListing>> {
    assertReadablePage(document, 'search');

    const extractedAt = new Date().toISOString();
    const sourceUrl = pageSourceUrl(document);
    const base = documentBase(document);
    const hint = currencyHint(document);
    const cards = queryAllPriority(document, etsySelectors.searchResult.item);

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

    cards.forEach((card, index) => {
      const scope = `search result ${index + 1}`;
      const title = readFieldRaw(card, etsySelectors.searchResult.title);
      const url = normalizeListingUrl(readFieldRaw(card, etsySelectors.searchResult.url), base);
      const externalId =
        listingExternalIdFromUrl(url) ?? attr(card, 'data-listing-id') ?? undefined;
      const price = readPrice(card, etsySelectors.searchResult.price, hint);
      const shop = readFieldRaw(card, etsySelectors.searchResult.shop);
      const shopHref = readFieldRaw(card, etsySelectors.searchResult.shopUrl);
      const shopUrl = normalizeShopUrl(shopHref, base);
      const shopExternalId = shopExternalIdFromUrl(shopUrl ?? shopHref);
      const image = normalizeImageUrl(readFieldRaw(card, etsySelectors.searchResult.image), base);
      const rating = readRating(card, etsySelectors.searchResult.rating);
      const reviewCountRaw = readFieldRaw(card, etsySelectors.searchResult.reviewCount);
      const reviewCount = reviewCountRaw === undefined ? undefined : parseCount(reviewCountRaw);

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
    const rating = readRating(document, etsySelectors.listing.rating);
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
    assertReadablePage(document, 'shop');

    const extractedAt = new Date().toISOString();
    const sourceUrl = pageSourceUrl(document);
    const base = documentBase(document);
    const name = optionalText(readFieldRaw(document, etsySelectors.shop.name));
    const shopUrl =
      normalizeShopUrl(canonicalHref(document), base) ?? normalizeShopUrl(document.URL, base);
    const externalId =
      shopExternalIdFromUrl(shopUrl) ?? shopExternalIdFromUrl(canonicalHref(document)) ?? name;
    const country = optionalText(readFieldRaw(document, etsySelectors.shop.country));
    const listingCountRaw = readFieldRaw(document, etsySelectors.shop.listingCount);
    const listingCount = listingCountRaw === undefined ? undefined : parseCount(listingCountRaw);
    const rating = readRating(document, etsySelectors.shop.rating);
    const warnings = missingFieldWarnings('shop', [
      ['name', name],
      ['external id', externalId],
      ['country', country],
      ['listing count', listingCount],
      ['rating', rating],
    ]);

    if (externalId === undefined) {
      return { data: [], sourceUrl, extractedAt, completeness: 0, warnings };
    }

    const total = tally([name, externalId, shopUrl]);
    const detail: SellerDetail = {
      id: buildEntityId(PLATFORM, 'seller', externalId),
      platform: PLATFORM,
      externalId,
      ...(name === undefined ? {} : { name }),
      ...(country === undefined ? {} : { country }),
      ...(shopUrl === undefined ? {} : { shopUrl }),
      ...(listingCount === undefined ? {} : { listingCount }),
      ...(rating === undefined ? {} : { rating }),
      metadata: {},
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
      const rating = readRating(item, etsySelectors.reviews.rating);
      const content = optionalText(readFieldRaw(item, etsySelectors.reviews.content));
      const dateRaw = readFieldRaw(item, etsySelectors.reviews.date);
      const createdAt = parseIsoDate(dateRaw);
      const author = optionalText(readFieldRaw(item, etsySelectors.reviews.author));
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
