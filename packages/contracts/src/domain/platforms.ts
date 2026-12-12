/**
 * Single catalog of marketplaces the collection pipeline can target.
 *
 * Adding a platform starts here: the contracts schema, the desktop
 * `SUPPORTED_PLATFORMS` set and `searchUrlFor` all derive from this tuple, so
 * the platform name only needs to be declared once.
 */
export const COLLECT_PLATFORMS = ['etsy', 'temu', 'amazon'] as const;

export type CollectPlatform = (typeof COLLECT_PLATFORMS)[number];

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
