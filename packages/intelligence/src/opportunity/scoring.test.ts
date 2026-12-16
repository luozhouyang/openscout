import {
  OpportunityScoreSchema,
  type OpportunityScore as ContractOpportunityScore,
} from '@openscout/contracts';
import { describe, expect, it } from 'vitest';

import { handleMissingDimensions } from './missing-data.ts';
import { OPPORTUNITY_DIMENSIONS, OPPORTUNITY_WEIGHTS } from './model.ts';
import { scoreOpportunity } from './scoring.ts';

const ALL_DIMENSIONS = {
  demand: 80,
  growth: 60,
  competition: 70,
  profitability: 90,
  entryFeasibility: 50,
};

describe('OPPORTUNITY_WEIGHTS', () => {
  it('uses the §12.1 weights and sums to 1', () => {
    expect(OPPORTUNITY_WEIGHTS).toEqual({
      demand: 0.25,
      growth: 0.15,
      competition: 0.2,
      profitability: 0.25,
      entryFeasibility: 0.15,
    });
    const total = OPPORTUNITY_DIMENSIONS.reduce(
      (sum, dimension) => sum + OPPORTUNITY_WEIGHTS[dimension],
      0,
    );
    expect(total).toBeCloseTo(1, 10);
  });
});

describe('scoreOpportunity', () => {
  it('computes weighted score when all dimensions exist', () => {
    const score = scoreOpportunity({
      opportunityId: 'opp-1',
      dimensions: ALL_DIMENSIONS,
      evidenceConfidence: 0.9,
      evidenceIds: ['e1'],
    });
    expect(score.totalScore).toBeCloseTo(
      80 * 0.25 + 60 * 0.15 + 70 * 0.2 + 90 * 0.25 + 50 * 0.15,
      2,
    );
    expect(score.evidenceConfidence).toBe(0.9);
    expect(score.missingData).toEqual([]);
    expect(score.coverage).toBeCloseTo(1, 6);
    expect(score.status).toBe('scored');
    expect(score.scoreVersion).toBe('opportunity-v1');
  });

  it('does not treat a missing dimension as zero', () => {
    const score = scoreOpportunity({
      opportunityId: 'opp-2',
      dimensions: {
        demand: 90,
        growth: undefined,
        competition: 70,
        profitability: 80,
        entryFeasibility: undefined,
      },
      evidenceConfidence: 0.4,
      evidenceIds: ['e1'],
    });
    expect(score.totalScore).toBeCloseTo((90 * 0.25 + 70 * 0.2 + 80 * 0.25) / 0.7, 2);
    expect(score.missingData).toEqual(['growth', 'entryFeasibility']);
    expect(score.coverage).toBeCloseTo(0.7, 2);
    expect(score.status).toBe('low_confidence');
    expect(score.dimensions).toEqual({ demand: 90, competition: 70, profitability: 80 });
    expect('growth' in score.dimensions).toBe(false);
    expect('entryFeasibility' in score.dimensions).toBe(false);
  });

  it('marks insufficient data when coverage is below 60%', () => {
    const score = scoreOpportunity({
      opportunityId: 'opp-3',
      dimensions: {
        demand: 90,
        growth: undefined,
        competition: undefined,
        profitability: undefined,
        entryFeasibility: undefined,
      },
      evidenceConfidence: 0.8,
      evidenceIds: ['e1'],
    });
    expect(score.status).toBe('insufficient_data');
    expect(score.coverage).toBeCloseTo(0.25, 6);
    expect(score.missingData).toEqual([
      'growth',
      'competition',
      'profitability',
      'entryFeasibility',
    ]);
  });

  it('never outputs 0 or 100 for missing data', () => {
    const score = scoreOpportunity({
      opportunityId: 'opp-4',
      dimensions: {
        demand: undefined,
        growth: undefined,
        competition: undefined,
        profitability: undefined,
        entryFeasibility: undefined,
      },
      evidenceConfidence: 0,
      evidenceIds: [],
    });
    expect(score.totalScore).toBeUndefined();
    expect(score.status).toBe('insufficient_data');
    expect(score.coverage).toBe(0);
    expect(score.dimensions).toEqual({});
    expect(score.missingData).toEqual([...OPPORTUNITY_DIMENSIONS]);
  });

  it('renormalizes over exactly the available weights and keeps coverage at 60% scored', () => {
    const score = scoreOpportunity({
      opportunityId: 'opp-5',
      dimensions: { demand: 90, growth: 40, competition: 60 },
      evidenceConfidence: 0.8,
      evidenceIds: ['e1'],
    });
    expect(score.coverage).toBeCloseTo(0.6, 6);
    expect(score.status).toBe('scored');
    expect(score.totalScore).toBeCloseTo(
      (90 * 0.25 + 40 * 0.15 + 60 * 0.2) / (0.25 + 0.15 + 0.2),
      6,
    );
  });

  it('flags low confidence only below 0.5', () => {
    const base = {
      opportunityId: 'opp-6',
      dimensions: ALL_DIMENSIONS,
      evidenceIds: ['e1'],
    };

    expect(scoreOpportunity({ ...base, evidenceConfidence: 0.49 }).status).toBe('low_confidence');
    expect(scoreOpportunity({ ...base, evidenceConfidence: 0.5 }).status).toBe('scored');
  });

  it('prefers insufficient_data over low_confidence when both apply', () => {
    const score = scoreOpportunity({
      opportunityId: 'opp-7',
      dimensions: { demand: 90 },
      evidenceConfidence: 0.1,
      evidenceIds: [],
    });
    expect(score.status).toBe('insufficient_data');
  });

  it('treats out-of-range and non-finite dimensions as missing, never clamped', () => {
    const score = scoreOpportunity({
      opportunityId: 'opp-8',
      dimensions: {
        demand: 150,
        growth: -20,
        competition: Number.NaN,
        profitability: Number.POSITIVE_INFINITY,
        entryFeasibility: 55,
      },
      evidenceConfidence: 2,
      evidenceIds: ['e1'],
    });
    expect(score.dimensions).toEqual({ entryFeasibility: 55 });
    expect(score.missingData).toEqual(['demand', 'growth', 'competition', 'profitability']);
    expect(score.coverage).toBeCloseTo(0.15, 6);
    expect(score.evidenceConfidence).toBe(1);
    expect(score.totalScore).toBe(55);
    expect(score.status).toBe('insufficient_data');
  });

  it('keeps measured 0 and 100 as real scores', () => {
    const zero = scoreOpportunity({
      opportunityId: 'opp-zero',
      dimensions: { demand: 0, growth: 0, competition: 0, profitability: 0, entryFeasibility: 0 },
      evidenceConfidence: 0.9,
      evidenceIds: ['e1'],
    });
    expect(zero.totalScore).toBe(0);
    expect(zero.status).toBe('scored');

    const perfect = scoreOpportunity({
      opportunityId: 'opp-100',
      dimensions: {
        demand: 100,
        growth: 100,
        competition: 100,
        profitability: 100,
        entryFeasibility: 100,
      },
      evidenceConfidence: 1,
      evidenceIds: ['e1'],
    });
    expect(perfect.totalScore).toBe(100);
    expect(perfect.totalScore).toBeGreaterThanOrEqual(0);
    expect(perfect.totalScore).toBeLessThanOrEqual(100);
  });

  it('clamps a negative or non-finite evidence confidence to 0', () => {
    const dimensions = ALL_DIMENSIONS;
    expect(
      scoreOpportunity({
        opportunityId: 'opp-9',
        dimensions,
        evidenceConfidence: -1,
        evidenceIds: ['e1'],
      }).evidenceConfidence,
    ).toBe(0);
    expect(
      scoreOpportunity({
        opportunityId: 'opp-10',
        dimensions,
        evidenceConfidence: Number.NaN,
        evidenceIds: ['e1'],
      }).evidenceConfidence,
    ).toBe(0);
  });

  it('rejects an empty or whitespace-only opportunity id', () => {
    expect(() =>
      scoreOpportunity({
        opportunityId: '',
        dimensions: ALL_DIMENSIONS,
        evidenceConfidence: 0.9,
        evidenceIds: ['e1'],
      }),
    ).toThrow(TypeError);

    expect(() =>
      scoreOpportunity({
        opportunityId: '   ',
        dimensions: ALL_DIMENSIONS,
        evidenceConfidence: 0.9,
        evidenceIds: ['e1'],
      }),
    ).toThrow(TypeError);
  });

  it('trims a valid opportunity id', () => {
    const score = scoreOpportunity({
      opportunityId: '  opp-trimmed  ',
      dimensions: ALL_DIMENSIONS,
      evidenceConfidence: 0.9,
      evidenceIds: ['e1'],
    });
    expect(score.opportunityId).toBe('opp-trimmed');
  });

  it('treats a supplied dimension without any evidence as missing (coverage drops)', () => {
    const score = scoreOpportunity({
      opportunityId: 'opp-evidence-free',
      dimensions: ALL_DIMENSIONS,
      evidenceConfidence: 0.9,
      evidenceIds: [],
    });
    expect(score.status).toBe('insufficient_data');
    expect(score.totalScore).toBeUndefined();
    expect(score.coverage).toBe(0);
    expect(score.dimensions).toEqual({});
    expect(score.missingData).toEqual([...OPPORTUNITY_DIMENSIONS]);
  });

  it('ignores blank evidence ids when deciding whether a dimension is measured', () => {
    const score = scoreOpportunity({
      opportunityId: 'opp-blank-evidence',
      dimensions: { demand: 90 },
      evidenceConfidence: 0.9,
      evidenceIds: ['', '   '],
    });
    expect(score.missingData).toEqual([...OPPORTUNITY_DIMENSIONS]);
    expect(score.totalScore).toBeUndefined();
  });

  it('accepts per-dimension evidence without score-level evidence', () => {
    const score = scoreOpportunity({
      opportunityId: 'opp-dimension-evidence',
      dimensions: { demand: 90, growth: 40, competition: 60 },
      evidenceConfidence: 0.8,
      dimensionEvidence: {
        demand: ['e1'],
        growth: ['e2'],
        competition: ['e3'],
      },
    });
    expect(score.status).toBe('scored');
    expect(score.totalScore).toBeCloseTo(
      (90 * 0.25 + 40 * 0.15 + 60 * 0.2) / (0.25 + 0.15 + 0.2),
      6,
    );
    expect(score.coverage).toBeCloseTo(0.6, 6);
    expect(score.missingData).toEqual(['profitability', 'entryFeasibility']);
  });

  it('lets an explicit empty per-dimension evidence list override score-level evidence', () => {
    const score = scoreOpportunity({
      opportunityId: 'opp-override',
      dimensions: ALL_DIMENSIONS,
      evidenceConfidence: 0.9,
      evidenceIds: ['e1'],
      dimensionEvidence: { growth: [] },
    });
    expect(score.missingData).toEqual(['growth']);
    expect(score.coverage).toBeCloseTo(0.85, 6);
    expect(score.status).toBe('scored');
  });

  it('produces output accepted by the shared contract, including partial and empty scores', () => {
    const partial = scoreOpportunity({
      opportunityId: 'opp-contract',
      dimensions: { demand: 90, competition: 70 },
      evidenceConfidence: 0.4,
      evidenceIds: ['e1'],
    });
    const typed: ContractOpportunityScore = partial;
    expect(typed.totalScore).toBeCloseTo((90 * 0.25 + 70 * 0.2) / 0.45, 6);
    expect(OpportunityScoreSchema.safeParse(partial).success).toBe(true);

    const empty = scoreOpportunity({
      opportunityId: 'opp-contract-empty',
      dimensions: {},
      evidenceConfidence: 0,
      evidenceIds: [],
    });
    expect(OpportunityScoreSchema.safeParse(empty).success).toBe(true);
  });
});

