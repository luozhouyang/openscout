import { describe, expect, it } from 'vitest';

import { computeObservationTrend } from './observation-trend.ts';

const period = { start: '2026-01-01T00:00:00.000Z', end: '2026-12-31T23:59:59.999Z' };

describe('computeObservationTrend', () => {
  it('computes review velocity and growth from two evidence-backed snapshots', () => {
    const result = computeObservationTrend({
      period,
      observations: [
        {
          listingId: 'l1',
          observedAt: '2026-01-01T00:00:00.000Z',
          reviewCount: 100,
          evidenceId: 'ev-1',
        },
        {
          listingId: 'l1',
          observedAt: '2026-01-11T00:00:00.000Z',
          reviewCount: 150,
          evidenceId: 'ev-2',
        },
        {
          listingId: 'l2',
          observedAt: '2026-01-01T00:00:00.000Z',
          reviewCount: 40,
          evidenceId: 'ev-3',
        },
        {
          listingId: 'l2',
          observedAt: '2026-01-11T00:00:00.000Z',
          reviewCount: 70,
          evidenceId: 'ev-4',
        },
      ],
    });
    expect(result.status).toBe('ok');
    expect(result.observationPoints).toBe(2);
    expect(result.reviewVelocity?.value).toBeCloseTo(8); // (50 + 30) / 10 days
    expect(result.reviewGrowthRate?.value).toBeCloseTo((220 - 140) / 140); // (220 - 140) / 140
    expect(result.reviewVelocity?.method).toBe('listing_observation_proxy');
    expect(result.reviewVelocity?.evidenceIds).toEqual(
      expect.arrayContaining(['ev-1', 'ev-2', 'ev-3', 'ev-4']),
    );
  });

  it('returns insufficient_data with warnings when only one timestamp or no evidence exists', () => {
    const onePoint = computeObservationTrend({
      period,
      observations: [
        {
          listingId: 'l1',
          observedAt: '2026-01-01T00:00:00.000Z',
          reviewCount: 100,
          evidenceId: 'ev-1',
        },
      ],
    });
    expect(onePoint.status).toBe('insufficient_data');
    expect(onePoint.reviewVelocity).toBeUndefined();
    expect(onePoint.warnings.join(' ')).toContain('two distinct observation timestamps');

    const noEvidence = computeObservationTrend({
      period,
      observations: [
        { listingId: 'l1', observedAt: '2026-01-01T00:00:00.000Z', reviewCount: 100 },
        { listingId: 'l1', observedAt: '2026-01-11T00:00:00.000Z', reviewCount: 150 },
      ],
    });
    expect(noEvidence.status).toBe('insufficient_data');
    expect(noEvidence.warnings.join(' ')).toContain('evidence');
  });

  it('ignores observations outside the requested period', () => {
    const result = computeObservationTrend({
      period,
      observations: [
        {
          listingId: 'l1',
          observedAt: '2025-12-01T00:00:00.000Z',
          reviewCount: 10,
          evidenceId: 'ev-old',
        },
        {
          listingId: 'l1',
          observedAt: '2026-01-01T00:00:00.000Z',
          reviewCount: 100,
          evidenceId: 'ev-1',
        },
      ],
    });
    expect(result.status).toBe('insufficient_data');
  });
});
