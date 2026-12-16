import { isAppError, type AppErrorCode } from '@product-scout/shared';

import type { PageBlock, PageType, PlatformAdapter } from '@product-scout/contracts';
import type { AdapterRegistry } from '../../../adapters/base/registry';
import { platformForUrl } from '../../../platforms/catalog';
import { blockForDetection, detectPage } from './page-detector.ts';

/**
 * Current-page extraction probe for the popup's "test this page" dev action.
 *
 * The probe deliberately reuses the real adapter through the registry and then
 * calls the same extract method a collection phase would use. It returns only a
 * bounded field summary: never full records, never persistence. This makes it
 * safe to run against a real, possibly logged-in page from the popup.
 */

/** Popup -> content: probe the current document and return a field summary. */
export const PLATFORM_PROBE_MESSAGE = 'platform.probe';

/** Bounded item count in one probe response. */
export const PLATFORM_PROBE_MAX_ITEMS = 60;

export const PROBE_FIELDS = [
  'id',
  'title',
  'price',
  'currency',
  'rating',
  'reviewCount',
  'image',
  'url',
  'seller',
] as const;

export type ProbeField = (typeof PROBE_FIELDS)[number];

/** Number of probed items that carried a usable value for each field. */
export type ProbeCoverage = Record<ProbeField, number>;

/** One summarized item. Full adapter records are never returned. */
export interface ProbeItem {
  id: string;
  title: string;
  price: number | null;
  currency: string | null;
  rating: number | null;
  reviewCount: number | null;
  /** True when the item had at least one image URL. */
  image: boolean;
  url: string | null;
  seller: string | null;
}

export type ProbePageType = Extract<PageType, 'search' | 'listing' | 'seller'>;

/** Successful probe. `completeness` is the adapter's own 0..1 score. */
export interface PlatformProbeSuccess {
  ok: true;
  platform: string;
  pageType: ProbePageType;
  items: ProbeItem[];
  completeness: number;
  coverage: ProbeCoverage;
  warnings: string[];
}

/** Stable probe-level block kind, independent of the localized message. */
export type PlatformProbeBlocked = 'captcha' | 'forbidden' | 'rate_limited' | 'access_denied';

/** Stable failure; the popup localizes `errorCode`/`reason`/`blocked`. */
export interface PlatformProbeFailure {
  ok: false;
  errorCode: AppErrorCode;
  message: string;
  retryable: boolean;
  reason?: string;
  /** Present when the failure is an anti-bot/access-restriction page. */
  blocked?: PlatformProbeBlocked;
}

export type PlatformProbeResponse = PlatformProbeSuccess | PlatformProbeFailure;

export interface PlatformProbeRequest {
  type: typeof PLATFORM_PROBE_MESSAGE;
}

const MAX_TITLE_LENGTH = 160;
const MAX_ID_LENGTH = 200;
const MAX_URL_LENGTH = 2_048;
const MAX_SELLER_LENGTH = 120;
const MAX_WARNINGS = 50;
const MAX_WARNING_LENGTH = 300;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isPlatformProbeMessage(value: unknown): value is PlatformProbeRequest {
  return isRecord(value) && value['type'] === PLATFORM_PROBE_MESSAGE;
}

function isProbeItem(value: unknown): value is ProbeItem {
  return (
    isRecord(value) &&
    typeof value['id'] === 'string' &&
    typeof value['title'] === 'string' &&
    (value['price'] === null || typeof value['price'] === 'number') &&
    (value['currency'] === null || typeof value['currency'] === 'string') &&
    (value['rating'] === null || typeof value['rating'] === 'number') &&
    (value['reviewCount'] === null || typeof value['reviewCount'] === 'number') &&
    typeof value['image'] === 'boolean' &&
    (value['url'] === null || typeof value['url'] === 'string') &&
    (value['seller'] === null || typeof value['seller'] === 'string')
  );
}

/** Validates the content response before the popup renders it. */
export function isPlatformProbeResponse(value: unknown): value is PlatformProbeResponse {
  if (!isRecord(value)) {
    return false;
  }
  if (value['ok'] === false) {
    return (
      typeof value['errorCode'] === 'string' &&
      typeof value['message'] === 'string' &&
      typeof value['retryable'] === 'boolean' &&
      (value['reason'] === undefined || typeof value['reason'] === 'string') &&
      (value['blocked'] === undefined ||
        value['blocked'] === 'captcha' ||
        value['blocked'] === 'forbidden' ||
        value['blocked'] === 'rate_limited' ||
        value['blocked'] === 'access_denied')
    );
  }
  if (value['ok'] !== true || !isRecord(value['coverage'])) {
    return false;
  }
  const coverage = value['coverage'];
  return (
    typeof value['platform'] === 'string' &&
    (value['pageType'] === 'search' ||
      value['pageType'] === 'listing' ||
      value['pageType'] === 'seller') &&
    Array.isArray(value['items']) &&
    value['items'].every((item) => isProbeItem(item)) &&
    typeof value['completeness'] === 'number' &&
    PROBE_FIELDS.every(
      (field) =>
        typeof coverage[field] === 'number' &&
        Number.isSafeInteger(coverage[field]) &&
        coverage[field] >= 0,
    ) &&
    Array.isArray(value['warnings']) &&
    value['warnings'].every((warning) => typeof warning === 'string')
  );
}

