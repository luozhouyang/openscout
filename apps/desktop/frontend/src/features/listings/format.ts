import type { PlatformListing } from '@openscout/contracts';

/** Format a persisted listing price with its optional currency. */
export function formatListingPrice(listing: PlatformListing, fallback: string): string {
  if (listing.price === undefined) {
    return fallback;
  }
  const amount = listing.price.toFixed(2);
  return listing.currency === undefined ? amount : `${listing.currency} ${amount}`;
}

/** Format a listing timestamp, keeping the raw value when it cannot be parsed. */
export function formatListingDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}
