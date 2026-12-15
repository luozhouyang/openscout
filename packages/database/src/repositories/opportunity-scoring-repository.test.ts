import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDatabase } from '../client.ts';
import { OpportunityRepository } from './opportunity-repository.ts';
import { OpportunityScoringRepository } from './opportunity-scoring-repository.ts';

const NOW = '2026-12-15T10:00:00.000Z';

let handle: ReturnType<typeof createDatabase>;
let scoring: OpportunityScoringRepository;
let opportunities: OpportunityRepository;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  scoring = new OpportunityScoringRepository(handle.db);
  let sequence = 0;
  opportunities = new OpportunityRepository(handle.db, () => `score-${++sequence}`);
});

afterEach(() => handle.close());

describe('OpportunityScoringRepository', () => {
  it('upserts and lists assessments by opportunity and by product', () => {
    scoring.upsert({
      opportunityId: 'opp-1',
      productId: 'p1',
      dimension: 'growth',
      score: 60,
      confidence: 0.8,
      evidenceIds: ['ev-g'],
      method: 'growth_rate_centered_50',
      assessedAt: NOW,
      updatedAt: NOW,
    });
    scoring.upsert({
      opportunityId: 'opp-1',
      productId: 'p1',
      dimension: 'growth',
      score: 65,
      confidence: 0.7,
      evidenceIds: ['ev-g', 'ev-g2'],
      method: 'growth_rate_centered_50',
      assessedAt: NOW,
      updatedAt: '2026-12-15T11:00:00.000Z',
    });
    scoring.upsert({
      opportunityId: 'opp-2',
      productId: 'p1',
      dimension: 'profitability',
      score: 30,
      evidenceIds: ['ev-q'],
      method: 'net_margin_percent',
      assessedAt: NOW,
    });

    expect(scoring.list('opp-1')).toEqual([
      {
        opportunityId: 'opp-1',
        productId: 'p1',
        dimension: 'growth',
        score: 65,
        confidence: 0.7,
        evidenceIds: ['ev-g', 'ev-g2'],
        method: 'growth_rate_centered_50',
        assessedAt: NOW,
        updatedAt: '2026-12-15T11:00:00.000Z',
      },
    ]);
    const byProduct = scoring.listByProduct('p1');
    expect(byProduct).toHaveLength(2);
    expect(byProduct.map((entry) => `${entry.opportunityId}:${entry.dimension}`)).toEqual([
      'opp-1:growth',
      'opp-2:profitability',
    ]);
    expect(byProduct[1]?.confidence).toBeUndefined();
  });

  it('deletes one assessment and reports whether a row existed', () => {
    scoring.upsert({
      opportunityId: 'opp-1',
      productId: 'p1',
      dimension: 'growth',
      score: 60,
      evidenceIds: ['ev-g'],
      method: 'growth_rate_centered_50',
      assessedAt: NOW,
    });
    expect(scoring.delete('opp-1', 'p1', 'growth')).toBe(true);
    expect(scoring.delete('opp-1', 'p1', 'growth')).toBe(false);
    expect(scoring.list('opp-1')).toEqual([]);
  });
});

describe('OpportunityRepository.replaceScoreSnapshot', () => {
  function seed(score?: number): void {
    opportunities.upsert({
      id: 'opp-1',
      name: 'Opportunity 1',
      targetMarkets: ['US'],
      platforms: ['etsy'],
      status: 'candidate',
      ...(score === undefined ? {} : { score }),
      createdAt: NOW,
    });
  }

  const drafts = [
    {
      dimension: 'growth' as const,
      score: 60,
      weight: 0.15,
      confidence: 0.7,
      explanation: 'method=growth_rate_centered_50; coverage=0.6; status=scored',
      evidenceIds: ['ev-g'],
    },
    {
      dimension: 'competition' as const,
      score: 80,
      weight: 0.2,
      confidence: 0.7,
      explanation: 'method=competition_hhi_inverse; coverage=0.6; status=scored',
      evidenceIds: ['ev-c'],
    },
  ];

  it('replaces score rows and syncs the denormalized total score in one transaction', () => {
    seed(10);
    opportunities.saveScore({
      id: 'old-score',
      opportunityId: 'opp-1',
      dimension: 'demand',
      score: 50,
      createdAt: '2026-12-01T00:00:00.000Z',
    });

    const result = opportunities.replaceScoreSnapshot(
      'opp-1',
      { score: 54.1666666667, drafts },
      NOW,
    );
    expect(result).toEqual({ changed: true });
    const rows = opportunities.listScores('opp-1');
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.dimension)).toEqual(['growth', 'competition']);
    expect(rows.map((row) => row.score)).toEqual([60, 80]);
    expect(rows.find((row) => row.dimension === 'competition')?.evidenceIds).toEqual(['ev-c']);
    expect(rows.find((row) => row.dimension === 'competition')?.explanation).toContain(
      'competition_hhi_inverse',
    );
    expect(opportunities.findById('opp-1')?.score).toBe(54.1666666667);
  });

  it('is a no-op when score and evidence sets match the existing snapshot', () => {
    seed(54.1666666667);
    expect(
      opportunities.replaceScoreSnapshot('opp-1', { score: 54.1666666667, drafts }, NOW),
    ).toEqual({ changed: true });
    const firstIds = opportunities.listScores('opp-1').map((row) => row.id);

    const sameReordered = drafts.map((draft) => ({
      ...draft,
      evidenceIds: [...draft.evidenceIds].reverse(),
    }));
    expect(
      opportunities.replaceScoreSnapshot(
        'opp-1',
        { score: 54.1666666667, drafts: sameReordered },
        '2026-12-15T11:00:00.000Z',
      ),
    ).toEqual({ changed: false });
    expect(opportunities.listScores('opp-1').map((row) => row.id)).toEqual(firstIds);
  });

  it('replaces the snapshot when evidence changes', () => {
    seed(54.1666666667);
    opportunities.replaceScoreSnapshot('opp-1', { score: 54.1666666667, drafts }, NOW);
    const firstIds = opportunities.listScores('opp-1').map((row) => row.id);
    const changedDrafts = drafts.map((draft, index) =>
      index === 0 ? { ...draft, evidenceIds: ['ev-g2'] } : draft,
    );

    expect(
      opportunities.replaceScoreSnapshot(
        'opp-1',
        { score: 54.1666666667, drafts: changedDrafts },
        '2026-12-15T11:00:00.000Z',
      ),
    ).toEqual({ changed: true });
    const rows = opportunities.listScores('opp-1');
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.id)).not.toEqual(firstIds);
    expect(rows.find((row) => row.dimension === 'growth')?.evidenceIds).toEqual(['ev-g2']);
  });

  it('clears all scores and writes NULL to the opportunity score when drafts are empty', () => {
    seed(80);
    opportunities.replaceScoreSnapshot('opp-1', { score: 80, drafts }, NOW);

    expect(opportunities.replaceScoreSnapshot('opp-1', { drafts: [] }, NOW)).toEqual({
      changed: true,
    });
    expect(opportunities.listScores('opp-1')).toEqual([]);
    expect(opportunities.findById('opp-1')?.score).toBeUndefined();
    const row = handle.sqlite
      .prepare('SELECT score FROM opportunities WHERE id = ?')
      .get('opp-1') as { score: number | null };
    expect(row.score).toBeNull();
  });
});
