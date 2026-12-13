import type { CollectPlatform } from '@product-scout/contracts';

import type { PageType } from './adapters/base/adapter';
import { AMAZON_READINESS } from './adapters/amazon/selectors';
import { etsySelectors } from './adapters/etsy/selectors';
import { TEMU_SELECTORS } from './adapters/temu/selectors';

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
  matches: ['https://www.etsy.com/*'],
  hostPermissions: ['https://www.etsy.com/*'],
  readiness: {
    search: [etsySelectors.searchResult.item, '[data-search-results] [data-listing-id]'],
    listing: [
      'h1[data-buy-box-listing-title]',
      'h1.wt-text-body-01',
      '[data-buy-box-region="price"]',
      '[data-listing-id]',
    ],
    seller: [
      // Live shop header (2026-12 capture); legacy hooks stay as fallbacks.
      'h1.shop-name',
      'img.shop-icon-external',
      '[data-highlight="sales"]',
      '.rating-and-reviews-count',
      'h1.wt-text-heading-01',
      '[data-shop-name]',
      '[data-shop-country]',
      '[data-listing-count]',
    ],
    reviews: [
      '[data-reviews] .review-card[data-review-region]',
      '[data-reviews-list] li[data-review-id]',
      'ul.reviews-list li.review',
      '[data-review-id]',
    ],
  },
  auth: {
    authenticated: ['[data-account-menu]', 'a[href*="/you/"]'],
    anonymous: ['a[href*="/signin"]', '[data-testid="sign-in"]'],
  },
};

const TEMU_MANIFEST: PlatformManifest = {
  platform: 'temu',
  matches: ['https://www.temu.com/*'],
  hostPermissions: ['https://www.temu.com/*'],
  readiness: {
    search: [...TEMU_SELECTORS.search.resultCards],
    listing: [
      '[data-testid="product-title"]',
      '[data-testid="product-name"]',
      '[data-testid="product-price"]',
      '[data-price]',
      '[class*="product-title"]',
      '[class*="product-name"]',
    ],
    seller: [...TEMU_SELECTORS.seller.root, ...TEMU_SELECTORS.seller.name],
    reviews: [...TEMU_SELECTORS.reviews.cards],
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
  matches: ['https://www.amazon.com/*'],
  hostPermissions: ['https://www.amazon.com/*'],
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
