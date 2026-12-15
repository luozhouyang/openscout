import { EntryStrategyService, ProductReportService } from '@product-scout/core';
import { computeObservationTrend } from '@product-scout/intelligence';
import { calculateProfit } from '@product-scout/profit-engine';
import { generateMarkdownReport } from '@product-scout/report-engine';
import { describe, expect, it } from 'vitest';

import { buildSixQuestionFixture } from '../fixtures/six-question/fixture.ts';

const fixture = buildSixQuestionFixture();

describe('six-question acceptance fixture', () => {
  it('produces evidence-backed outputs for all six questions without fake zeros', async () => {
    const trend = computeObservationTrend({
      period: { start: '2026-01-01T00:00:00.000Z', end: '2026-12-31T23:59:59.999Z' },
      observations: fixture.observations,
    });
    expect(trend.status).toBe('ok');
    expect(trend.reviewVelocity?.method).toBe('listing_observation_proxy');
    expect(trend.evidenceIds.length).toBeGreaterThan(0);

    expect(fixture.demand.priceDistribution?.median).toBe(25);
    expect(fixture.competition.differentiationOpportunities).toContain(
      'Bundle with matching frame',
    );
    expect(fixture.customer.countryDistribution[0]?.country).toBe('US');
    expect(fixture.reviews[0]?.country).toBe('United States');
    expect(fixture.socialComments[0]?.text).toContain('thin straps');
    const calculation = calculateProfit({
      sellingPrice: 28,
      quantity: 1,
      feeRule: fixture.feeRule,
      costs: {
        purchaseCost: fixture.quote.unitPrice,
        productionCost: 0,
        packagingCost: 0,
        inboundShipping: 0,
        outboundShipping: 0,
        platformFees: 0,
        paymentFees: 0,
        advertisingCost: 0,
        refundAllowance: 0,
        taxCost: 0,
        otherCosts: 0,
        currency: 'USD',
      },
    });
    expect(Number.isFinite(calculation.netProfit)).toBe(true);

    const entry = new EntryStrategyService({
      products: { get: () => fixture.product },
      analysis: {
        getDemandAnalysis: async () => fixture.demand,
        getCompetitionAnalysis: async () => fixture.competition,
        getCustomerAnalysis: async () => fixture.customer,
      },
      profits: {
        listQuotesByProduct: () => [fixture.quote],
        findSupplier: () => fixture.supplier,
      },
    });
    const strategy = await entry.getEntryStrategy({ productId: 'p1', market: fixture.market });
    expect(strategy.status).toBe('available');
    expect(strategy.strategy?.pricingStrategy.targetPrice).toBe(28);
    expect(strategy.strategy?.sourcingRecommendations[0]?.evidenceIds).toEqual(['ev-quote-1']);

    const reportService = new ProductReportService({
      products: { get: () => fixture.product },
      analysis: {
        getDemandAnalysis: async () => fixture.demand,
        getCompetitionAnalysis: async () => fixture.competition,
        getCustomerAnalysis: async () => fixture.customer,
      },
      entryStrategy: {
        getEntryStrategy: async () => strategy,
      },
      profits: {
        listScenarios: () => [],
        listQuotesByProduct: () => [fixture.quote],
        findSupplier: () => fixture.supplier,
      },
      evidence: { findByIds: () => [] },
      now: () => new Date('2026-12-15T00:00:00.000Z'),
    });
    const report = await reportService.buildDocument({ productId: 'p1', market: fixture.market });
    expect(report.evidenceIds.length).toBeGreaterThan(0);
    expect(report.document.opportunity).toContain('botanical wall art');
    expect(report.document.customers).toContain('colors look different in person');
    expect(report.document.market).toContain('listingCount');
    expect(report.document.competition).toContain('Bundle with matching frame');
    expect(report.document.sourcing).toContain('ev-quote-1');
    expect(report.document.entryPlan).toContain('targetPrice');
    expect(report.document.profit).toBeUndefined(); // 利润场景未提供时不编造利润章节
    const markdown = generateMarkdownReport(report.document);
    for (const heading of [
      '执行摘要',
      '商品机会概述',
      '目标消费者',
      '市场表现',
      '竞争格局',
      '利润测算',
      '采购和差异化建议',
      '市场进入计划',
      '数据来源',
      '风险和不确定性',
    ]) {
      expect(markdown).toContain(`## ${heading}`);
    }
    expect(markdown).toContain('目标消费者');
    expect(markdown).toContain('市场进入计划');
    expect(markdown).toMatch(/## 利润测算\n\n无可用数据/u); // 利润场景未提供时保持诚实缺失
  });
});
