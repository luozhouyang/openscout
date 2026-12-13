import { describe, expect, it, vi } from 'vitest';

import type { ListingRecord } from '@product-scout/database';

import {
  createListingsIpcHandlers,
  LISTINGS_PAGE_SIZE_MAX,
  type SellerSummaryRecord,
} from './listings.ts';

function record(overrides: Partial<ListingRecord> = {}): ListingRecord {
  return {
    id: 'listing-1',
    platformId: 'etsy',
    externalId: '123',
    url: 'https://www.etsy.com/listing/123',
    title: 'Wall art print',
    price: 19.5,
    currency: 'USD',
    imageUrls: ['https://img.example/1.jpg'],
    attributes: {},
    firstSeenAt: '2026-12-01T00:00:00.000Z',
    lastSeenAt: '2026-12-09T00:00:00.000Z',
    ...overrides,
  };
}

describe('listings.list', () => {
  it('projects a persisted row into the contract shape', async () => {
    const listPage = vi.fn(() => ({ items: [record()], total: 1 }));
    const findByIds = vi.fn(() => []);
    const handlers = createListingsIpcHandlers({
      listings: { listPage },
      sellers: { findByIds },
    });

    await expect(handlers['listings.list']({})).resolves.toEqual({
      items: [
        {
          id: 'listing-1',
          platform: 'etsy',
          externalId: '123',
          url: 'https://www.etsy.com/listing/123',
          title: 'Wall art print',
          price: 19.5,
          currency: 'USD',
          imageUrls: ['https://img.example/1.jpg'],
          attributes: {},
          firstSeenAt: '2026-12-01T00:00:00.000Z',
          lastSeenAt: '2026-12-09T00:00:00.000Z',
        },
      ],
      total: 1,
    });
    expect(listPage).toHaveBeenCalledWith({ limit: 50, offset: 0 });
    // A page with no seller ids must not hit the seller table.
    expect(findByIds).not.toHaveBeenCalled();
  });

  it('joins sellers once for the unique ids on the page', async () => {
    const listPage = vi.fn(() => ({
      items: [
        record({ id: 'listing-1', sellerId: 'seller-1' }),
        record({ id: 'listing-2', sellerId: 'seller-1' }),
        record({ id: 'listing-3', sellerId: 'seller-2' }),
        record({ id: 'listing-4' }),
        record({ id: 'listing-5', sellerId: 'seller-missing' }),
      ],
      total: 5,
    }));
    const findByIds = vi.fn((_ids: string[]): SellerSummaryRecord[] => [
      {
        id: 'seller-1',
        name: 'Linen Studio',
        shopUrl: 'https://www.etsy.com/shop/LinenStudio',
        logoUrl: 'https://img.example/seller-1.png',
      },
      // No optional profile fields: only the id is projected.
      { id: 'seller-2', name: '  ', shopUrl: '' },
    ]);
    const handlers = createListingsIpcHandlers({
      listings: { listPage },
      sellers: { findByIds },
    });

    const result = await handlers['listings.list']({});

    expect(findByIds).toHaveBeenCalledTimes(1);
    expect(findByIds).toHaveBeenCalledWith(['seller-1', 'seller-2', 'seller-missing']);
    expect(result.items.map((item) => item.sellerId)).toEqual([
      'seller-1',
      'seller-1',
      'seller-2',
      undefined,
      'seller-missing',
    ]);
    expect(result.items.map((item) => item.seller)).toEqual([
      {
        id: 'seller-1',
        name: 'Linen Studio',
        shopUrl: 'https://www.etsy.com/shop/LinenStudio',
        logoUrl: 'https://img.example/seller-1.png',
      },
      {
        id: 'seller-1',
        name: 'Linen Studio',
        shopUrl: 'https://www.etsy.com/shop/LinenStudio',
        logoUrl: 'https://img.example/seller-1.png',
      },
      { id: 'seller-2' },
      undefined,
      // A seller id with no persisted row keeps the listing without a summary.
      undefined,
    ]);
  });

  it('forwards filters and clamps the page size', async () => {
    const listPage = vi.fn(() => ({ items: [], total: 0 }));
    const handlers = createListingsIpcHandlers({ listings: { listPage } });

    await handlers['listings.list']({
      platform: 'temu',
      query: 'mug',
      limit: 10_000,
      offset: 20,
    });

    expect(listPage).toHaveBeenCalledWith({
      platformId: 'temu',
      query: 'mug',
      limit: LISTINGS_PAGE_SIZE_MAX,
      offset: 20,
    });
  });
});
