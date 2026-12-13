import type {
  ListingSellerSummary,
  ListingsListInput,
  ListingsListResult,
  PlatformListing,
} from '@product-scout/contracts';
import type { ListingRecord } from '@product-scout/database';

/** Default rows per request; the renderer shows the first page only. */
export const LISTINGS_PAGE_SIZE = 50;
/** Upper bound so a spoofed IPC input cannot ask for the whole corpus. */
export const LISTINGS_PAGE_SIZE_MAX = 200;

export interface CollectedListingsReadPort {
  listPage(input: {
    platformId?: string | undefined;
    query?: string | undefined;
    limit: number;
    offset: number;
  }): { items: ListingRecord[]; total: number };
}

/** The seller fields joined into a listing for display. */
export interface SellerSummaryRecord {
  id: string;
  name?: string | undefined;
  shopUrl?: string | undefined;
  logoUrl?: string | undefined;
}

/** The read surface these handlers need from the seller repository. */
export interface ListingsSellerReadPort {
  findByIds(ids: string[]): SellerSummaryRecord[];
}

export interface ListingsIpcHandlers {
  'listings.list'(input: ListingsListInput): Promise<ListingsListResult>;
}

/** Converts a persisted row into the renderer-facing contract shape. */
export function toPlatformListing(
  record: ListingRecord,
  seller?: ListingSellerSummary,
): PlatformListing {
  return {
    id: record.id,
    ...(record.productId === undefined ? {} : { productId: record.productId }),
    platform: record.platformId,
    externalId: record.externalId,
    url: record.url,
    title: record.title,
    ...(record.description === undefined ? {} : { description: record.description }),
    ...(record.price === undefined ? {} : { price: record.price }),
    ...(record.currency === undefined ? {} : { currency: record.currency }),
    ...(record.sellerId === undefined ? {} : { sellerId: record.sellerId }),
    ...(seller === undefined ? {} : { seller }),
    ...(record.category === undefined ? {} : { category: record.category }),
    imageUrls: record.imageUrls,
    attributes: record.attributes,
    firstSeenAt: record.firstSeenAt,
    lastSeenAt: record.lastSeenAt,
  };
}

/**
 * Read-only collected listings. The page never mutates data: it only projects
 * what the collection pipeline already persisted, so an empty database always
 * renders an empty state instead of synthetic rows.
 */
export function createListingsIpcHandlers(options: {
  listings: CollectedListingsReadPort;
  /** Optional: without it, listings render their stored seller id. */
  sellers?: ListingsSellerReadPort | undefined;
}): ListingsIpcHandlers {
  return {
    'listings.list': async (input) => {
      const limit = Math.min(input.limit ?? LISTINGS_PAGE_SIZE, LISTINGS_PAGE_SIZE_MAX);
      const offset = input.offset ?? 0;
      const page = options.listings.listPage({
        ...(input.platform === undefined ? {} : { platformId: input.platform }),
        ...(input.query === undefined ? {} : { query: input.query }),
        limit,
        offset,
      });

      // One lookup for the whole page; the internal row id is never rendered.
      const sellerIds = uniqueSellerIds(page.items);
      const sellersById = new Map<string, ListingSellerSummary>();
      if (options.sellers !== undefined && sellerIds.length > 0) {
        for (const seller of options.sellers.findByIds(sellerIds)) {
          sellersById.set(seller.id, toListingSellerSummary(seller));
        }
      }

      return {
        items: page.items.map((record) =>
          toPlatformListing(
            record,
            record.sellerId === undefined ? undefined : sellersById.get(record.sellerId.trim()),
          ),
        ),
        total: page.total,
      };
    },
  };
}

/** Unique, non-blank seller ids referenced by one page of listings. */
function uniqueSellerIds(records: readonly ListingRecord[]): string[] {
  const ids = new Set<string>();
  for (const record of records) {
    const sellerId = record.sellerId?.trim();
    if (sellerId !== undefined && sellerId.length > 0) {
      ids.add(sellerId);
    }
  }
  return [...ids];
}

/** Copies only the display fields, dropping blank values. */
function toListingSellerSummary(seller: SellerSummaryRecord): ListingSellerSummary {
  const name = seller.name?.trim();
  const shopUrl = seller.shopUrl?.trim();
  const logoUrl = seller.logoUrl?.trim();
  return {
    id: seller.id,
    ...(name === undefined || name.length === 0 ? {} : { name }),
    ...(shopUrl === undefined || shopUrl.length === 0 ? {} : { shopUrl }),
    ...(logoUrl === undefined || logoUrl.length === 0 ? {} : { logoUrl }),
  };
}
