/**
 * Response endpoint allowlist for the MAIN-world social hook.
 *
 * Until real captured responses exist, only an explicit development flag opens
 * the six social hosts. Task B8 records public responses and replaces the
 * host-only check with per-platform endpoint patterns derived from those
 * captures; a host match alone is never enough in production.
 */

/** Content-script matches for the six social platforms (design §5.1/§5.2). */
export const SOCIAL_CAPTURE_MATCHES = [
  'https://*.tiktok.com/*',
  'https://*.pinterest.com/*',
  'https://*.reddit.com/*',
  'https://*.instagram.com/*',
  'https://*.youtube.com/*',
  'https://x.com/*',
] as const;

/** Registrable hosts covered by the match list; subdomains are included. */
const SOCIAL_CAPTURE_HOSTS = [
  'tiktok.com',
  'pinterest.com',
  'reddit.com',
  'instagram.com',
  'youtube.com',
  'x.com',
] as const;

/**
 * Local recording switch. Set `globalThis.__SOCIAL_CAPTURE_DEV__ = '1'` in a
 * development checkout to observe the social hosts before endpoint patterns
 * exist. The token is read from the page's global object, so any page script
 * can set it: this is a development aid, not a security boundary. Task B8
 * replaces it with endpoint patterns derived from real captures.
 */
const DEV_CAPTURE_TOKEN = '1';

function devCaptureEnabled(): boolean {
  return (
    (globalThis as { __SOCIAL_CAPTURE_DEV__?: unknown }).__SOCIAL_CAPTURE_DEV__ ===
    DEV_CAPTURE_TOKEN
  );
}

function isSocialHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return SOCIAL_CAPTURE_HOSTS.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

/**
 * Whether a response URL may be observed by the MAIN-world hook.
 *
 * Task B8: fill `SOCIAL_CAPTURE_ENDPOINTS` from committed, sanitized captures
 * (search/list, detail and comments per platform) and require an endpoint path
 * match here. Returning `true` for a whole host is a development-only shape.
 */
export function isAllowlistedSocialResponse(url: URL): boolean {
  if (url.protocol !== 'https:') {
    return false;
  }
  if (!isSocialHost(url.hostname)) {
    return false;
  }
  return devCaptureEnabled();
}