function readString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function readNumber(
  record: Record<string, unknown>,
  key: string,
  integer = false,
): number | undefined {
  const value = record[key];
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return undefined;
  }
  return integer ? Math.trunc(value) : value;
}

function readPrice(record: Record<string, unknown>): number | undefined {
  const direct = readNumber(record, 'price');
  if (direct !== undefined) {
    return direct;
  }
  const price = record['price'];
  if (!isRecord(price)) {
    return undefined;
  }
  return readNumber(price, 'amount');
}

function readCurrency(record: Record<string, unknown>): string | undefined {
  const direct = readString(record, 'currency');
  if (direct !== undefined) {
    return direct.toUpperCase();
  }
  const price = record['price'];
  if (!isRecord(price)) {
    return undefined;
  }
  return readString(price, 'currency')?.toUpperCase();
}

function readSeller(record: Record<string, unknown>): string | undefined {
  const seller = record['seller'];
  if (isRecord(seller)) {
    return readString(seller, 'name') ?? readString(seller, 'externalId');
  }
  // A seller-detail record has no nested seller object.
  return readString(record, 'name');
}

function hasImage(record: Record<string, unknown>): boolean {
  for (const key of ['images', 'imageUrls']) {
    const value = record[key];
    if (
      Array.isArray(value) &&
      value.some((entry) => typeof entry === 'string' && entry.length > 0)
    ) {
      return true;
    }
  }
  return false;
}

function truncate(value: string | undefined, limit: number): string | null {
  if (value === undefined) {
    return null;
  }
  return value.length <= limit ? value : value.slice(0, limit);
}

function summarize(record: unknown): ProbeItem {
  if (!isRecord(record)) {
    return {
      id: '',
      title: '',
      price: null,
      currency: null,
      rating: null,
      reviewCount: null,
      image: false,
      url: null,
      seller: null,
    };
  }
  return {
    id: truncate(readString(record, 'externalId') ?? readString(record, 'id'), MAX_ID_LENGTH) ?? '',
    title:
      truncate(readString(record, 'title') ?? readString(record, 'name'), MAX_TITLE_LENGTH) ?? '',
    price: readPrice(record) ?? null,
    currency: readCurrency(record) ?? null,
    rating: readNumber(record, 'rating') ?? null,
    reviewCount: readNumber(record, 'reviewCount', true) ?? null,
    image: hasImage(record),
    url: truncate(readString(record, 'url') ?? readString(record, 'shopUrl'), MAX_URL_LENGTH),
    seller: truncate(readSeller(record), MAX_SELLER_LENGTH),
  };
}

function coverageOf(items: readonly ProbeItem[]): ProbeCoverage {
  const coverage: ProbeCoverage = {
    id: 0,
    title: 0,
    price: 0,
    currency: 0,
    rating: 0,
    reviewCount: 0,
    image: 0,
    url: 0,
    seller: 0,
  };
  for (const item of items) {
    if (item.id.length > 0) coverage.id += 1;
    if (item.title.length > 0) coverage.title += 1;
    if (item.price !== null) coverage.price += 1;
    if (item.currency !== null) coverage.currency += 1;
    if (item.rating !== null) coverage.rating += 1;
    if (item.reviewCount !== null) coverage.reviewCount += 1;
    if (item.image) coverage.image += 1;
    if (item.url !== null) coverage.url += 1;
    if (item.seller !== null) coverage.seller += 1;
  }
  return coverage;
}

function failure(
  errorCode: AppErrorCode,
  message: string,
  retryable: boolean,
  reason?: string,
  blocked?: PlatformProbeBlocked,
): PlatformProbeFailure {
  return {
    ok: false,
    errorCode,
    message,
    retryable,
    ...(reason === undefined ? {} : { reason }),
    ...(blocked === undefined ? {} : { blocked }),
  };
}

function blockedKind(block: PageBlock): PlatformProbeBlocked {
  if (block.code === 'CAPTCHA' || block.reason === 'captcha' || block.reason === 'challenge') {
    return 'captcha';
  }
  if (block.code === 'RATE_LIMITED' || block.reason === 'rate_limited') {
    return 'rate_limited';
  }
  return block.reason === 'access_denied' ? 'access_denied' : 'forbidden';
}

function isBlockCode(code: string): code is 'CAPTCHA' | 'FORBIDDEN' | 'RATE_LIMITED' | 'BLOCKED' {
  return (
    code === 'CAPTCHA' || code === 'FORBIDDEN' || code === 'RATE_LIMITED' || code === 'BLOCKED'
  );
}

/**
 * Normalizes adapter errors that still use `EXTRACTION_FAILED` + reason into
 * the stable block code the popup and pacing understand.
 */
