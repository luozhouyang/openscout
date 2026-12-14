import { canonicalizeUrl } from '@product-scout/shared';

/** Params that change which page is shown; a redirect may not silently change them. */
const PAGINATION_PARAMS = new Set(['page', 'pg', 'p', 'offset', 'cursor', 'start']);
const TRACKING_PARAMS = new Set(['gclid', 'fbclid']);

/**
 * Etsy regionalizes paths with a presentation-only locale prefix
 * (`/sg-en/listing/...`, `/uk/shop/...`) and appends the listing slug after
 * the numeric id. Neither changes which document is open.
 */
const ETSY_LISTING_PATH = /^(?:\/[a-z]{2}(?:[-_][a-z]{2})?)?\/listing\/(\d+)(?:\/[^/]*)?$/i;
const ETSY_LOCALE_PREFIX =
  /^\/[a-z]{2}(?:[-_][a-z]{2})?\/(?=(?:search|listing|shop|people|c|market)(?:\/|$))/i;

function isTrackingParam(key: string): boolean {
  const lower = key.toLowerCase();
  return TRACKING_PARAMS.has(lower) || lower.startsWith('utm_');
}

function normalizedPath(pathname: string): string {
  return pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
}

/**
 * The document identity used by the navigation guard.
 *
 * A redirect may add tracking params, a locale prefix or a title slug, but it
 * must never switch to a different listing/shop/search. Etsy is the only
 * platform that rewrites the path this way, so the normalization is scoped to
 * its host and leaves every other origin byte-for-byte.
 */
function documentPath(hostname: string, pathname: string): string {
  const path = normalizedPath(pathname);
  if (hostname.toLowerCase() !== 'www.etsy.com') {
    return path;
  }

  const listing = ETSY_LISTING_PATH.exec(path);
  if (listing?.[1] !== undefined) {
    return `/listing/${listing[1]}`;
  }
  return path.replace(ETSY_LOCALE_PREFIX, '/');
}

/**
 * Compares the requested navigation target with the URL the content script
 * actually reports.
 *
 * Redirects commonly add or drop tracking/query parameters and localize the
 * path, so the check is: same origin + document pathname, every requested
 * query parameter preserved, and every pagination-relevant parameter equal.
 * That is the explicit redirect allowance; a genuinely different document is
 * rejected before extraction.
 */
export function isSameNavigationTarget(requested: string, actual: string): boolean {
  if (requested === actual || canonicalizeUrl(requested) === canonicalizeUrl(actual)) {
    return true;
  }

  let expected: URL;
  let observed: URL;
  try {
    expected = new URL(requested);
    observed = new URL(actual);
  } catch {
    return false;
  }

  if (
    expected.protocol !== observed.protocol ||
    expected.hostname.toLowerCase() !== observed.hostname.toLowerCase() ||
    documentPath(expected.hostname, expected.pathname) !==
      documentPath(observed.hostname, observed.pathname)
  ) {
    return false;
  }

  for (const [key, value] of expected.searchParams) {
    if (isTrackingParam(key)) {
      continue;
    }
    if (observed.searchParams.get(key) !== value) {
      return false;
    }
  }
  for (const key of PAGINATION_PARAMS) {
    if (expected.searchParams.get(key) !== observed.searchParams.get(key)) {
      return false;
    }
  }

  return true;
}
