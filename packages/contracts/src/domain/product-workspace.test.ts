import { describe, expect, it } from 'vitest';

import { SellerDetailSchema } from './seller.ts';
import {
  ProductDetailSchema,
  ProductListInputSchema,
  ProductListResultSchema,
  ProductResolveMatchInputSchema,
  ProductReviewListInputSchema,
  ProductReviewListResultSchema,
  ProductReviewSummarySchema,
  ProductSummarySchema,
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

  it('parses rating coverage and keyword refs in a list row', () => {
    const parsed = ProductSummarySchema.parse({
      id: 'p1',
      canonicalName: 'Linen tote',
      status: 'provisional',
      decision: 'undecided',
      platforms: ['etsy'],
      listingCount: 2,
      priceRanges: [],
      reviewCoverage: 0.5,
      averageRating: 4.6,
      ratingCoverage: 0.5,
      keywords: [
        { keywordId: 'k1', term: 'linen tote', status: 'confirmed' },
        { keywordId: 'k2', term: 'tote bag', status: 'proposed' },
      ],
    });

    expect(parsed.averageRating).toBe(4.6);
    expect(parsed.ratingCoverage).toBe(0.5);
    expect(parsed.keywords?.[0]?.term).toBe('linen tote');
  });

  it('accepts a keyword filter in the product list input', () => {
    expect(ProductListInputSchema.parse({ keywordId: 'k1' })).toEqual({ keywordId: 'k1' });
  });

  it('parses a declared rating and a review list page', () => {
    const summary = ProductReviewSummarySchema.parse({
      status: 'partial',
      collectedReviewCount: 0,
      declaredAverageRating: 4.7,
      declaredReviewCount: 120,
      ratingDistribution: [],
      themes: [],
      warnings: ['product.reviewsMissing'],
      evidenceIds: [],
    });
    expect(summary.declaredAverageRating).toBe(4.7);

    const page = ProductReviewListResultSchema.parse({
      items: [
        {
          id: 'r1',
          listingId: 'l1',
          platformId: 'etsy',
          listingTitle: 'Linen tote',
          listingUrl: 'https://www.etsy.com/listing/1',
          rating: 5,
          content: 'Beautiful stitching.',
          createdAt: '2026-12-01T00:00:00.000Z',
        },
      ],
      total: 1,
    });
    expect(page.items[0]?.content).toBe('Beautiful stitching.');
    expect(ProductReviewListInputSchema.parse({ productId: 'p1', limit: 20, offset: 0 })).toEqual({
      productId: 'p1',
      limit: 20,
      offset: 0,
    });
  });

  it('requires a target product when merging a match', () => {
    expect(() =>
      ProductResolveMatchInputSchema.parse({ matchId: 'm1', action: 'merge' }),
    ).toThrow();
    expect(
      ProductResolveMatchInputSchema.parse({
        matchId: 'm1',
        action: 'merge',
        targetProductId: 'p1',
      }),
    ).toEqual({ matchId: 'm1', action: 'merge', targetProductId: 'p1' });
  });

  it('accepts a match rejection without a target product', () => {
    expect(ProductResolveMatchInputSchema.parse({ matchId: 'm1', action: 'reject' })).toEqual({
      matchId: 'm1',
      action: 'reject',
    });
  });

  it('accepts the archived view flag in the product list input', () => {
    expect(ProductListInputSchema.parse({ status: 'archived', includeArchived: true })).toEqual({
      status: 'archived',
      includeArchived: true,
    });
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

  it('parses product sellers and a review summary without fabricating metrics', () => {
    const summary = ProductSummarySchema.parse({
      id: 'p1',
      canonicalName: 'Linen tote',
      status: 'provisional',
      decision: 'undecided',
      platforms: ['etsy'],
      listingCount: 1,
      priceRanges: [],
      reviewCoverage: 0,
      sellers: [
        {
          id: 's1',
          platformId: 'etsy',
          name: 'Linen Lab',
          shopUrl: 'https://www.etsy.com/shop/linen-lab',
        },
      ],
    });
    expect(summary.sellers?.[0]?.name).toBe('Linen Lab');
    expect(summary.sellers?.[0]?.platformId).toBe('etsy');

    const review = ProductReviewSummarySchema.parse({
      status: 'partial',
      collectedReviewCount: 2,
      reviewCoverage: 0.5,
      averageRating: 4.5,
      ratingDistribution: [
        { rating: 5, count: 1 },
        { rating: 4, count: 1 },
      ],
      themes: [{ name: 'soft linen', sentiment: 'positive', count: 2, evidenceIds: ['ev1'] }],
      warnings: ['product.reviewsWithoutEvidence'],
      evidenceIds: ['ev1'],
    });
    expect(review.averageRating).toBe(4.5);
    expect(review.themes[0]?.sentiment).toBe('positive');
  });

  it('accepts optional seller stats', () => {
    const seller = SellerDetailSchema.parse({
      id: 's1',
      platformId: 'etsy',
      externalId: 'shop-1',
      name: 'Linen Lab',
      metadata: {},
      stats: { listingCount: 12, totalReviewCount: 80, averageRating: 4.7 },
    });
    expect(seller.stats?.averageRating).toBe(4.7);
  });
});
