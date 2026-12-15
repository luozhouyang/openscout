import type { Opportunity } from '@product-scout/contracts';
import type {
  AddOpportunityEvidenceInput,
  AppendOpportunityScoreInput,
  OpportunityScoreRecord,
  UpsertOpportunityInput,
} from '@product-scout/database';
import { describe, expect, it, vi } from 'vitest';

import {
  createOpportunityWriter,
  type OpportunityWriteRepositoryPort,
} from './opportunity-writer.ts';

function createRepository() {
  const written: UpsertOpportunityInput[] = [];
  const scores: AppendOpportunityScoreInput[] = [];
  const evidenceLinks: AddOpportunityEvidenceInput[] = [];
  const repository: OpportunityWriteRepositoryPort = {
    upsert: (input) => {
      written.push(input);
      return { ...input, createdAt: '2026-12-10T00:00:00.000Z' } as Opportunity;
    },
    saveScore: (input) => {
      scores.push(input);
      return {
        id: input.id,
        opportunityId: input.opportunityId,
        dimension: input.dimension,
        score: input.score,
        evidenceIds: [...(input.evidenceIds ?? [])],
        createdAt: '2026-12-10T00:00:00.000Z',
      } as OpportunityScoreRecord;
    },
    addEvidence: (input) => {
      evidenceLinks.push(input);
    },
  };
  return { repository, written, scores, evidenceLinks };
}

const baseInput = {
  researchId: 'r1',
  markets: ['US'],
  platforms: ['etsy'],
  evidenceIds: ['ev-1', 'ev-2'],
};

describe('createOpportunityWriter', () => {
  it('does not turn a 0–1 niche confidence into a score or demand dimension', () => {
    const { repository, written, scores } = createRepository();
    createOpportunityWriter(repository).persistOpportunities({
      ...baseInput,
      opportunities: [
        {
          id: 'op-1',
          name: 'Botanical wall art',
          confidence: 0.72,
        },
      ],
    });

    expect(written[0] !== undefined && 'score' in written[0]).toBe(false);
    expect(written[0]?.confidence).toBe(0.72);
    expect(scores).toHaveLength(0);
  });

  it('writes only explicit evidence links and never falls back to run evidence ids', () => {
    const { repository, evidenceLinks } = createRepository();
    createOpportunityWriter(repository).persistOpportunities({
      ...baseInput,
      opportunities: [
        { id: 'op-1', name: 'A', confidence: 0.5 },
        {
          id: 'op-2',
          name: 'B',
          evidence: [{ evidenceId: 'ev-1', dimension: 'competition' }],
        },
      ],
    });

    expect(evidenceLinks).toEqual([
      { opportunityId: 'op-2', evidenceId: 'ev-1', dimension: 'competition' },
    ]);
  });

  it('keeps explicit 0–100 scores and clamps out-of-range values', () => {
    const { repository, written, scores } = createRepository();
    createOpportunityWriter(repository).persistOpportunities({
      ...baseInput,
      opportunities: [
        {
          id: 'op-1',
          name: 'Botanical wall art',
          score: 140,
          scores: [{ dimension: 'demand', score: -5, confidence: 0.5 }],
        },
      ],
    });

    expect(written[0]?.score).toBe(100);
    expect(scores[0]?.score).toBe(0);
  });

  it('persists niche keywords per market and listing membership', () => {
    const { repository } = createRepository();
    const niches = {
      upsert: vi.fn(),
      replaceKeywords: vi.fn(),
      replaceListings: vi.fn(),
    };
    const keywords = {
      ensureKeyword: vi.fn((term: string, marketId?: string) => ({
        id: `kw-${marketId ?? 'global'}-${term}`,
        term,
        normalizedTerm: term.toLowerCase(),
        ...(marketId === undefined ? {} : { marketId }),
      })),
    };
    const writer = createOpportunityWriter(repository, { niches, keywords });

    writer.persistOpportunities({
      researchId: 'r1',
      markets: ['US'],
      platforms: ['etsy'],
      evidenceIds: ['ev1'],
      opportunities: [{ id: 'op1', nicheId: 'n1', name: 'Botanical wall art', confidence: 0.7 }],
      niches: [
        {
          id: 'n1',
          name: 'Botanical wall art',
          marketIds: ['US'],
          keywords: ['botanical wall art', 'wall decor'],
          listingIds: ['l1', 'l2'],
        },
      ],
    });

    expect(niches.upsert).toHaveBeenCalledWith(expect.objectContaining({ id: 'n1' }));
    expect(niches.replaceKeywords).toHaveBeenCalledWith('n1', [
      'kw-US-botanical wall art',
      'kw-US-wall decor',
    ]);
    expect(niches.replaceListings).toHaveBeenCalledWith('n1', ['l1', 'l2']);
  });

  it('stores keywords globally and skips niche writes without niche repositories', () => {
    const { repository } = createRepository();
    const niches = {
      upsert: vi.fn(),
      replaceKeywords: vi.fn(),
      replaceListings: vi.fn(),
    };
    const keywords = {
      ensureKeyword: vi.fn((term: string, marketId?: string) => ({
        id: `kw-${marketId ?? 'global'}-${term}`,
        term,
        normalizedTerm: term.toLowerCase(),
        ...(marketId === undefined ? {} : { marketId }),
      })),
    };
    const writer = createOpportunityWriter(repository, { niches, keywords });

    writer.persistOpportunities({
      ...baseInput,
      opportunities: [],
      niches: [
        {
          id: 'n2',
          name: 'Global niche',
          marketIds: [],
          keywords: ['wall decor'],
          listingIds: [],
        },
      ],
    });

    expect(keywords.ensureKeyword).toHaveBeenCalledWith('wall decor', undefined);
    expect(niches.replaceKeywords).toHaveBeenCalledWith('n2', ['kw-global-wall decor']);
    expect(niches.upsert).toHaveBeenCalledWith(expect.not.objectContaining({ marketId: 'US' }));

    // No niche repositories: opportunity-only persistence stays a no-op sink.
    createOpportunityWriter(repository).persistOpportunities({
      ...baseInput,
      opportunities: [],
      niches: [
        {
          id: 'n3',
          name: 'Skipped niche',
          marketIds: [],
          keywords: ['wall decor'],
          listingIds: [],
        },
      ],
    });
    expect(niches.upsert).toHaveBeenCalledTimes(1);
  });

  it('omits the score for product-gap drafts that carry no confidence', () => {
    const { repository, written, scores } = createRepository();
    createOpportunityWriter(repository).persistOpportunities({
      ...baseInput,
      opportunities: [
        {
          id: 'op-gap',
          name: 'No framed prints under $20',
          description: 'Product gap for "wall art"',
        },
      ],
    });

    expect(written).toHaveLength(1);
    expect(written[0] !== undefined && 'score' in written[0]).toBe(false);
    expect(scores).toHaveLength(0);
  });
});
