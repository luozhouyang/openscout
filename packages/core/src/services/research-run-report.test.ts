import type { ResearchArtifact, ResearchContext } from '@product-scout/contracts';
import { describe, expect, it } from 'vitest';

import { buildReportDocument } from './research-run-service.ts';

function artifact(kind: ResearchArtifact['kind'], output: unknown): ResearchArtifact {
  return {
    id: `art-${kind}`,
    researchId: 'run-1',
    kind,
    scope: { tool: `tool-${kind}` },
    output,
    evidenceIds: [`ev-${kind}`],
    unknowns: [],
    inputHash: `hash-${kind}`,
    status: 'fresh',
    computedAt: '2026-12-15T00:00:00.000Z',
  };
}

const context = {
  research: {
    id: 'run-1',
    objective: 'mug opportunity',
    markets: ['US'],
    platforms: ['etsy'],
    constraints: {},
    status: 'open',
    createdAt: '2026-12-15T00:00:00.000Z',
  },
  coverage: { listings: 10, priced: 0.8, sellers: 4, observationPoints: 2, reviews: 12 },
  unknowns: ['sales volume unknown'],
  gaps: [],
  artifacts: [
    artifact('discovery', { nicheName: 'ceramic mug', trendDirection: 'unknown' }),
    artifact('customer', { painPoints: ['handle gets hot'], motivations: ['dishwasher safe'] }),
    artifact('market', { priceDistribution: { median: 22 } }),
    artifact('competition', { topSellers: ['Seller A'], concentrationHhi: 0.2 }),
    artifact('profit', { netProfit: 5.5, netMargin: 0.25 }),
    artifact('entry', {
      sourcingRecommendations: [{ supplierId: 'supplier-1', rationale: 'quote-evidence-backed' }],
      pricingStrategy: { currency: 'USD', targetPrice: 22 },
    }),
  ],
  notes: [
    {
      id: 'n1',
      researchId: 'run-1',
      kind: 'finding',
      content: 'note-finding',
      evidenceIds: ['ev-note'],
      createdAt: '2026-12-15T00:00:00.000Z',
    },
  ],
  budget: { toolCalls: 3, collections: 1, elapsedMs: 100 },
} as unknown as ResearchContext;

const outcome = {
  status: 'published' as const,
  confidence: 0.78,
  findings: [],
  unknowns: ['sales volume unknown'],
  nextDataToCollect: ['collect supplier quotes'],
};

describe('buildReportDocument', () => {
  it('maps each artifact kind to its own section and never mixes profit into competition', () => {
    const document = buildReportDocument(
      context,
      outcome,
      ['ev-market', 'ev-entry'],
      '2026-12-15T01:00:00.000Z',
    );

    expect(document.opportunity).toContain('ceramic mug');
    expect(document.customers).toContain('handle gets hot');
    expect(document.market).toContain('median');
    expect(document.competition).toContain('Seller A');
    expect(document.competition).not.toContain('netProfit');
    expect(document.profit).toContain('5.5');
    expect(document.sourcing).toContain('supplier-1');
    expect(document.entryPlan).toContain('targetPrice');
    expect(document.entryPlan).not.toContain('collect supplier quotes');
    expect(document.risks?.join(' ')).toContain('待补数据：collect supplier quotes');
  });

  it('leaves sections undefined instead of inventing content when artifacts are absent', () => {
    const document = buildReportDocument(
      { ...context, artifacts: [] },
      outcome,
      [],
      '2026-12-15T01:00:00.000Z',
    );
    expect(document.customers).toBeUndefined();
    expect(document.profit).toBeUndefined();
    expect(document.sourcing).toBeUndefined();
    expect(document.entryPlan).toBeUndefined();
    expect(document.market).toContain('Listings：10');
  });
});
