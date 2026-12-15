import { describe, expect, it } from 'vitest';

import type { ResearchArtifact, ResearchCoverage } from '@product-scout/contracts';

import { buildPublishFindings, checkPublishable, reviewRun } from './research-run-review.ts';

const coverage: ResearchCoverage = {
  listings: 30,
  priced: 1,
  sellers: 8,
  observationPoints: 2,
  reviews: 10,
};
const artifact = (over: Partial<ResearchArtifact> = {}): ResearchArtifact => ({
  id: 'a1',
  researchId: 'r1',
  kind: 'competition',
  scope: { query: 'wall art' },
  output: { ok: true },
  evidenceIds: ['ev-1'],
  unknowns: [],
  inputHash: 'h1',
  status: 'fresh',
  computedAt: '2026-12-10T00:00:00.000Z',
  ...over,
});

const base = {
  coverage,
  artifacts: [artifact()],
  notes: [],
  objective: 'wall art',
  budget: { toolCalls: 3, collections: 1, elapsedMs: 1000 },
};

describe('research review', () => {
  it('flags stale and unsupported artifacts', () => {
    const report = reviewRun({
      ...base,
      artifacts: [artifact({ status: 'stale' }), artifact({ id: 'a2', evidenceIds: [] })],
    });
    expect(
      report.findings.filter((f) => f.code !== 'missing_question_artifact').map((f) => f.code),
    ).toEqual(['stale_artifact', 'unsupported_claim']);
  });

  it('flags a contradiction between a note and the data', () => {
    const report = reviewRun({
      ...base,
      coverage: { ...coverage, observationPoints: 1 },
      notes: [
        {
          id: 'n1',
          researchId: 'r1',
          kind: 'finding',
          content: '需求在增长',
          evidenceIds: [],
          createdAt: '2026-12-10T00:00:00.000Z',
        },
      ],
    });
    expect(report.findings.some((f) => f.code === 'contradiction')).toBe(true);
  });

  it('refuses to publish stale artifacts unless inconclusive', () => {
    const refused = checkPublishable({
      ...base,
      artifacts: [artifact({ status: 'stale' })],
      allowInconclusive: false,
    });
    expect(refused.ok).toBe(false);
    const allowed = checkPublishable({
      ...base,
      artifacts: [artifact({ status: 'stale' })],
      allowInconclusive: true,
    });
    expect(allowed.ok).toBe(true);
    if (allowed.ok) expect(allowed.unknowns).toContain('stale_artifacts');
  });

  it('publishes when every used artifact has evidence', () => {
    const check = checkPublishable({ ...base, allowInconclusive: false });
    expect(check.ok).toBe(true);
    if (check.ok) expect(check.confidence).toBeGreaterThan(0);
  });

  it('refuses to publish when no listings were collected', () => {
    const check = checkPublishable({
      ...base,
      coverage: { ...coverage, listings: 0 },
      allowInconclusive: false,
    });
    expect(check.ok).toBe(false);
    if (!check.ok) {
      expect(check.findings.map((f) => f.code)).toEqual(['no_coverage']);
      expect(check.findings[0]?.severity).toBe('error');
      expect(check.findings[0]?.message).toBe(
        'No listings were collected, so no conclusion can be published.',
      );
    }
  });

  it('allows an inconclusive publish with no listings and keeps the finding', () => {
    const check = checkPublishable({
      ...base,
      coverage: { ...coverage, listings: 0 },
      allowInconclusive: true,
    });
    expect(check.ok).toBe(true);
    if (check.ok) {
      expect(check.findings.map((f) => f.code)).toEqual(['no_coverage']);
      expect(check.findings[0]?.severity).toBe('warning');
      expect(check.unknowns).toContain('listings');
      expect(check.confidence).toBe(0.3);
    }
  });

  it('reports no_coverage from the critic itself, not only the gate', () => {
    const report = reviewRun({ ...base, coverage: { ...coverage, listings: 0 } });
    const finding = report.findings.find((entry) => entry.code === 'no_coverage');
    expect(finding?.severity).toBe('error');
    expect(
      buildPublishFindings({ ...base, coverage: { ...coverage, listings: 0 } }),
    ).toContainEqual(finding);
  });

  it('does not treat hypotheses or objective notes as contradictory conclusions', () => {
    const report = reviewRun({
      ...base,
      coverage: { ...coverage, observationPoints: 1 },
      notes: [
        {
          id: 'n1',
          researchId: 'r1',
          kind: 'hypothesis',
          content: '销量在增长',
          evidenceIds: [],
          createdAt: '2026-12-10T00:00:00.000Z',
        },
        {
          id: 'n2',
          researchId: 'r1',
          kind: 'objective',
          content: '看看市场是否增长',
          evidenceIds: [],
          createdAt: '2026-12-10T00:00:00.000Z',
        },
      ],
    });
    expect(report.findings.some((f) => f.code === 'contradiction')).toBe(false);
  });

  it('carries blocking findings on an inconclusive publish', () => {
    const check = checkPublishable({
      ...base,
      artifacts: [artifact({ status: 'stale' }), artifact({ id: 'a2', evidenceIds: [] })],
      allowInconclusive: true,
    });
    expect(check.ok).toBe(true);
    if (check.ok) {
      expect(check.findings.map((f) => f.code)).toEqual(['stale_artifact', 'unsupported_claim']);
      expect(check.unknowns).toContain('stale_artifacts');
    }
  });

  it('builds publish findings from only the blocking codes', () => {
    const findings = buildPublishFindings({
      ...base,
      coverage: { ...coverage, listings: 5, observationPoints: 1 },
      artifacts: [artifact({ status: 'stale' })],
      notes: [
        {
          id: 'n1',
          researchId: 'r1',
          kind: 'finding',
          content: '需求在增长',
          evidenceIds: [],
          createdAt: '2026-12-10T00:00:00.000Z',
        },
      ],
      objective: 'wall art profit',
    });
    expect(findings.map((f) => f.code)).toEqual(['stale_artifact', 'contradiction']);
  });

  it('blocks conclusive publish when a six-question artifact has empty output', () => {
    const artifacts = [artifact(), artifact({ id: 'a2', kind: 'profit', output: undefined })];
    const refused = checkPublishable({ ...base, artifacts, allowInconclusive: false });
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.findings).toContainEqual(
        expect.objectContaining({ code: 'empty_artifact', severity: 'error', artifactId: 'a2' }),
      );
    }
    const allowed = checkPublishable({ ...base, artifacts, allowInconclusive: true });
    expect(allowed.ok).toBe(true);
    if (allowed.ok) {
      expect(allowed.findings).toContainEqual(expect.objectContaining({ code: 'empty_artifact' }));
    }
  });

  it('warns about missing six-question artifacts without blocking conclusive publish', () => {
    const report = reviewRun(base);
    const missing = report.findings.filter((f) => f.code === 'missing_question_artifact');
    expect(missing.map((f) => f.message).join(' ')).toContain('customer');
    expect(missing.every((f) => f.severity === 'warning')).toBe(true);
    const check = checkPublishable({ ...base, allowInconclusive: false });
    expect(check.ok).toBe(true);
    if (check.ok) {
      expect(check.findings.some((f) => f.code === 'missing_question_artifact')).toBe(false);
    }
  });

  it('uses the injected clock for checkedAt', () => {
    const report = reviewRun({ ...base, now: () => '2026-01-02T03:04:05.000Z' });
    expect(report.checkedAt).toBe('2026-01-02T03:04:05.000Z');
  });
});
