import { describe, expect, it } from 'vitest';

import {
  ProductDetailSchema,
  ProductListResultSchema,
  ProductUpdateInputSchema,
} from './product-workspace.ts';

describe('product workspace contracts', () => {
  it('parses a product list row without fabricating optional metrics', () => {
    const parsed = ProductListResultSchema.parse({
      items: [
        {
          id: 'p1',
          canonicalName: 'Linen tote',
          status: 'provisional',
          decision: 'undecided',
          platforms: ['etsy'],
          listingCount: 1,
          priceRanges: [{ currency: 'USD', min: 20, max: 20, count: 1 }],
          reviewCoverage: 0,
        },
      ],
      total: 1,
    });
    expect(parsed.items[0]?.reviewCount).toBeUndefined();
  });

  it('accepts a status-only update payload', () => {
    expect(() => ProductUpdateInputSchema.parse({ id: 'p1', status: 'confirmed' })).not.toThrow();
  });

  it('parses a detail with links', () => {
    const parsed = ProductDetailSchema.parse({
      product: {
        id: 'p1',
        canonicalName: 'Linen tote',
        productType: 'unknown',
        attributes: {},
        status: 'provisional',
        decision: 'undecided',
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
      listings: [],
      keywords: [],
      competitors: [],
      opportunities: [],
      pendingMatches: [],
      summary: {
        id: 'p1',
        canonicalName: 'Linen tote',
        status: 'provisional',
        decision: 'undecided',
        platforms: [],
        listingCount: 0,
        priceRanges: [],
        reviewCoverage: 0,
      },
      evidenceIds: [],
    });
    expect(parsed.keywords).toEqual([]);
  });
});
