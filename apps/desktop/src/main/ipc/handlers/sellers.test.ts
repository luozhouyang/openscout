import { describe, expect, it, vi } from 'vitest';

import { createSellersIpcHandlers } from './sellers';

const SELLER = {
  id: 's1',
  platform: 'etsy',
  externalId: 'shop-1',
  name: 'Linen Lab',
  metadata: {},
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

describe('sellers IPC handlers', () => {
  it('returns a seller with local stats', async () => {
    const handlers = createSellersIpcHandlers({
      sellers: {
        findById: vi.fn(() => SELLER),
        statsForSeller: vi.fn(() => ({
          listingCount: 12,
          totalReviewCount: 80,
          averageRating: 4.7,
        })),
      },
    });

    const seller = await handlers['sellers.get']({ sellerId: 's1' });
    expect(seller.name).toBe('Linen Lab');
    expect(seller.stats?.averageRating).toBe(4.7);
  });

  it('fails with SELLER_NOT_FOUND for an unknown seller', async () => {
    const handlers = createSellersIpcHandlers({
      sellers: { findById: vi.fn(() => undefined), statsForSeller: vi.fn() },
    });
    await expect(handlers['sellers.get']({ sellerId: 'missing' })).rejects.toThrow(
      /SELLER_NOT_FOUND/,
    );
  });
});
