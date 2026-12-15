import type { ProfitCalculationInput, ProfitScenario } from '@product-scout/contracts';
import {
  createDatabase,
  OpportunityRepository,
  OpportunityScoringRepository,
  ProductLinkRepository,
} from '@product-scout/database';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  scoreCompetitionHhi,
  scoreGrowthRate,
  scoreProfitabilityMargin,
} from './opportunity-scoring.ts';
import { OpportunityScoringService } from './opportunity-scoring-service.ts';

const NOW = '2026-12-15T10:00:00.000Z';

const PROFIT_INPUT: ProfitCalculationInput = {
  sellingPrice: 20,
  quantity: 1,
  costs: {
    purchaseCost: 4,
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
  feeRule: {
    platform: 'etsy',
    market: 'US',
    effectiveFrom: '2026-01-01T00:00:00.000Z',
  },
};

function profitScenario(
  netMargin: number,
  overrides: Partial<ProfitScenario> = {},
): ProfitScenario {
  const { input: overrideInput, ...rest } = overrides;
  const quoteEvidenceId = overrideInput?.quoteEvidenceId ?? 'ev-quote';
  return {
    id: 'scenario-1',
    productId: 'p1',
    name: 'Base case',
    result: {
      revenue: 20,
      totalVariableCost: 6,
      grossProfit: 14,
      netProfit: netMargin * 20,
      grossMargin: 0.7,
      netMargin,
      breakEvenPrice: 10,
    },
    createdAt: NOW,
    ...rest,
    input:
      overrideInput === undefined
        ? { ...PROFIT_INPUT, quoteEvidenceId }
        : { ...PROFIT_INPUT, ...overrideInput },
  };
}

let handle: ReturnType<typeof createDatabase>;
let opportunities: OpportunityRepository;
let assessments: OpportunityScoringRepository;
let links: ProductLinkRepository;
let service: OpportunityScoringService;
let sequence = 0;

function seedOpportunity(id: string, score?: number): void {
  opportunities.upsert({
    id,
    name: `Opportunity ${id}`,
    targetMarkets: ['US'],
    platforms: ['etsy'],
    status: 'candidate',
    ...(score === undefined ? {} : { score }),
    createdAt: NOW,
  });
}

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  opportunities = new OpportunityRepository(handle.db, () => `score-${++sequence}`);
  assessments = new OpportunityScoringRepository(handle.db);
  links = new ProductLinkRepository(handle.db);
  service = new OpportunityScoringService({
    assessments,
    opportunities,
    links,
    now: () => NOW,
    createId: () => `id-${++sequence}`,
  });
});

afterEach(() => handle.close());

