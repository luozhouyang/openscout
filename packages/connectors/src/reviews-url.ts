/**
 * Review-page URL for one marketplace listing.
 *
 * Platforms expose reviews differently: Etsy renders them inline on the
 * canonical listing document, while Amazon and Temu have dedicated review
 * paths. Unknown platforms return `undefined` so callers fail closed instead
 * of opening a guessed URL.
 */
export function reviewsUrlFor(platform: string, listingExternalId: string): string | undefined {
  const id = encodeURIComponent(listingExternalId);
  switch (platform.trim().toLowerCase()) {
    case 'etsy':
      return `https://www.etsy.com/listing/${id}`;
    case 'amazon':
      return `https://www.amazon.com/product-reviews/${id}`;
    case 'temu':
      return `https://www.temu.com/goods/${id}/reviews`;
    default:
      return undefined;
  }
}