describe('handleMissingDimensions', () => {
  it('reports available and missing dimensions with weight coverage', () => {
    const result = handleMissingDimensions(
      {
        demand: 90,
        growth: undefined,
        competition: 70,
        profitability: 80,
        entryFeasibility: undefined,
      },
      { evidenceIds: ['e1'] },
    );
    expect(result.availableDimensions).toEqual(['demand', 'competition', 'profitability']);
    expect(result.missingDimensions).toEqual(['growth', 'entryFeasibility']);
    expect(result.unevidencedDimensions).toEqual([]);
    expect(result.availableWeight).toBeCloseTo(0.7, 6);
    expect(result.totalWeight).toBeCloseTo(1, 10);
    expect(result.coverage).toBeCloseTo(0.7, 6);
    expect(result.totalScore).toBeCloseTo((90 * 0.25 + 70 * 0.2 + 80 * 0.25) / 0.7, 6);
  });

  it('reports unevidenced dimensions and excludes them from coverage', () => {
    const result = handleMissingDimensions({ demand: 90, growth: 40 }, { evidenceIds: [] });
    expect(result.availableDimensions).toEqual([]);
    expect(result.missingDimensions).toEqual([...OPPORTUNITY_DIMENSIONS]);
    expect(result.unevidencedDimensions).toEqual(['demand', 'growth']);
    expect(result.totalScore).toBeUndefined();
  });

  it('returns no score when no dimensions are available', () => {
    const result = handleMissingDimensions({});
    expect(result.totalScore).toBeUndefined();
    expect(result.coverage).toBe(0);
    expect(result.availableDimensions).toEqual([]);
    expect(result.missingDimensions).toEqual([...OPPORTUNITY_DIMENSIONS]);
  });
});
