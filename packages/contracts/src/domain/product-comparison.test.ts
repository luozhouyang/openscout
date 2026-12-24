import { describe, expect, it } from 'vitest';

import {
  ComparisonInputSchema,
  ComparisonResultSchema,
  ComparisonSummarySchema,
  ProductComparisonItemSchema,
} from './product-comparison.ts';

const PRODUCT = {
  id: 'p1',
  canonicalName: 'Linen tote',
  productType: 'physical' as const,
  attributes: {},
  status: 'provisional' as const,
  decision: 'undecided' as const,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

const ITEM = {
  product: PRODUCT,
  status: 'provisional' as const,
  decision: 'undecided' as const,
  listingCount: 1,
  platforms: ['etsy'],
  priceRanges: [{ currency: 'USD', min: 20, max: 20, count: 1 }],
  reviewCount: 12,
  reviewCoverage: 1,
  opportunityId: 'opp1',
  opportunityName: 'Tote opportunity',
  opportunityScore: 78.5,
  coverage: 1,
  confidence: 0.8,
  missingDimensions: [],
  opportunityStatus: 'scored' as const,
  profit: {
    scenarioId: 'sc1',
    scenarioName: 'Base case',
    currency: 'USD',
    createdAt: '2026-12-02T00:00:00.000Z',
    revenue: 30,
    totalVariableCost: 12,
    grossProfit: 18,
    netProfit: 10,
    grossMargin: 0.6,
    netMargin: 0.3333,
    breakEvenPrice: 15,
  },
  evidenceCount: 2,
  warnings: [],
};

const SUMMARY = {
  productCount: 1,
  comparedDimensions: ['product', 'listings', 'pricing', 'opportunity', 'profit', 'evidence'],
  insights: [
    {
      kind: 'highest_opportunity_score',
      productId: 'p1',
      productName: 'Linen tote',
      value: 78.5,
    },
  ],
  missingData: [],
  scope: {
    productCount: 1,
    listingCount: 1,
    evidenceCount: 2,
    platforms: ['etsy'],
  },
};

describe('product comparison contracts', () => {
  it('requires 3 to 5 unique product ids', () => {
    expect(ComparisonInputSchema.safeParse({ productIds: ['a', 'b'] }).success).toBe(false);
    expect(
      ComparisonInputSchema.safeParse({ productIds: ['a', 'b', 'c', 'd', 'e', 'f'] }).success,
    ).toBe(false);
    expect(ComparisonInputSchema.safeParse({ productIds: ['a', 'b', 'a'] }).success).toBe(false);
    expect(ComparisonInputSchema.safeParse({ productIds: ['a', 'b', 'c'] })).toMatchObject({
      success: true,
    });
  });

  it('accepts a full comparison item and keeps missing metrics absent', () => {
    const parsed = ProductComparisonItemSchema.parse(ITEM);
    expect(parsed.profit?.netMargin).toBe(0.3333);
    expect(parsed.opportunityScore).toBe(78.5);

    const sparse = ProductComparisonItemSchema.parse({
      product: PRODUCT,
      status: 'provisional',
      decision: 'undecided',
      listingCount: 0,
      platforms: [],
      priceRanges: [],
      reviewCoverage: 0,
      evidenceCount: 0,
      missingDimensions: ['demand', 'growth'],
      warnings: [{ code: 'no_listings', productId: 'p1', message: 'no listings' }],
    });
    expect(sparse.reviewCount).toBeUndefined();
    expect(sparse.opportunityScore).toBeUndefined();
    expect(sparse.coverage).toBeUndefined();
    expect(sparse.profit).toBeUndefined();
    expect(sparse.warnings[0]?.code).toBe('no_listings');
  });

  it('rejects an unknown warning code and validates the deterministic result', () => {
    expect(() =>
      ProductComparisonItemSchema.parse({
        ...ITEM,
        warnings: [{ code: 'unknown_gap', message: 'x' }],
      }),
    ).toThrow();

    const result = ComparisonResultSchema.parse({
      items: [ITEM],
      summary: SUMMARY,
      warnings: [],
    });
    expect(result.summary.insights[0]?.kind).toBe('highest_opportunity_score');

    const missing = ComparisonSummarySchema.parse({
      ...SUMMARY,
      missingData: [
        {
          productId: 'p1',
          productName: 'Linen tote',
          fields: ['no_profit_scenario'],
          missingDimensions: ['entryFeasibility'],
        },
      ],
    });
    expect(missing.missingData[0]?.missingDimensions).toEqual(['entryFeasibility']);
  });
});
