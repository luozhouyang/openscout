/**
 * Single catalog of marketplaces the collection pipeline can target.
 *
 * Adding a platform starts here: the contracts schema, the desktop
 * `SUPPORTED_PLATFORMS` set and `searchUrlFor` all derive from this tuple, so
 * the platform name only needs to be declared once.
 */
export const COLLECT_PLATFORMS = ['etsy', 'temu', 'amazon'] as const;

export type CollectPlatform = (typeof COLLECT_PLATFORMS)[number];

/**
 * Amazon domains the desktop accepts. A fixed list keeps lookalike hosts such
 * as `amazon.evil.com` out of the link-collection path; `www.` is stripped
 * before matching and one shop subdomain (`smile.amazon.com`) is allowed.
 */
const AMAZON_HOSTS: ReadonlySet<string> = new Set([
  'amazon.com',
  'amazon.co.uk',
  'amazon.de',
  'amazon.fr',
  'amazon.it',
  'amazon.es',
  'amazon.ca',
  'amazon.com.mx',
  'amazon.com.br',
  'amazon.co.jp',
  'amazon.in',
  'amazon.com.au',
  'amazon.nl',
  'amazon.se',
  'amazon.sg',
  'amazon.ae',
  'amazon.sa',
  'amazon.com.tr',
  'amazon.be',
  'amazon.com.be',
  'amazon.pl',
  'amazon.com.eg',
  'amazon.cn',
]);

function isAmazonHost(host: string): boolean {
  if (AMAZON_HOSTS.has(host)) {
    return true;
  }
  const firstDot = host.indexOf('.');
  return firstDot !== -1 && AMAZON_HOSTS.has(host.slice(firstDot + 1));
}

/**
 * Maps a listing URL to its marketplace platform, or `undefined` for unknown
 * hosts. Etsy and Temu accept their apex and any subdomain; Amazon accepts
 * `www.amazon.<tld>`, an allowlist of `amazon.<tld>` domains, and one shop
 * subdomain such as `smile.amazon.com`.
 */
export function platformForCollectUrl(url: string): CollectPlatform | undefined {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/\.$/u, '');
  } catch {
    return undefined;
  }
  const bare = host.startsWith('www.') ? host.slice('www.'.length) : host;

  if (bare === 'etsy.com' || bare.endsWith('.etsy.com')) {
    return 'etsy';
  }
  if (bare === 'temu.com' || bare.endsWith('.temu.com')) {
    return 'temu';
  }
  if (isAmazonHost(bare)) {
    return 'amazon';
  }
  return undefined;
}

/** Builds the marketplace search URL for a query; the query is trimmed and encoded. */
export function buildSearchUrl(platform: CollectPlatform, query: string): string {
  const encoded = encodeURIComponent(query.trim());
  switch (platform) {
    case 'etsy':
      return `https://www.etsy.com/search?q=${encoded}`;
    case 'temu':
      return `https://www.temu.com/search_result.html?search_key=${encoded}`;
    case 'amazon':
      return `https://www.amazon.com/s?k=${encoded}`;
    default:
      throw new Error(`Unsupported collection platform: ${String(platform)}`);
  }
}
