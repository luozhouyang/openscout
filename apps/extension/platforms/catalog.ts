import { buildSearchUrl, type SocialPlatform } from '@product-scout/contracts';

import { PLATFORM_MANIFESTS } from '../platform-manifest';
import { SOCIAL_HOST_PATTERNS } from '../social/hosts';

/**
 * One row per login-required platform shown in the popup.
 *
 * The catalog is pure data so the popup, both content scripts and the
 * background gate read the same names, hosts, login URLs and page markers.
 * A marker is a rendered DOM signal, never a cookie or a transport result.
 */

export type PlatformKind = 'social' | 'marketplace';

/** Marketplaces the catalog knows; Amazon has no collector yet. */
export type MarketplacePlatformId = 'etsy' | 'temu' | 'amazon';

export type PlatformId = SocialPlatform | MarketplacePlatformId;

/** A text marker additionally requires the element text to match this regex source. */
export interface AuthTextMarker {
  selector: string;
  /** Case-insensitive regex source, for markers that share one container. */
  text: string;
}

export type AuthMarker = string | AuthTextMarker;

export interface PlatformMarkers {
  authenticated: readonly AuthMarker[];
  anonymous: readonly AuthMarker[];
}

interface BasePlatformEntry {
  displayName: string;
  /** Registrable domains; subdomains count, lookalike suffixes do not. */
  domains: readonly string[];
  /** Primary permission/match pattern used by tabs.query and permissions. */
  hostPattern: string;
  /** Additional match patterns a status check should also look for. */
  hostPatterns?: readonly string[];
  /** Neutral page a status check can open. */
  homeUrl: string;
  loginUrl: string;
  markers: PlatformMarkers;
  searchUrl?: (query: string) => string;
  /** Preserves existing behavior: Etsy/Temu on, social and Amazon off. */
  enabledByDefault: boolean;
  /** False when no content script exists to answer a manual status check. */
  statusCheck?: boolean;
  availability: 'available' | 'unavailable';
  /** Stable reason for a platform without a collector. */
  unavailableReason?: string;
}

export interface SocialPlatformEntry extends BasePlatformEntry {
  id: SocialPlatform;
  kind: 'social';
}

export interface MarketplacePlatformEntry extends BasePlatformEntry {
  id: MarketplacePlatformId;
  kind: 'marketplace';
}

export type PlatformCatalogEntry = SocialPlatformEntry | MarketplacePlatformEntry;

/** Etsy/Temu reuse the adapter manifest's login markers instead of drifting. */
function manifestMarkers(platform: 'etsy' | 'temu'): PlatformMarkers {
  const manifest = PLATFORM_MANIFESTS.find((entry) => entry.platform === platform);
  if (manifest === undefined) {
    throw new Error(`platform catalog is missing the ${platform} manifest`);
  }
  return {
    authenticated: manifest.auth.authenticated,
    anonymous: manifest.auth.anonymous,
  };
}

function encodedSearchUrl(base: string) {
  return (query: string): string => `${base}${encodeURIComponent(query.trim())}`;
}

const TIKTOK: SocialPlatformEntry = {
  id: 'tiktok',
  kind: 'social',
  displayName: 'TikTok',
  domains: ['tiktok.com'],
  hostPattern: SOCIAL_HOST_PATTERNS.tiktok,
  homeUrl: 'https://www.tiktok.com/',
  loginUrl: 'https://www.tiktok.com/login',
  markers: {
    authenticated: ['[data-e2e="profile-icon"]', '[data-e2e="upload-icon"]'],
    anonymous: ['[data-e2e="login-button"]', 'a[href*="/login"]'],
  },
  searchUrl: encodedSearchUrl('https://www.tiktok.com/search?q='),
  enabledByDefault: false,
  availability: 'available',
};

const PINTEREST: SocialPlatformEntry = {
  id: 'pinterest',
  kind: 'social',
  displayName: 'Pinterest',
  domains: ['pinterest.com'],
  hostPattern: SOCIAL_HOST_PATTERNS.pinterest,
  homeUrl: 'https://www.pinterest.com/',
  loginUrl: 'https://www.pinterest.com/login/',
  markers: {
    authenticated: ['[data-testid="header-profile"]', 'a[href*="/settings/"]'],
    anonymous: ['a[href*="/login/"]', '[data-testid="login-button"]'],
  },
  searchUrl: encodedSearchUrl('https://www.pinterest.com/search/pins/?q='),
  enabledByDefault: false,
  availability: 'available',
};

