import type { SocialPlatform } from '@product-scout/contracts';

/**
 * Social host match patterns shared by the manifest, the popup permission
 * request and the content-script allowlist.
 *
 * Kept dependency-free so `wxt.config.ts` can import it in Node without
 * pulling in the extension browser API.
 */
export const SOCIAL_HOST_PATTERNS = {
  tiktok: 'https://*.tiktok.com/*',
  pinterest: 'https://*.pinterest.com/*',
  reddit: 'https://*.reddit.com/*',
  instagram: 'https://*.instagram.com/*',
  youtube: 'https://*.youtube.com/*',
  x: 'https://x.com/*',
} as const satisfies Record<SocialPlatform, string>;

/**
 * Every match/permission pattern a platform needs. X stays one platform while
 * covering both its canonical `x.com` host and the legacy `twitter.com`
 * host; every other platform keeps a single pattern.
 */
export const SOCIAL_PLATFORM_HOST_PATTERNS = {
  tiktok: [SOCIAL_HOST_PATTERNS.tiktok],
  pinterest: [SOCIAL_HOST_PATTERNS.pinterest],
  reddit: [SOCIAL_HOST_PATTERNS.reddit],
  instagram: [SOCIAL_HOST_PATTERNS.instagram],
  youtube: [SOCIAL_HOST_PATTERNS.youtube],
  x: [SOCIAL_HOST_PATTERNS.x, 'https://*.twitter.com/*'],
} as const satisfies Record<SocialPlatform, readonly string[]>;

/** Every optional social origin, in stable platform order. */
export const SOCIAL_OPTIONAL_HOST_PERMISSIONS: readonly string[] = Object.values(
  SOCIAL_PLATFORM_HOST_PATTERNS,
).flat();
