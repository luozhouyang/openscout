import { describe, expect, it } from 'vitest';

import { buildOpportunityScoreDraft } from './opportunity-scoring.ts';

describe('buildOpportunityScoreDraft', () => {
  it('keeps total score absent when coverage is below 0.6', () => {
    const result = buildOpportunityScoreDraft({
      opportunityId: 'opportunity:niche:mug',
      confidence: 0.8,
      dimensions: { demand: { score: 80, evidenceIds: ['ev-1'] } },
    });

    expect(result.score).toBeUndefined();
    expect(result.breakdown.status).toBe('insufficient_data');
    expect(result.breakdown.coverage).toBeCloseTo(0.25);
    expect(result.breakdown.missingData).toEqual([
      'growth',
      'competition',
      'profitability',
      'entryFeasibility',
    ]);
    expect(result.scoreDrafts).toEqual([
      expect.objectContaining({ dimension: 'demand', score: 80, evidenceIds: ['ev-1'] }),
    ]);
    expect(result.evidence).toEqual([{ evidenceId: 'ev-1', dimension: 'demand' }]);
  });

  it('emits a total score once evidence-backed dimensions reach coverage 0.6', () => {
    const result = buildOpportunityScoreDraft({
      opportunityId: 'opportunity:niche:mug',
      confidence: 0.7,
      dimensions: {
        demand: { score: 80, evidenceIds: ['ev-1'] },
        competition: { score: 60, evidenceIds: ['ev-2'] },
        profitability: { score: 70, evidenceIds: ['ev-3'] },
      },
    });

    expect(result.score).toBeCloseTo(70.7142857143, 6); // (80*0.25 + 60*0.2 + 70*0.25) / 0.7
    expect(result.breakdown.coverage).toBeCloseTo(0.7);
    expect(result.scoreDrafts.map((draft) => draft.dimension)).toEqual([
      'demand',
      'competition',
      'profitability',
    ]);
  });

  it('drops dimensions without evidence ids instead of scoring them', () => {
    const result = buildOpportunityScoreDraft({
      opportunityId: 'op-1',
      confidence: 0.9,
      dimensions: { demand: { score: 90, evidenceIds: [] } },
    });
    expect(result.score).toBeUndefined();
    expect(result.scoreDrafts).toEqual([]);
    expect(result.breakdown.coverage).toBe(0);
  });
});
