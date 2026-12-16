import type { CollectPlatform } from '@product-scout/contracts';

import type { PageType } from './adapters/base/adapter';
import {
  AMAZON_MANIFEST as AMAZON_PLATFORM,
  AMAZON_READINESS,
} from '@product-scout/platform-amazon/manifest';
import {
  ETSY_MANIFEST as ETSY_PLATFORM,
  ETSY_READINESS,
} from '@product-scout/platform-etsy/manifest';
import {
  TEMU_MANIFEST as TEMU_PLATFORM,
  TEMU_READINESS,
} from '@product-scout/platform-temu/manifest';

/**
 * One platform's extension-facing registration data.
 *
 * Kept as pure data so the WXT config, the content-script match list and the
 * page readiness gate all read the same source. Readiness selectors describe
 * "the page rendered its content"; they never include generic page shells.
 */
export interface PlatformManifest {
  platform: CollectPlatform;
  matches: readonly string[];
  hostPermissions: readonly string[];
  readiness: Partial<Record<PageType, readonly string[]>>;
  auth: {
    /** Rendered markers that only appear while the user is signed in. */
    authenticated: readonly string[];
    /** Rendered markers that indicate a signed-out page. */
    anonymous: readonly string[];
  };
}

/**
 * Explicit "the page rendered and has nothing to collect" markers.
 *
 * Generic shells (`main`, `#content`, `#main`) are deliberately excluded:
 * matching them would let a not-yet-hydrated page be extracted as a silent
 * empty success.
 */
const EMPTY_STATE_SELECTORS: readonly string[] = [
  '[data-empty-state]',
  '[data-empty-results]',
  '[data-testid="empty-state"]',
  '[data-testid="no-results"]',
  '[data-testid*="empty"]',
  '[data-testid*="no-result"]',
  '[class*="empty-state"]',
  '[class*="no-results"]',
  '[class*="no-result"]',
  '[aria-label*="no results" i]',
  '[aria-label*="no items" i]',
];

/** Explicit rendered-error markers; the adapter then produces the typed error. */
const ERROR_STATE_SELECTORS: readonly string[] = [
  '[data-error-code]',
  '[data-testid*="error"]',
  '[class*="error-page"]',
  '[class*="blocked-page"]',
];

/**
 * Readiness selectors per platform/page type.
 *
 * The positive set contains only real content (adapter item/detail selectors)
 * or explicit empty/error markers. Order is preserved: the adapter's primary
 * hook comes first.
 */
const ETSY_MANIFEST: PlatformManifest = {
  platform: 'etsy',
  matches: ETSY_PLATFORM.matches,
  hostPermissions: ETSY_PLATFORM.matches,
  readiness: {
    search: [...ETSY_READINESS.search],
    listing: [...ETSY_READINESS.listing],
    seller: [...ETSY_READINESS.seller],
    reviews: [...ETSY_READINESS.reviews],
  },
  auth: {
    authenticated: ['[data-account-menu]', 'a[href*="/you/"]'],
    anonymous: ['a[href*="/signin"]', '[data-testid="sign-in"]'],
  },
};

const TEMU_MANIFEST: PlatformManifest = {
  platform: 'temu',
  matches: TEMU_PLATFORM.matches,
  hostPermissions: TEMU_PLATFORM.matches,
  readiness: {
    search: [...TEMU_READINESS.search],
    listing: [...TEMU_READINESS.listing],
    seller: [...TEMU_READINESS.seller],
    reviews: [...TEMU_READINESS.reviews],
  },
  auth: {
    authenticated: ['[data-testid="user-menu"]', '[data-user-id]'],
    anonymous: ['[data-testid="login"]', 'a[href*="/login"]'],
  },
};

/**
 * Amazon v1 covers search results, product detail, seller storefronts and
 * customer-review pages on `amazon.com` / `www.amazon.com`. ccTLDs remain out
 * of scope, so their pages detect as `unknown`.
 *
 * The signed-out nav was observed live on 2026-12-13 and renders
 * `a[data-nav-role="signin"]`. The signed-in account link points at
 * `/gp/css/homepage.html`; `#nav-item-signout` and
 * `a[data-nav-role="signout"]` are the account flyout fallbacks. Authenticated
 * markers are checked first, so a shared `data-nav-role="signin"` anchor on a
 * signed-in page cannot win.
 */
const AMAZON_MANIFEST: PlatformManifest = {
  platform: 'amazon',
  matches: AMAZON_PLATFORM.matches,
  hostPermissions: AMAZON_PLATFORM.matches,
  readiness: {
    search: [...AMAZON_READINESS.search],
    listing: [...AMAZON_READINESS.listing],
    seller: [...AMAZON_READINESS.seller],
    reviews: [...AMAZON_READINESS.reviews],
  },
  auth: {
    authenticated: [
      'a[data-nav-role="signin"][href*="/gp/css/homepage.html"]',
      'a#nav-link-accountList[href*="/gp/css/homepage.html"]',
      '#nav-item-signout',
      'a[data-nav-role="signout"]',
    ],
    anonymous: ['a[data-nav-role="signin"][href*="/ap/signin"]', 'a[data-nav-role="signin"]'],
  },
};

export const PLATFORM_MANIFESTS = [
  ETSY_MANIFEST,
  TEMU_MANIFEST,
  AMAZON_MANIFEST,
] as const satisfies readonly PlatformManifest[];

/** Content-script match patterns for every registered platform host. */
export const PLATFORM_MATCHES = PLATFORM_MANIFESTS.flatMap((entry) => [...entry.matches]);

/** Host permissions for every registered platform host. */
export const PLATFORM_HOST_PERMISSIONS = PLATFORM_MANIFESTS.flatMap((entry) => [
  ...entry.hostPermissions,
]);

/**
 * Selectors that prove `pageType` rendered on `platform`.
 *
 * Always includes the explicit empty/error markers so zero-result searches and
 * listings with no reviews are valid empty extractions. Unknown page types and
 * unregistered platforms gate on nothing.
 */
export function readinessSelectors(platform: string, pageType: PageType): string[] {
  if (pageType === 'unknown') return [];
  const manifest = PLATFORM_MANIFESTS.find((entry) => entry.platform === platform);
  if (manifest === undefined) return [];
  return [
    ...new Set([
      ...(manifest.readiness[pageType] ?? []),
      ...EMPTY_STATE_SELECTORS,
      ...ERROR_STATE_SELECTORS,
    ]),
  ];
}
