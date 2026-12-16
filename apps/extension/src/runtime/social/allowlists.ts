/**
 * Response endpoint allowlist for the MAIN-world social hook.
 *
 * The endpoint patterns below come from the committed fixture manifests under
 * `tests/fixtures/social/captured/<platform>/manifest.json` (the `sourceUrl`
 * of each recorded search response). A host match alone is never enough in
 * production. Detail and comments endpoints only become capturable when they
 * are added here together with their own committed fixtures; never widen a
 * pattern to cover a response that has not been captured.
 *
 * X is one platform served from both `x.com` and the legacy `twitter.com`;
 * every other platform has a single host set.
 */

/** Content-script matches for the six social platforms (design §5.1/§5.2). */
export const SOCIAL_CAPTURE_MATCHES = [
  'https://*.tiktok.com/*',
  'https://*.pinterest.com/*',
  'https://*.reddit.com/*',
  'https://*.instagram.com/*',
  'https://*.youtube.com/*',
  'https://x.com/*',
  'https://*.twitter.com/*',
] as const;

/** Registrable hosts covered by the match list; subdomains are included. */
const SOCIAL_CAPTURE_HOSTS = [
  'tiktok.com',
  'pinterest.com',
  'reddit.com',
  'instagram.com',
  'youtube.com',
  'x.com',
  'twitter.com',
] as const;

/**
 * Local recording switch. Set `globalThis.__SOCIAL_CAPTURE_DEV__ = '1'` in a
 * development checkout to observe every response on the six social platform
 * host sets, including endpoints that have no committed fixture yet. The token
 * is read from the page's global object, so any page script can set it: this is
 * a development aid, not a security boundary, and it does not widen the host
 * set beyond `SOCIAL_CAPTURE_HOSTS`.
 */
const DEV_CAPTURE_TOKEN = '1';

interface CapturedEndpoint {
  /** Registrable platform hosts the fixture was recorded from. */
  readonly hosts: readonly string[];
  /** Pathname predicate for the captured search/list response. */
  readonly matchesPath: (pathname: string) => boolean;
}

/** Search/list endpoints backed by committed, sanitized fixtures. */
const CAPTURED_ENDPOINTS: readonly CapturedEndpoint[] = [
  {
    hosts: ['youtube.com'],
    matchesPath: (pathname) => /^\/youtubei\/v1\/(?:search|player|next)\/?$/.test(pathname),
  },
  {
    hosts: ['tiktok.com'],
    matchesPath: (pathname) =>
      /^\/api\/(?:search\/general\/full|comment\/list|item\/detail)\/?$/.test(pathname),
  },
  {
    hosts: ['pinterest.com'],
    matchesPath: (pathname) =>
      /^\/resource\/(?:BaseSearchResource|PinResource|UnifiedCommentsResource)\/get\/?$/.test(
        pathname,
      ),
  },
  {
    hosts: ['x.com', 'twitter.com'],
    matchesPath: (pathname) =>
      /^\/i\/api\/graphql\/[A-Za-z0-9_-]+\/(?:SearchTimeline|TweetDetail|TweetResultByRestId)\/?$/.test(
        pathname,
      ),
  },
  {
    hosts: ['reddit.com'],
    matchesPath: (pathname) => /^\/svc\/shreddit\/search\/?$/.test(pathname),
  },
  {
    hosts: ['instagram.com'],
    matchesPath: (pathname) => /^\/api\/graphql\/?$/.test(pathname),
  },
];

function devCaptureEnabled(): boolean {
  return (
    (globalThis as { __SOCIAL_CAPTURE_DEV__?: unknown }).__SOCIAL_CAPTURE_DEV__ ===
    DEV_CAPTURE_TOKEN
  );
}

function isHostWithin(hostname: string, domain: string): boolean {
  const host = hostname.toLowerCase();
  return host === domain || host.endsWith(`.${domain}`);
}

function isSocialHost(hostname: string): boolean {
  return SOCIAL_CAPTURE_HOSTS.some((domain) => isHostWithin(hostname, domain));
}

function matchesCapturedEndpoint(url: URL): boolean {
  return CAPTURED_ENDPOINTS.some(
    (endpoint) =>
      endpoint.hosts.some((domain) => isHostWithin(url.hostname, domain)) &&
      endpoint.matchesPath(url.pathname),
  );
}

/**
 * Whether a response URL may be observed by the MAIN-world hook.
 *
 * Production capture requires both a host from `SOCIAL_CAPTURE_MATCHES` and a
 * pathname matching one of the fixture-backed endpoint patterns. The
 * development flag widens this to every response on those hosts.
 */
export function isAllowlistedSocialResponse(url: URL): boolean {
  if (url.protocol !== 'https:') {
    return false;
  }
  if (!isSocialHost(url.hostname)) {
    return false;
  }
  if (matchesCapturedEndpoint(url)) {
    return true;
  }
  return devCaptureEnabled();
}
