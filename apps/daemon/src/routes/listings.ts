import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';

import type { ListingSellerSummary, PlatformListing } from '@openscout/contracts';
import { ListingRepository, SellerRepository, type ListingRecord } from '@openscout/database';

import { validationHook } from './validation.ts';
import { listingSchemas } from '@openscout/api-schema';

const { ListingsQuerySchema } = listingSchemas;

const LISTINGS_PAGE_SIZE = 50;
const LISTINGS_PAGE_SIZE_MAX = 200;

interface SellerSummaryRecord {
  id: string;
  name?: string | undefined;
  shopUrl?: string | undefined;
  logoUrl?: string | undefined;
}

function uniqueSellerIds(records: readonly ListingRecord[]): string[] {
  const ids = new Set<string>();
  for (const record of records) {
    const sellerId = record.sellerId?.trim();
    if (sellerId !== undefined && sellerId.length > 0) ids.add(sellerId);
  }
  return [...ids];
}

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

function toPlatformListing(record: ListingRecord, seller?: ListingSellerSummary): PlatformListing {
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

export const listingsRoutes = new Hono();

listingsRoutes.get('/listings', zValidator('query', ListingsQuerySchema, validationHook), (c) => {
  const db = c.get('db');
  const input = c.req.valid('query');
  const listings = new ListingRepository(db);
  const sellers = new SellerRepository(db);
  const page = listings.listPage({
    ...(input.platform === undefined ? {} : { platformId: input.platform }),
    ...(input.query === undefined ? {} : { query: input.query }),
    limit: Math.min(input.limit ?? LISTINGS_PAGE_SIZE, LISTINGS_PAGE_SIZE_MAX),
    offset: input.offset ?? 0,
  });
  const sellerIds = uniqueSellerIds(page.items);
  const sellersById = new Map<string, ListingSellerSummary>();
  for (const seller of sellers.findByIds(sellerIds)) {
    sellersById.set(seller.id, toListingSellerSummary(seller));
  }
  return c.json({
    items: page.items.map((record) =>
      toPlatformListing(
        record,
        record.sellerId === undefined ? undefined : sellersById.get(record.sellerId.trim()),
      ),
    ),
    total: page.total,
  });
});
