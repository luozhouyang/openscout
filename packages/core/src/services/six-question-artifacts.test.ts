import type { ResearchArtifact, ResearchCoverage } from '@product-scout/contracts';
import { describe, expect, it } from 'vitest';

import { validateSixQuestionArtifacts } from './six-question-artifacts.ts';

const coverage: ResearchCoverage = {
  listings: 12,
  priced: 0.8,
  sellers: 3,
  observationPoints: 2,
  reviews: 5,
};

function artifact(
  kind: ResearchArtifact['kind'],
  output: unknown,
  evidenceIds = ['ev-1'],
): ResearchArtifact {
  return {
    id: `art-${kind}`,
    researchId: 'run-1',
    kind,
    scope: {},
    output,
    evidenceIds,
    unknowns: [],
    inputHash: `hash-${kind}`,
    status: 'fresh',
    computedAt: '2026-12-15T00:00:00.000Z',
  };
}

describe('validateSixQuestionArtifacts', () => {
  it('warns about missing six-question artifact kinds', () => {
    const findings = validateSixQuestionArtifacts(
      [artifact('discovery', { niches: [] })],
      coverage,
    );
    expect(
      findings
        .filter((f) => f.code === 'missing_question_artifact')
        .map((f) => f.message)
        .join(' '),
    ).toContain('customer');
    expect(findings.find((f) => f.code === 'missing_question_artifact')?.severity).toBe('warning');
  });

  it('flags empty artifact output as an error', () => {
    const findings = validateSixQuestionArtifacts([artifact('profit', undefined)], coverage);
    expect(findings).toContainEqual(
      expect.objectContaining({
        code: 'empty_artifact',
        severity: 'error',
        artifactId: 'art-profit',
      }),
    );
  });

  it('blocks a discovery artifact claiming a known trend with fewer than two observation points', () => {
    const findings = validateSixQuestionArtifacts(
      [artifact('discovery', { trendDirection: 'rising' })],
      { ...coverage, observationPoints: 1 },
    );
    expect(findings).toContainEqual(
      expect.objectContaining({
        code: 'contradiction',
        severity: 'error',
        artifactId: 'art-discovery',
      }),
    );
  });

  it('emits no findings for a complete, evidenced set', () => {
    const findings = validateSixQuestionArtifacts(
      [
        artifact('discovery', { niches: ['mug'] }),
        artifact('customer', { painPoints: ['hot handle'] }),
        artifact('market', { listingCount: 12 }),
        artifact('competition', { topSellers: ['A'] }),
        artifact('profit', { result: { netProfit: 5 } }),
        artifact('entry', { pricingStrategy: { targetPrice: 20 } }),
      ],
      coverage,
    );
    expect(findings).toEqual([]);
  });
});