const REDDIT: SocialPlatformEntry = {
  id: 'reddit',
  kind: 'social',
  displayName: 'Reddit',
  domains: ['reddit.com'],
  hostPattern: SOCIAL_HOST_PATTERNS.reddit,
  homeUrl: 'https://www.reddit.com/',
  loginUrl: 'https://www.reddit.com/login/',
  markers: {
    // The account drawer and settings link only render for a signed-in user.
    authenticated: [
      '#expand-user-drawer-button',
      '[data-testid="user-drawer-button"]',
      'a[href*="/settings/"]',
    ],
    anonymous: ['a[href*="/login/"]', '[data-testid="login-button"]'],
  },
  searchUrl: encodedSearchUrl('https://www.reddit.com/search/?q='),
  enabledByDefault: false,
  availability: 'available',
};

const INSTAGRAM: SocialPlatformEntry = {
  id: 'instagram',
  kind: 'social',
  displayName: 'Instagram',
  domains: ['instagram.com'],
  hostPattern: SOCIAL_HOST_PATTERNS.instagram,
  homeUrl: 'https://www.instagram.com/',
  loginUrl: 'https://www.instagram.com/accounts/login/',
  markers: {
    authenticated: ['a[href="/explore/"]', 'svg[aria-label="Home"]'],
    anonymous: ['input[name="username"]', 'a[href="/accounts/login/"]'],
  },
  searchUrl: encodedSearchUrl('https://www.instagram.com/explore/search/keyword/?q='),
  enabledByDefault: false,
  availability: 'available',
};

const YOUTUBE: SocialPlatformEntry = {
  id: 'youtube',
  kind: 'social',
  displayName: 'YouTube',
  domains: ['youtube.com'],
  hostPattern: SOCIAL_HOST_PATTERNS.youtube,
  homeUrl: 'https://www.youtube.com/',
  // Login always goes through Google; the popup only opens the tab, it never
  // navigates the OAuth form afterwards.
  loginUrl:
    'https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F',
  markers: {
    authenticated: ['#avatar-btn', 'ytd-topbar-menu-button-renderer #avatar-btn'],
    anonymous: [
      'a[href*="accounts.google.com/ServiceLogin"]',
      'ytd-button-renderer a[href*="/signin"]',
    ],
  },
  searchUrl: encodedSearchUrl('https://www.youtube.com/results?search_query='),
  enabledByDefault: false,
  availability: 'available',
};

const X: SocialPlatformEntry = {
  id: 'x',
  kind: 'social',
  displayName: 'X',
  // X still serves the legacy host; both resolve to the same adapter/catalog.
  domains: ['x.com', 'twitter.com'],
  hostPattern: SOCIAL_HOST_PATTERNS.x,
  hostPatterns: [SOCIAL_HOST_PATTERNS.x, 'https://twitter.com/*', 'https://*.twitter.com/*'],
  homeUrl: 'https://x.com/home',
  loginUrl: 'https://x.com/i/flow/login',
  markers: {
    authenticated: ['[data-testid="SideNav_AccountSwitcher_Button"]', 'a[href="/home"]'],
    anonymous: ['[data-testid="loginButton"]', 'a[href="/login"]'],
  },
  searchUrl: encodedSearchUrl('https://x.com/search?q='),
  enabledByDefault: false,
  availability: 'available',
};

const ETSY: MarketplacePlatformEntry = {
  id: 'etsy',
  kind: 'marketplace',
  displayName: 'Etsy',
  domains: ['etsy.com'],
  hostPattern: 'https://www.etsy.com/*',
  homeUrl: 'https://www.etsy.com/',
  loginUrl: 'https://www.etsy.com/signin',
  markers: manifestMarkers('etsy'),
  searchUrl: (query) => buildSearchUrl('etsy', query),
  enabledByDefault: true,
  availability: 'available',
};