describe('opportunity scoring closed loop', () => {
  it('recomputes coverage 0.6 and a total score from three evidenced dimensions', () => {
    seedOpportunity('opp-1');
    links.linkOpportunity({ productId: 'p1', opportunityId: 'opp-1', origin: 'promoted' });

    service.replaceProductDimension('p1', 'growth', {
      score: scoreGrowthRate(0.1),
      confidence: 0.8,
      evidenceIds: ['ev-growth'],
      method: 'growth_rate_centered_50',
      assessedAt: NOW,
    });
    service.replaceProductDimension('p1', 'competition', {
      score: scoreCompetitionHhi(0.2),
      confidence: 0.4,
      evidenceIds: ['ev-competition'],
      method: 'competition_hhi_inverse',
      assessedAt: NOW,
    });
    service.recordProfitability('p1', profitScenario(0.3));

    const breakdown = service.recompute('opp-1');
    expect(breakdown.coverage).toBeCloseTo(0.6);
    expect(breakdown.status).toBe('scored');
    expect(breakdown.dimensions).toEqual({ growth: 60, competition: 80, profitability: 30 });
    expect(breakdown.totalScore).toBeCloseTo(54.1666666667, 6);

    const stored = opportunities.findById('opp-1');
    expect(stored?.score).toBeCloseTo(54.1666666667, 6);

    const rows = opportunities.listScores('opp-1');
    expect(rows).toHaveLength(3);
    const growthRow = rows.find((row) => row.dimension === 'growth');
    expect(growthRow?.explanation).toContain('growth_rate_centered_50');

    const before = rows.map((row) => row.id);
    service.recompute('opp-1');
    const after = opportunities.listScores('opp-1');
    expect(after).toHaveLength(3);
    expect(after.map((row) => row.id)).toEqual(before);
  });

  it('passes the same snapshot payload to replaceScoreSnapshot on duplicate recompute', () => {
    const replaceScoreSnapshot = vi.fn(
      (_opportunityId: string, _input: unknown, _now?: string) => ({ changed: true }),
    );
    const assessment = {
      opportunityId: 'opp-1',
      productId: 'p1',
      dimension: 'growth' as const,
      score: 60,
      confidence: 0.8,
      evidenceIds: ['ev-g'],
      method: 'growth_rate_centered_50',
      assessedAt: NOW,
      updatedAt: NOW,
    };
    const fake = new OpportunityScoringService({
      assessments: {
        list: vi.fn(() => [assessment]),
        upsert: vi.fn(),
        delete: vi.fn(),
      },
      opportunities: { replaceScoreSnapshot },
      links: {
        listOpportunities: vi.fn(() => [
          {
            productId: 'p1',
            opportunityId: 'opp-1',
            origin: 'manual' as const,
            createdAt: NOW,
          },
        ]),
      },
      now: () => NOW,
    });

    fake.recompute('opp-1');
    fake.recompute('opp-1');
    expect(replaceScoreSnapshot).toHaveBeenCalledTimes(2);
    expect(replaceScoreSnapshot.mock.calls[0]?.[1]).toEqual(
      replaceScoreSnapshot.mock.calls[1]?.[1],
    );
  });

  it('keeps the total score absent below coverage 0.6 but records the measured dimension', () => {
    seedOpportunity('opp-1');
    links.linkOpportunity({ productId: 'p1', opportunityId: 'opp-1', origin: 'promoted' });

    service.recordProfitability('p1', profitScenario(0.3));

    const breakdown = service.recompute('opp-1');
    expect(breakdown.totalScore).toBeUndefined();
    expect(breakdown.status).toBe('insufficient_data');
    expect(breakdown.coverage).toBeCloseTo(0.25);
    expect(breakdown.dimensions).toEqual({ profitability: 30 });
    expect(breakdown.missingData).toEqual(['demand', 'growth', 'competition', 'entryFeasibility']);
    expect(opportunities.findById('opp-1')?.score).toBeUndefined();
    expect(opportunities.listScores('opp-1')).toEqual([
      expect.objectContaining({ dimension: 'profitability', score: 30, evidenceIds: ['ev-quote'] }),
    ]);
  });

  it('does not write assessments without evidence ids', () => {
    seedOpportunity('opp-1');
    links.linkOpportunity({ productId: 'p1', opportunityId: 'opp-1', origin: 'promoted' });

    service.replaceProductDimension('p1', 'growth', {
      score: 60,
      confidence: 0.8,
      evidenceIds: [],
      method: 'growth_rate_centered_50',
      assessedAt: NOW,
    });
    service.replaceProductDimension('p1', 'competition', {
      score: 80,
      confidence: 0.7,
      evidenceIds: ['   '],
      method: 'competition_hhi_inverse',
      assessedAt: NOW,
    });

    expect(assessments.list('opp-1')).toEqual([]);
    expect(opportunities.listScores('opp-1')).toEqual([]);
  });

  it('does not score a profit scenario without quote evidence or matching product', () => {
    seedOpportunity('opp-1');
    links.linkOpportunity({ productId: 'p1', opportunityId: 'opp-1', origin: 'promoted' });

    const noQuote = profitScenario(0.3);
    delete noQuote.input.quoteEvidenceId;
    service.recordProfitability('p1', noQuote);
    service.recordProfitability('p1', profitScenario(0.3, { productId: 'p2' }));

    expect(assessments.list('opp-1')).toEqual([]);
    expect(opportunities.listScores('opp-1')).toEqual([]);
  });

  it('aggregates the same dimension across multiple products by mean and evidence union', () => {
    seedOpportunity('opp-1');
    links.linkOpportunity({ productId: 'p1', opportunityId: 'opp-1', origin: 'manual' });
    links.linkOpportunity({ productId: 'p2', opportunityId: 'opp-1', origin: 'manual' });

    service.replaceProductDimension('p1', 'growth', {
      score: 60,
      confidence: 0.8,
      evidenceIds: ['ev-a'],
      method: 'growth_rate_centered_50',
      assessedAt: NOW,
    });
    service.replaceProductDimension('p2', 'growth', {
      score: 81,
      confidence: 0.6,
      evidenceIds: ['ev-b', 'ev-a'],
      method: 'growth_rate_centered_50',
      assessedAt: NOW,
    });

    const breakdown = service.recompute('opp-1');
    expect(breakdown.dimensions).toEqual({ growth: 70.5 });
    expect(breakdown.evidenceConfidence).toBeCloseTo(0.7);
    expect(breakdown.coverage).toBeCloseTo(0.15);
    expect(breakdown.totalScore).toBeUndefined();
    expect(breakdown.missingData).toEqual([
      'demand',
      'competition',
      'profitability',
      'entryFeasibility',
    ]);
    const row = opportunities.listScores('opp-1')[0];
    expect(row?.score).toBe(70.5);
    expect(row?.evidenceIds).toEqual(['ev-a', 'ev-b']);
    expect(row?.explanation).toContain('method=growth_rate_centered_50');
  });

  it('deletes a cleared product dimension and recomputes coverage and total score', () => {
    seedOpportunity('opp-1');
    links.linkOpportunity({ productId: 'p1', opportunityId: 'opp-1', origin: 'manual' });
    service.replaceProductDimension('p1', 'growth', {
      score: scoreGrowthRate(0.1),
      confidence: 0.8,
      evidenceIds: ['ev-growth'],
      method: 'growth_rate_centered_50',
      assessedAt: NOW,
    });
    service.replaceProductDimension('p1', 'competition', {
      score: scoreCompetitionHhi(0.2),
      confidence: 0.4,
      evidenceIds: ['ev-competition'],
      method: 'competition_hhi_inverse',
      assessedAt: NOW,
    });
    service.recordProfitability('p1', profitScenario(0.3));
    expect(service.recompute('opp-1').totalScore).toBeDefined();

    service.replaceProductDimension('p1', 'growth', undefined);

    expect(assessments.list('opp-1').map((entry) => entry.dimension)).toEqual([
      'competition',
      'profitability',
    ]);
    const breakdown = service.recompute('opp-1');
    expect(breakdown.dimensions).toEqual({ competition: 80, profitability: 30 });
    expect(breakdown.coverage).toBeCloseTo(0.45);
    expect(breakdown.totalScore).toBeUndefined();
    expect(breakdown.status).toBe('insufficient_data');
    expect(opportunities.findById('opp-1')?.score).toBeUndefined();
    expect(opportunities.listScores('opp-1').map((row) => row.dimension)).toEqual([
      'competition',
      'profitability',
    ]);
  });

  it('clears a stale profitability assessment when a product scenario has no valid quote evidence', () => {
    seedOpportunity('opp-1');
    links.linkOpportunity({ productId: 'p1', opportunityId: 'opp-1', origin: 'promoted' });
    service.replaceProductDimension('p1', 'growth', {
      score: scoreGrowthRate(0.1),
      confidence: 0.8,
      evidenceIds: ['ev-growth'],
      method: 'growth_rate_centered_50',
      assessedAt: NOW,
    });
    service.replaceProductDimension('p1', 'competition', {
      score: scoreCompetitionHhi(0.2),
      confidence: 0.4,
      evidenceIds: ['ev-competition'],
      method: 'competition_hhi_inverse',
      assessedAt: NOW,
    });
    service.recordProfitability('p1', profitScenario(0.3));
    expect(service.recompute('opp-1').totalScore).toBeDefined();

    const noQuote = profitScenario(0.3);
    delete noQuote.input.quoteEvidenceId;
    service.recordProfitability('p1', noQuote);

    expect(assessments.list('opp-1').map((entry) => entry.dimension)).toEqual([
      'competition',
      'growth',
    ]);
    const breakdown = service.recompute('opp-1');
    expect(breakdown.dimensions).toEqual({ growth: 60, competition: 80 });
    expect(breakdown.coverage).toBeCloseTo(0.35);
    expect(breakdown.totalScore).toBeUndefined();
    expect(breakdown.status).toBe('insufficient_data');
    expect(opportunities.findById('opp-1')?.score).toBeUndefined();
    expect(
      opportunities
        .listScores('opp-1')
        .map((row) => row.dimension)
        .sort(),
    ).toEqual(['competition', 'growth']);
  });

  it('recomputes every opportunity linked to a product and returns method scores', () => {
    seedOpportunity('opp-1');
    seedOpportunity('opp-2');
    links.linkOpportunity({ productId: 'p1', opportunityId: 'opp-1', origin: 'manual' });
    links.linkOpportunity({ productId: 'p1', opportunityId: 'opp-2', origin: 'manual' });

    expect(scoreGrowthRate(0.6)).toBe(100);
    expect(scoreGrowthRate(-0.6)).toBe(0);
    expect(scoreCompetitionHhi(0.2)).toBe(80);
    expect(scoreProfitabilityMargin(0.3)).toBe(30);

    const results = service.recomputeForProduct('p1');
    expect(results).toHaveLength(2);
    expect(results.every((entry) => entry.totalScore === undefined)).toBe(true);

    service.replaceProductDimension('p1', 'growth', {
      score: scoreGrowthRate(0.1),
      confidence: 0.8,
      evidenceIds: ['ev-growth'],
      method: 'growth_rate_centered_50',
      assessedAt: NOW,
    });
    expect(opportunities.listScores('opp-1')).toHaveLength(1);
    expect(opportunities.listScores('opp-2')).toHaveLength(1);
  });
});
