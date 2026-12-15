import { describe, expect, it } from 'vitest';

import { EntryStrategyService, type EntryStrategyAnalysisPort } from './entry-strategy-service.ts';

const market = { id: 'US', countryCode: 'US', name: 'United States', currency: 'USD' } as const;

function makeProduct() {
  return {
    product: {
      id: 'p1',
      canonicalName: 'Linen tote',
      description: 'A washable linen tote',
      productType: 'unknown',
      attributes: {},
      status: 'confirmed',
      decision: 'watch',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    },
    listings: [],
    keywords: [
      {
        productId: 'p1',
        keywordId: 'k1',
        term: 'linen tote',
        origin: 'manual',
        status: 'confirmed',
      },
    ],
    competitors: [],
    opportunities: [
      {
        productId: 'p1',
        opportunityId: 'op-1',
        name: 'Tote',
        status: 'candidate',
        origin: 'manual',
      },
    ],
    pendingMatches: [],
    summary: {
      id: 'p1',
      canonicalName: 'Linen tote',
      status: 'confirmed',
      decision: 'watch',
      platforms: [],
      listingCount: 0,
      priceRanges: [],
      reviewCoverage: 0,
    },
    evidenceIds: ['ev-price', 'ev-comp'],
    warnings: [],
  } as never;
}

const baseAnalysis: EntryStrategyAnalysisPort = {
  getDemandAnalysis: async () => ({
    status: 'ok',
    marketId: 'US',
    period: { start: '2026-01-01T00:00:00.000Z', end: '2026-12-01T00:00:00.000Z' },
    priceDistribution: {
      currency: 'USD',
      sampleSize: 2,
      min: 10,
      max: 30,
      median: 20,
      p25: 12,
      p75: 28,
      confidence: 0.7,
      evidenceIds: ['ev-demand'],
    },
    trendPoints: [],
    warnings: [],
    evidenceIds: ['ev-demand'],
  }),
  getCompetitionAnalysis: async () => ({
    status: 'ok',
    marketId: 'US',
    competitorSource: 'manual',
    competitorCount: 2,
    topProducts: ['A', 'B'],
    topSellers: [],
    priceDistribution: {
      currency: 'USD',
      sampleSize: 2,
      min: 15,
      max: 35,
      median: 25,
      p25: 18,
      p75: 32,
      confidence: 0.7,
      evidenceIds: ['ev-comp'],
    },
    concentrationBasis: 'review_concentration',
    productSimilarity: 0.4,
    differentiationOpportunities: ['Offer a laptop sleeve variant'],
    confidence: 0.7,
    warnings: [],
    evidenceIds: ['ev-comp'],
  }),
  getCustomerAnalysis: async () => ({
    status: 'ok',
    marketId: 'US',
    segments: [],
    painPoints: ['straps too thin'],
    motivations: ['machine washable'],
    countryDistribution: [],
    socialThemes: [],
    confidence: 0.6,
    warnings: [],
    evidenceIds: ['ev-review'],
  }),
};

describe('EntryStrategyService', () => {
  it('builds an available strategy from evidence-backed price distribution and quotes', async () => {
    const service = new EntryStrategyService({
      products: { get: () => makeProduct() },
      analysis: baseAnalysis,
      profits: {
        listQuotesByProduct: () => [
          {
            id: 'q1',
            supplierId: 's1',
            productId: 'p1',
            unitPrice: 8,
            currency: 'USD',
            minimumOrderQuantity: 100,
            leadTimeDays: 15,
            evidenceId: 'ev-quote',
          },
        ],
        findSupplier: () => ({
          id: 's1',
          name: 'Factory A',
          verificationStatus: 'verified',
          metadata: {},
        }),
      } as never,
    });

    const result = await service.getEntryStrategy({ productId: 'p1', market });

    expect(result.status).toBe('available');
    expect(result.strategy?.pricingStrategy).toMatchObject({
      currency: 'USD',
      targetPrice: 25,
      minimumPrice: 18,
      maximumPrice: 32,
      evidenceIds: ['ev-comp'],
    });
    expect(result.strategy?.sourcingRecommendations).toEqual([
      expect.objectContaining({ supplierId: 's1', quoteId: 'q1', evidenceIds: ['ev-quote'] }),
    ]);
    expect(result.missing).toEqual(expect.arrayContaining(['marketing_plan']));
    expect(result.evidenceIds).toEqual(expect.arrayContaining(['ev-comp', 'ev-quote']));
  });

  it('returns conditional with missing reasons when no price distribution exists', async () => {
    const service = new EntryStrategyService({
      products: { get: () => makeProduct() },
      analysis: {
        ...baseAnalysis,
        getDemandAnalysis: async () => ({
          status: 'insufficient_data',
          marketId: 'US',
          period: { start: '2026-01-01T00:00:00.000Z', end: '2026-12-01T00:00:00.000Z' },
          trendPoints: [],
          warnings: [],
          evidenceIds: [],
        }),
        getCompetitionAnalysis: async () => ({
          status: 'insufficient_data',
          marketId: 'US',
          competitorSource: 'none',
          competitorCount: 0,
          topProducts: [],
          topSellers: [],
          differentiationOpportunities: [],
          confidence: 0,
          warnings: [],
          evidenceIds: [],
        }),
      } as never,
      profits: { listQuotesByProduct: () => [], findSupplier: () => undefined } as never,
    });

    const result = await service.getEntryStrategy({ productId: 'p1', market });
    expect(result.status).toBe('conditional');
    expect(result.strategy).toBeUndefined();
    expect(result.missing).toContain('price_distribution');
  });
});
