import {
  OpportunityDetailSchema,
  type Opportunity,
  type OpportunityEvidence,
} from '@product-scout/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
  createOpportunitiesIpcHandlers,
  type OpportunityRecordSource,
  type OpportunityScoreRecordSource,
} from './opportunities';

const OPPORTUNITY: Opportunity = {
  id: 'opp-1',
  nicheId: 'niche-1',
  name: 'Travel organizer',
  description: 'Compression packing cube',
  targetMarkets: ['US'],
  platforms: ['etsy'],
  status: 'shortlisted',
  score: 82,
  confidence: 0.8,
  createdAt: '2026-12-01T00:00:00.000Z',
};

const SCORES: OpportunityScoreRecordSource[] = [
  {
    dimension: 'demand',
    score: 80,
    confidence: 0.8,
    createdAt: '2026-12-01T00:00:00.000Z',
  },
  {
    dimension: 'demand',
    score: 85,
    confidence: 0.9,
    createdAt: '2026-12-02T00:00:00.000Z',
  },
  {
    dimension: 'growth',
    score: 70,
    createdAt: '2026-12-01T00:00:00.000Z',
  },
];

const EVIDENCE_LINKS: OpportunityEvidence[] = [
  { opportunityId: 'opp-1', evidenceId: 'ev-entry', dimension: 'entryFeasibility', weight: 1.2 },
  { opportunityId: 'opp-1', evidenceId: 'ev-demand', dimension: 'demand', weight: 0.5 },
];

function stubSource(overrides: Partial<OpportunityRecordSource> = {}): OpportunityRecordSource {
  return {
    findById: vi.fn(() => OPPORTUNITY),
    list: vi.fn(() => [OPPORTUNITY]),
    getLatestScores: vi.fn(() => SCORES),
    listEvidence: vi.fn(() => EVIDENCE_LINKS),
    ...overrides,
  };
}

describe('opportunities.list', () => {
  it('passes the contract filters and default pagination to the repository', async () => {
    const source = stubSource();
    const handlers = createOpportunitiesIpcHandlers({ opportunities: source });

    await expect(handlers['opportunities.list']({})).resolves.toEqual([OPPORTUNITY]);
    expect(source.list).toHaveBeenCalledWith({ limit: 50, offset: 0 });

    await handlers['opportunities.list']({
      limit: 10,
      offset: 5,
      nicheId: 'niche-1',
      status: 'shortlisted',
      minScore: 60,
    });
    expect(source.list).toHaveBeenLastCalledWith({
      limit: 10,
      offset: 5,
      nicheId: 'niche-1',
      status: 'shortlisted',
      minScore: 60,
    });
  });
});

