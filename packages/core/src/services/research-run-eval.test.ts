import type {
  ResearchArtifact,
  ResearchBudget,
  ResearchCoverage,
  ResearchRunNote,
} from '@openscout/contracts';
import { describe, expect, it } from 'vitest';

import { computeCoverage, deriveGaps } from './research-run-coverage.ts';
import { checkPublishable } from './research-run-review.ts';

const NOW = () => '2026-12-10T00:00:00.000Z';

const objective = 'wall art on etsy';
const budget: ResearchBudget = { toolCalls: 3, collections: 1, elapsedMs: 1000 };

const healthy: ResearchCoverage = {
  listings: 30,
  priced: 1,
  sellers: 8,
  observationPoints: 2,
  reviews: 10,
};

function artifact(overrides: Partial<ResearchArtifact> = {}): ResearchArtifact {
  return {
    id: 'a1',
    researchId: 'r1',
    kind: 'market',
    scope: { query: objective },
    output: { ok: true },
    evidenceIds: ['ev-1'],
    unknowns: [],
    inputHash: 'h1',
    status: 'fresh',
    computedAt: NOW(),
    ...overrides,
  };
}

function finding(content: string): ResearchRunNote {
  return {
    id: 'n1',
    researchId: 'r1',
    kind: 'finding',
    content,
    evidenceIds: [],
    createdAt: NOW(),
  };
}

function check(
  overrides: {
    coverage?: ResearchCoverage;
    artifacts?: readonly ResearchArtifact[];
    notes?: readonly ResearchRunNote[];
    allowInconclusive?: boolean;
  } = {},
) {
  return checkPublishable({
    coverage: overrides.coverage ?? healthy,
    artifacts: overrides.artifacts ?? [artifact()],
    notes: overrides.notes ?? [],
    budget,
    objective,
    allowInconclusive: overrides.allowInconclusive ?? false,
    now: NOW,
  });
}

describe('research eval: same objective, different data', () => {
  it('produces different gap sets for the same objective', () => {
    const rich = computeCoverage({
      platforms: ['etsy'],
      listings: Array.from({ length: 30 }, (_, index) => ({
        id: `l${index}`,
        platformId: 'etsy',
        price: 20,
        sellerId: 's1',
      })),
      observationsFor: () => [{ observedAt: '2026-12-01' }, { observedAt: '2026-12-08' }],
      reviewsFor: () => [{}],
    });
    const thin = computeCoverage({
      platforms: ['etsy'],
      listings: [{ id: 'l1', platformId: 'etsy' }],
      observationsFor: () => [],
      reviewsFor: () => [],
    });

    expect(deriveGaps(rich, [])).toEqual([]);
    expect(deriveGaps(thin, []).map((gap) => gap.code)).toEqual([
      'low_price_coverage',
      'no_trend_points',
      'no_reviews',
    ]);
    expect(deriveGaps(rich, []).map((gap) => gap.code)).not.toEqual(
      deriveGaps(thin, []).map((gap) => gap.code),
    );
  });
});

describe('research eval: publish contract', () => {
  it('refuses a stale artifact', () => {
    const result = check({ artifacts: [artifact({ status: 'stale' })] });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.findings.map((entry) => entry.code)).toEqual(['stale_artifact']);
  });

  it('refuses an unsupported claim without evidence ids', () => {
    const result = check({ artifacts: [artifact({ evidenceIds: [] })] });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.findings.map((entry) => entry.code)).toEqual(['unsupported_claim']);
    }
  });

  it('refuses a finding that contradicts the data', () => {
    const result = check({
      coverage: { ...healthy, observationPoints: 1 },
      notes: [finding('需求在增长')],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.findings.map((entry) => entry.code)).toEqual(['contradiction']);
    }
  });

  it('refuses an empty coverage publish', () => {
    const result = check({ coverage: { ...healthy, listings: 0 } });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.findings.map((entry) => entry.code)).toEqual(['no_coverage']);
      expect(result.findings[0]?.severity).toBe('error');
    }
  });

  it('publishes an inconclusive report with nextDataToCollect', () => {
    const result = check({
      coverage: { listings: 0, priced: 0, sellers: 0, observationPoints: 0, reviews: 0 },
      allowInconclusive: true,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.findings.map((entry) => entry.code)).toEqual(['no_coverage']);
      expect(result.findings[0]?.severity).toBe('warning');
      expect(result.unknowns).toContain('listings');
      expect(result.nextDataToCollect).toContain('second observation after 14 days');
      expect(result.confidence).toBe(0.3);
    }
  });
});