function blockCodeFromError(
  code: string,
  reason: string | undefined,
): 'CAPTCHA' | 'FORBIDDEN' | 'RATE_LIMITED' | 'BLOCKED' | undefined {
  if (isBlockCode(code)) {
    return code;
  }
  if (reason === 'captcha' || reason === 'challenge') {
    return 'CAPTCHA';
  }
  if (reason === 'access_denied' || reason === 'forbidden') {
    return 'FORBIDDEN';
  }
  if (reason === 'rate_limited' || reason === 'too_many_requests') {
    return 'RATE_LIMITED';
  }
  return undefined;
}

function blockedKindFromError(
  code: 'CAPTCHA' | 'FORBIDDEN' | 'RATE_LIMITED' | 'BLOCKED',
  reason: string | undefined,
): PlatformProbeBlocked {
  if (code === 'CAPTCHA' || reason === 'captcha' || reason === 'challenge') {
    return 'captcha';
  }
  if (code === 'RATE_LIMITED' || reason === 'rate_limited') {
    return 'rate_limited';
  }
  return reason === 'access_denied' ? 'access_denied' : 'forbidden';
}

function methodFor(
  adapter: PlatformAdapter,
  pageType: PageType,
):
  | ((document: Document) => Promise<{ data: unknown[]; completeness: number; warnings: string[] }>)
  | undefined {
  switch (pageType) {
    case 'search':
      return (document) => adapter.extractSearchResults(document);
    case 'listing':
      return (document) => adapter.extractListingDetail(document);
    case 'seller': {
      const method = adapter.extractSellerDetail?.bind(adapter);
      return method === undefined ? undefined : (document) => method(document);
    }
    default:
      return undefined;
  }
}

export interface ProbePageOptions {
  registry: AdapterRegistry;
  document: Document;
  url: string;
  maxItems?: number;
}

/**
 * Runs one read-only probe against the live document.
 *
 * Detection runs first so a platform-aware adapter can classify a block page
 * with its stable code. A known marketplace host whose page type is not
 * recognized is distinguished from an unsupported host, and a page type
 * without an adapter method reports `NOT_IMPLEMENTED` rather than an empty
 * success.
 */
export async function probeCurrentPage(options: ProbePageOptions): Promise<PlatformProbeResponse> {
  const maxItems = Math.max(1, Math.trunc(options.maxItems ?? PLATFORM_PROBE_MAX_ITEMS));

  const detection = detectPage(options.registry, options.url, options.document);
  const block = blockForDetection(detection, options.document);
  if (block !== undefined) {
    return failure(block.code, block.message, false, block.reason, blockedKind(block));
  }

  if (detection === undefined) {
    const catalogEntry = platformForUrl(options.url, 'marketplace');
    if (catalogEntry === undefined || catalogEntry.availability === 'unavailable') {
      return failure(
        'CONNECTOR_UNSUPPORTED',
        `No collector recognizes ${options.url}`,
        false,
        'unsupported_platform',
      );
    }
    return failure(
      'EXTRACTION_FAILED',
      `The ${catalogEntry.displayName} page type is not recognized yet`,
      true,
      'unknown_page',
    );
  }

  const pageType = detection.page.pageType;
  if (pageType !== 'search' && pageType !== 'listing' && pageType !== 'seller') {
    return failure(
      'NOT_IMPLEMENTED',
      `The ${pageType} page is not supported by the page probe`,
      false,
      'unsupported_page',
    );
  }

  const method = methodFor(detection.adapter, pageType);
  if (method === undefined) {
    return failure(
      'NOT_IMPLEMENTED',
      `${detection.adapter.platform} does not implement ${pageType} extraction`,
      false,
      'unsupported_page',
    );
  }

  try {
    const result = await method(options.document);
    const all = Array.isArray(result.data) ? result.data : [];
    const warnings = (Array.isArray(result.warnings) ? result.warnings : [])
      .filter((warning): warning is string => typeof warning === 'string')
      .slice(0, MAX_WARNINGS - 1)
      .map((warning) =>
        warning.length <= MAX_WARNING_LENGTH ? warning : warning.slice(0, MAX_WARNING_LENGTH),
      );
    const items = all.slice(0, maxItems).map((record) => summarize(record));
    if (all.length > maxItems) {
      warnings.push(`probe: truncated to ${maxItems} items`);
    }
    const completeness =
      typeof result.completeness === 'number' && Number.isFinite(result.completeness)
        ? Math.max(0, Math.min(1, result.completeness))
        : 0;

    return {
      ok: true,
      platform: detection.adapter.platform,
      pageType,
      items,
      completeness,
      coverage: coverageOf(items),
      warnings,
    };
  } catch (error) {
    if (isAppError(error)) {
      const reason =
        typeof error.context?.['reason'] === 'string' ? error.context['reason'] : undefined;
      const blockCode = blockCodeFromError(error.code, reason);
      if (blockCode !== undefined) {
        return failure(
          blockCode,
          error.message,
          false,
          reason,
          blockedKindFromError(blockCode, reason),
        );
      }
      return failure(error.code, error.message, error.retryable, reason);
    }
    return failure(
      'EXTRACTION_FAILED',
      error instanceof Error ? error.message : String(error),
      true,
    );
  }
}