describe('opportunities.get', () => {
  it('returns the opportunity, latest score snapshot and evidence links', async () => {
    const source = stubSource();
    const handlers = createOpportunitiesIpcHandlers({ opportunities: source });

    const detail = await handlers['opportunities.get']({ id: 'opp-1' });
    expect(OpportunityDetailSchema.parse(detail)).toEqual(detail);

    expect(detail.opportunity).toEqual(OPPORTUNITY);
    expect(detail.score).toEqual({
      opportunityId: 'opp-1',
      totalScore: 82,
      dimensions: { demand: 85, growth: 70 },
      evidenceConfidence: 0.9,
      missingData: ['competition', 'profitability', 'entryFeasibility'],
      scoreVersion: 'latest-per-dimension',
      coverage: 0.4,
      status: 'insufficient_data',
    });
    // Newest demand row wins; weights are clamped to the 0–1 contract range.
    expect(detail.evidence).toEqual([
      { opportunityId: 'opp-1', evidenceId: 'ev-demand', dimension: 'demand', weight: 0.5 },
      {
        opportunityId: 'opp-1',
        evidenceId: 'ev-entry',
        dimension: 'entryFeasibility',
        weight: 1,
      },
    ]);
    expect(source.getLatestScores).toHaveBeenCalledWith('opp-1');
    expect(source.listEvidence).toHaveBeenCalledWith('opp-1');
  });

  it('reports low_confidence or scored once coverage reaches 0.6', async () => {
    const rows = (confidence: number): OpportunityScoreRecordSource[] =>
      (['demand', 'growth', 'competition'] as const).map((dimension) => ({
        dimension,
        score: 60,
        confidence,
        createdAt: '2026-12-01T00:00:00.000Z',
      }));
    const low = await createOpportunitiesIpcHandlers({
      opportunities: stubSource({ getLatestScores: vi.fn(() => rows(0.3)) }),
    })['opportunities.get']({ id: 'opp-1' });
    expect(low.score?.status).toBe('low_confidence');
    expect(low.score?.coverage).toBe(0.6);

    const ok = await createOpportunitiesIpcHandlers({
      opportunities: stubSource({ getLatestScores: vi.fn(() => rows(0.8)) }),
    })['opportunities.get']({ id: 'opp-1' });
    expect(ok.score?.status).toBe('scored');
  });

  it('includes linked product ids when a link source is provided and defaults to []', async () => {
    const source = stubSource();
    const listProductIdsByOpportunity = vi.fn(() => ['p9']);
    const withLinks = createOpportunitiesIpcHandlers({
      opportunities: source,
      links: { listProductIdsByOpportunity },
    });

    const linked = await withLinks['opportunities.get']({ id: 'opp-1' });
    expect(linked.linkedProductIds).toEqual(['p9']);
    expect(listProductIdsByOpportunity).toHaveBeenCalledWith('opp-1');
    expect(OpportunityDetailSchema.parse(linked)).toEqual(linked);

    const withoutLinks = createOpportunitiesIpcHandlers({ opportunities: stubSource() });
    const unlinked = await withoutLinks['opportunities.get']({ id: 'opp-1' });
    expect(unlinked.linkedProductIds).toEqual([]);
    expect(OpportunityDetailSchema.parse(unlinked)).toEqual(unlinked);
  });

  it('omits the score when no dimension was ever scored', async () => {
    const source = stubSource({
      getLatestScores: vi.fn(() => []),
      listEvidence: vi.fn(() => []),
    });
    const handlers = createOpportunitiesIpcHandlers({ opportunities: source });

    const detail = await handlers['opportunities.get']({ id: 'opp-1' });
    expect(detail).not.toHaveProperty('score');
    expect(OpportunityDetailSchema.parse(detail).evidence).toEqual([]);
  });

  it('fails with INVALID_INPUT when the opportunity does not exist', async () => {
    const source = stubSource({ findById: vi.fn(() => undefined) });
    const handlers = createOpportunitiesIpcHandlers({ opportunities: source });

    await expect(handlers['opportunities.get']({ id: 'missing' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      context: { reason: 'not_found', opportunityId: 'missing' },
    });
  });
});

describe('opportunities.recomputeScore', () => {
  it('calls the scoring service before assembling the latest detail', async () => {
    let latest: OpportunityScoreRecordSource[] = [
      {
        dimension: 'profitability',
        score: 30,
        confidence: 0.5,
        createdAt: '2026-12-15T09:00:00.000Z',
      },
    ];
    const getLatestScores = vi.fn(() => latest);
    const source = stubSource({ getLatestScores });
    const recompute = vi.fn(() => {
      latest = [
        {
          dimension: 'profitability',
          score: 30,
          confidence: 0.7,
          explanation: 'method=net_margin_percent; coverage=0.25; status=insufficient_data',
          createdAt: '2026-12-15T10:00:00.000Z',
        },
        {
          dimension: 'growth',
          score: 60,
          confidence: 0.7,
          createdAt: '2026-12-15T10:00:00.000Z',
        },
      ];
      return { status: 'insufficient_data' };
    });
    const handlers = createOpportunitiesIpcHandlers({
      opportunities: source,
      scoring: { recompute: recompute as never },
    });

    const detail = await handlers['opportunities.recomputeScore']({ id: 'opp-1' });

    expect(recompute).toHaveBeenCalledWith('opp-1');
    expect(recompute.mock.invocationCallOrder[0]).toBeLessThan(
      getLatestScores.mock.invocationCallOrder[0] ?? 0,
    );
    expect(detail.score?.dimensions).toEqual({ growth: 60, profitability: 30 });
    expect(detail.score?.explanations).toEqual({
      profitability: 'method=net_margin_percent; coverage=0.25; status=insufficient_data',
    });
    expect(OpportunityDetailSchema.parse(detail)).toEqual(detail);
  });

  it('returns assessment methods on the detail when the assessment source is wired', async () => {
    const source = stubSource();
    const handlers = createOpportunitiesIpcHandlers({
      opportunities: source,
      scoring: { recompute: vi.fn(() => ({})) as never },
      assessments: {
        list: vi.fn(() => [
          {
            opportunityId: 'opp-1',
            productId: 'p1',
            dimension: 'growth' as const,
            score: 60,
            confidence: 0.7,
            evidenceIds: ['ev-g'],
            method: 'growth_rate_centered_50',
            assessedAt: '2026-12-15T10:00:00.000Z',
            updatedAt: '2026-12-15T10:00:00.000Z',
          },
        ]),
      },
    });

    const detail = await handlers['opportunities.get']({ id: 'opp-1' });
    expect(detail.dimensionAssessments).toEqual([
      expect.objectContaining({ dimension: 'growth', method: 'growth_rate_centered_50' }),
    ]);
    expect(OpportunityDetailSchema.parse(detail)).toEqual(detail);
  });

  it('rejects an unknown opportunity with INVALID_INPUT before scoring', async () => {
    const source = stubSource({ findById: vi.fn(() => undefined) });
    const recompute = vi.fn();
    const handlers = createOpportunitiesIpcHandlers({
      opportunities: source,
      scoring: { recompute: recompute as never },
    });

    await expect(handlers['opportunities.recomputeScore']({ id: 'missing' })).rejects.toMatchObject(
      {
        code: 'INVALID_INPUT',
        context: { reason: 'not_found', opportunityId: 'missing' },
      },
    );
    expect(recompute).not.toHaveBeenCalled();
  });

  it('fails with NOT_IMPLEMENTED when no scoring service is wired', async () => {
    const handlers = createOpportunitiesIpcHandlers({ opportunities: stubSource() });
    await expect(handlers['opportunities.recomputeScore']({ id: 'opp-1' })).rejects.toMatchObject({
      code: 'NOT_IMPLEMENTED',
    });
  });
});
