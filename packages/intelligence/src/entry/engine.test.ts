import { MarketEntryStrategySchema } from '@openscout/contracts';
import { describe, expect, it } from 'vitest';

import { buildMarketEntryStrategy, generateMarketEntryStrategy } from './engine.ts';

const baseInput = {
  opportunityId: 'opp-1',
  targetMarkets: ['US'],
  productConcepts: [],
  differentiationStrategies: [],
  sourcingRecommendations: [],
  pricingStrategy: { targetPrice: 20, rationale: 'observed median', evidenceIds: ['e1'] },
  listingStrategy: { title: '', keywords: [], evidenceIds: [] },
  marketingStrategy: { channels: [], evidenceIds: [] },
  risks: [],
  actionPlan: [],
  evidenceIds: ['e1'],
} as const;

describe('buildMarketEntryStrategy', () => {
  it('does not invent suppliers when no quotes exist', () => {
    const strategy = buildMarketEntryStrategy(baseInput);

    expect(strategy.sourcingRecommendations).toEqual([]);
    expect(JSON.stringify(strategy)).not.toContain('supplierName');
  });

  it('keeps the documented builder name as an alias', () => {
    expect(buildMarketEntryStrategy).toBe(generateMarketEntryStrategy);
  });

  it('always reports a data gap and a competition risk', () => {
    const strategy = buildMarketEntryStrategy(baseInput);

    expect(strategy.risks.map((risk) => risk.category)).toEqual(
      expect.arrayContaining(['data_gap', 'competition']),
    );
  });

  it('normalizes target markets and preserves only evidence-backed sourcing data', () => {
    const strategy = buildMarketEntryStrategy({
      ...baseInput,
      targetMarkets: [' US ', 'us', 'DE', ''],
      sourcingRecommendations: [
        {
          supplierId: 'supplier-1',
          quoteId: 'quote-1',
          rationale: 'verified quote',
          score: 88,
          evidenceIds: ['quote-evidence', ''],
        },
        {
          supplierId: 'supplier-2',
          rationale: 'no evidence attached',
          evidenceIds: [],
        },
      ],
    });

    expect(strategy.targetMarkets).toEqual(['US', 'DE']);
    expect(strategy.sourcingRecommendations).toEqual([
      {
        supplierId: 'supplier-1',
        quoteId: 'quote-1',
        rationale: 'verified quote',
        score: 88,
        evidenceIds: ['quote-evidence'],
      },
    ]);
  });

  it('emits a contract-valid strategy without fabricating evidence ids', () => {
    const strategy = generateMarketEntryStrategy({
      ...baseInput,
      listingStrategy: {
        title: 'Travel organizer',
        keywords: ['travel', ' organizer ', 'travel', ''],
        descriptionPoints: ['fits a carry-on'],
        imageGuidance: [],
        evidenceIds: ['e2'],
      },
      marketingStrategy: {
        channels: [' search ', 'search'],
        messaging: ['pack light'],
        launchPlan: [],
        evidenceIds: ['e3'],
      },
    });

    expect(MarketEntryStrategySchema.safeParse(strategy).success).toBe(true);
    expect(strategy.listingStrategy.titleTemplate).toBe('Travel organizer');
    expect(strategy.listingStrategy.keywords).toEqual(['travel', 'organizer']);
    expect(strategy.marketingStrategy.channels).toEqual(['search']);

    const inputEvidence = new Set(['e1', 'e2', 'e3']);
    for (const evidenceId of strategy.evidenceIds ?? []) {
      expect(inputEvidence.has(evidenceId)).toBe(true);
    }
    expect(strategy.risks.flatMap((risk) => risk.evidenceIds)).toEqual([]);
  });

  it('keeps existing risks and uses deterministic defaults only when absent', () => {
    const strategy = buildMarketEntryStrategy({
      ...baseInput,
      risks: [
        {
          category: 'competition',
          description: 'Established brands dominate the first page.',
          severity: 'high',
          evidenceIds: ['e4'],
        },
      ],
    });

    const competitionRisks = strategy.risks.filter((risk) => risk.category === 'competition');
    expect(competitionRisks).toHaveLength(1);
    expect(competitionRisks[0]?.description).toBe('Established brands dominate the first page.');
    expect(strategy.risks.some((risk) => risk.category === 'data_gap')).toBe(true);
  });

  it('rejects invalid entry inputs instead of inventing attributes', () => {
    expect(() =>
      buildMarketEntryStrategy({
        ...baseInput,
        opportunityId: '   ',
      }),
    ).toThrow(/opportunityId/);

    expect(() =>
      buildMarketEntryStrategy({
        ...baseInput,
        pricingStrategy: { targetPrice: -1, evidenceIds: ['e1'] },
      }),
    ).toThrow(/targetPrice/);

    expect(() =>
      buildMarketEntryStrategy({
        ...baseInput,
        pricingStrategy: { targetPrice: 20, evidenceIds: [] },
      }),
    ).toThrow(/evidenceIds/);

    expect(() =>
      buildMarketEntryStrategy({
        ...baseInput,
        risks: [
          {
            category: 'competition',
            description: 'Risk',
            severity: 'critical' as 'high',
          },
        ],
      }),
    ).toThrow(/severity/);

    expect(() =>
      buildMarketEntryStrategy({
        ...baseInput,
        actionPlan: [{ id: 'action-1', title: 'Launch', status: 'unknown' as 'pending' }],
      }),
    ).toThrow(/status/);
  });

  it('drops non-empty recommendations that have no evidence and surfaces the gap', () => {
    const strategy = buildMarketEntryStrategy({
      ...baseInput,
      productConcepts: [
        {
          name: 'Compression cube',
          description: 'A packing cube with compression',
          differentiation: 'Saves carry-on space',
          evidenceIds: [],
        },
      ],
      listingStrategy: {
        title: 'Compression travel cube',
        keywords: ['travel', 'compression'],
        evidenceIds: [],
      },
      marketingStrategy: {
        channels: ['search'],
        evidenceIds: [],
      },
    });

    expect(strategy.productConcepts).toEqual([]);
    expect(strategy.listingStrategy.titleTemplate).toBeUndefined();
    expect(strategy.listingStrategy.keywords).toEqual([]);
    expect(strategy.marketingStrategy.channels).toEqual([]);
    expect(strategy.risks.some((risk) => risk.category === 'data_gap')).toBe(true);
  });

  it('marks a missing currency with XXX and a data gap instead of fabricating USD', () => {
    const strategy = buildMarketEntryStrategy(baseInput);

    expect(strategy.pricingStrategy.currency).toBe('XXX');
    const dataGap = strategy.risks.find((risk) => risk.category === 'data_gap');
    expect(dataGap?.description).toContain('币种');
  });
});
