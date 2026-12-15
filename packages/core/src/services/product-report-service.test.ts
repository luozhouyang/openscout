import { describe, expect, it } from 'vitest';

import { ProductReportService } from './product-report-service.ts';

const market = { id: 'US', countryCode: 'US', name: 'United States', currency: 'USD' } as const;

function productDetail() {
  return {
    product: {
      id: 'p1',
      canonicalName: 'Linen tote',
      description: 'Washable tote',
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
    opportunities: [],
    pendingMatches: [],
    summary: {
      id: 'p1',
      canonicalName: 'Linen tote',
      status: 'confirmed',
      decision: 'watch',
      platforms: ['etsy'],
      listingCount: 0,
      priceRanges: [],
      reviewCoverage: 0,
    },
    evidenceIds: ['ev-product'],
    warnings: [],
  };
}

function analysis() {
  return {
    getDemandAnalysis: async () => ({
      status: 'ok',
      marketId: 'US',
      period: {
        start: '2026-01-01T00:00:00.000Z',
        end: '2026-12-01T00:00:00.000Z',
      },
      listingCount: { value: 10, confidence: 0.8, evidenceIds: ['ev-market'] },
      trendPoints: [],
      warnings: [],
      evidenceIds: ['ev-market'],
    }),
    getCompetitionAnalysis: async () => ({
      status: 'ok',
      marketId: 'US',
      competitorSource: 'manual',
      competitorCount: 3,
      topProducts: ['Comp A'],
      topSellers: [],
      differentiationOpportunities: ['gift packaging'],
      confidence: 0.7,
      warnings: [],
      evidenceIds: ['ev-comp'],
    }),
    getCustomerAnalysis: async () => ({
      status: 'partial',
      marketId: 'US',
      segments: [{ name: 'Commuter' }],
      painPoints: ['thin straps'],
      motivations: ['washable'],
      confidence: 0.6,
      warnings: [],
      evidenceIds: ['ev-cust'],
    }),
  };
}

function entryStrategy() {
  return {
    getEntryStrategy: async () => ({
      productId: 'p1',
      marketId: 'US',
      status: 'available' as const,
      missing: ['marketing_plan'],
      warnings: [],
      evidenceIds: ['ev-entry'],
      strategy: {
        opportunityId: 'op-1',
        targetMarkets: ['US'],
        productConcepts: [],
        differentiationStrategies: ['gift packaging'],
        sourcingRecommendations: [],
        pricingStrategy: { currency: 'USD', targetPrice: 25, evidenceIds: ['ev-comp'] },
        listingStrategy: {
          keywords: ['linen tote'],
          descriptionPoints: [],
          imageGuidance: [],
          evidenceIds: ['ev-comp'],
        },
        marketingStrategy: { channels: [], messaging: [], launchPlan: [], evidenceIds: [] },
        risks: [],
        actionPlan: [],
      },
    }),
  };
}

function profits() {
  return {
    listScenarios: () => [
      {
        id: 'sc1',
        productId: 'p1',
        name: 'Base case',
        input: {} as never,
        result: {
          revenue: 25,
          totalVariableCost: 18,
          grossProfit: 7,
          netProfit: 5,
          grossMargin: 0.28,
          netMargin: 0.2,
          breakEvenPrice: 18,
        },
        createdAt: '2026-12-01T00:00:00.000Z',
      },
    ],
    listQuotesByProduct: () => [],
    findSupplier: () => undefined,
  };
}

describe('ProductReportService', () => {
  it('builds a ten-section report document from product analyses and entry strategy', async () => {
    const service = new ProductReportService({
      products: { get: () => productDetail() as never },
      analysis: analysis() as never,
      entryStrategy: entryStrategy(),
      profits: profits() as never,
      evidence: {
        findByIds: () => [
          {
            id: 'ev-market',
            sourceType: 'marketplace',
            collectedAt: '2026-12-01T00:00:00.000Z',
            metadata: {},
          },
        ],
      } as never,
    });

    const built = await service.buildDocument({ productId: 'p1', market });
    expect(built.title).toContain('Linen tote');
    expect(built.document.customers).toContain('thin straps');
    expect(built.document.market).toContain('ev-market');
    expect(built.document.competition).toContain('Comp A');
    expect(built.document.profit).toContain('5');
    expect(built.document.entryPlan).toContain('targetPrice');
    expect(built.document.evidence?.map((entry) => entry.id)).toEqual(['ev-market']);
  });

  it('keeps missing profit and sourcing sections explicit instead of inventing content', async () => {
    const service = new ProductReportService({
      products: { get: () => productDetail() as never },
      analysis: analysis() as never,
      entryStrategy: {
        getEntryStrategy: async () => ({
          productId: 'p1',
          marketId: 'US',
          status: 'conditional' as const,
          missing: ['price_distribution', 'sourcing_quotes_with_evidence'],
          warnings: [],
          evidenceIds: [],
        }),
      },
      profits: {
        listScenarios: () => [],
        listQuotesByProduct: () => [],
        findSupplier: () => undefined,
      } as never,
      evidence: { findByIds: () => [] } as never,
      now: () => new Date('2026-12-15T00:00:00.000Z'),
    });

    const built = await service.buildDocument({ productId: 'p1', market });
    expect(built.document.profit).toBeUndefined();
    expect(built.document.sourcing).toBeUndefined();
    expect(built.document.entryPlan).toContain('状态：conditional');
    expect(built.document.entryPlan).toContain('price_distribution');
    expect(built.document.risks?.join(' ')).toContain('进入策略缺口：price_distribution');
    expect(built.document.risks?.join(' ')).toContain('利润测算');
  });
});