const TEMU: MarketplacePlatformEntry = {
  id: 'temu',
  kind: 'marketplace',
  displayName: 'Temu',
  domains: ['temu.com'],
  hostPattern: 'https://www.temu.com/*',
  homeUrl: 'https://www.temu.com/',
  loginUrl: 'https://www.temu.com/login.html',
  markers: manifestMarkers('temu'),
  searchUrl: (query) => buildSearchUrl('temu', query),
  enabledByDefault: true,
  availability: 'available',
};

const AMAZON: MarketplacePlatformEntry = {
  id: 'amazon',
  kind: 'marketplace',
  displayName: 'Amazon',
  domains: ['amazon.com'],
  hostPattern: 'https://www.amazon.com/*',
  homeUrl: 'https://www.amazon.com/',
  loginUrl: 'https://www.amazon.com/ap/signin',
  markers: {
    // Both states share one container; the greeting distinguishes them.
    authenticated: [{ selector: '#nav-link-accountList', text: 'hello,(?!\\s*sign in)' }],
    anonymous: [{ selector: '#nav-link-accountList', text: 'sign in' }],
  },
  searchUrl: encodedSearchUrl('https://www.amazon.com/s?k='),
  enabledByDefault: false,
  // No Amazon content script is registered yet, so a check cannot produce a
  // report. The login page action stays available.
  statusCheck: false,
  // The collector adapter has not landed yet; the row still shows status and
  // login so the platform is visible before capture is possible.
  availability: 'unavailable',
  unavailableReason: 'the Amazon collector adapter has not landed yet',
};

/** Popup order; matches the user-facing platform list. */
export const PLATFORM_CATALOG = [
  TIKTOK,
  PINTEREST,
  REDDIT,
  INSTAGRAM,
  YOUTUBE,
  X,
  ETSY,
  TEMU,
  AMAZON,
] as const satisfies readonly PlatformCatalogEntry[];

export const PLATFORM_IDS: readonly PlatformId[] = PLATFORM_CATALOG.map((entry) => entry.id);

export function getPlatformEntry(id: string): PlatformCatalogEntry | undefined {
  return PLATFORM_CATALOG.find((entry) => entry.id === id);
}

export function isPlatformId(value: unknown): value is PlatformId {
  return typeof value === 'string' && PLATFORM_CATALOG.some((entry) => entry.id === value);
}

export function isSocialPlatformId(value: unknown): value is SocialPlatform {
  const entry = typeof value === 'string' ? getPlatformEntry(value) : undefined;
  return entry?.kind === 'social';
}

/** Resolves an https URL to its catalog row; lookalike hosts never match. */
export function platformForUrl(
  rawUrl: string,
  kind?: PlatformKind,
): PlatformCatalogEntry | undefined {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:') {
    return undefined;
  }
  const host = url.hostname.toLowerCase().replace(/\.$/u, '');
  return PLATFORM_CATALOG.find((entry) => {
    if (kind !== undefined && entry.kind !== kind) {
      return false;
    }
    return entry.domains.some((domain) => host === domain || host.endsWith(`.${domain}`));
  });
}

/** Whether one rendered marker is present (and text matches, when required). */
export function matchesAuthMarker(document: Document, marker: AuthMarker): boolean {
  const selector = typeof marker === 'string' ? marker : marker.selector;
  const elements = document.querySelectorAll(selector);
  if (elements.length === 0) {
    return false;
  }
  if (typeof marker === 'string' || marker.text === undefined) {
    return true;
  }
  const pattern = new RegExp(marker.text, 'i');
  return Array.from(elements).some((element) => pattern.test(element.textContent ?? ''));
}

/**
 * Detects the page's login state from the catalog markers.
 *
 * Authenticated markers win because signed-in pages can keep a hidden login
 * form in the DOM; neither marker means the page has not rendered a reliable
 * signal yet, which is "unknown", never an inferred logout.
 */
export function detectLoginState(
  document: Document,
  entry: PlatformCatalogEntry,
): 'logged_in' | 'logged_out' | 'unknown' {
  if (entry.markers.authenticated.some((marker) => matchesAuthMarker(document, marker))) {
    return 'logged_in';
  }
  if (entry.markers.anonymous.some((marker) => matchesAuthMarker(document, marker))) {
    return 'logged_out';
  }
  return 'unknown';
}
