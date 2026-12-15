import { describe, expect, it } from 'vitest';

import { computeTrendConsensus, resolveCommonTimeWindow } from './trend-consensus.ts';

const signal = (
  sourceId: string,
  direction: 'rising' | 'stable' | 'declining' | 'unknown',
  unit: 'searchVolume' | 'trendIndex' = 'trendIndex',
) => ({
  sourceId,
  sourceType: 'third_party' as const,
  unit,
  direction,
  pointCount: 3,
  latestAt: `2026-01-${direction === 'rising' ? '03' : '02'}T00:00:00.000Z`,
  evidenceIds: [`ev-${sourceId}`],
});

describe('computeTrendConsensus', () => {
  it('returns insufficient_data for zero/one source but keeps signals', () => {
    const result = computeTrendConsensus({
      keywordId: 'k1',
      keyword: 'mug',
      signals: [signal('a', 'rising')],
    });
    expect(result).toMatchObject({
      direction: 'unknown',
      agreement: 'insufficient_data',
      sourceCount: 1,
    });
    expect(result.signals).toHaveLength(1);
  });

  it('votes unanimous/majority/mixed', () => {
    expect(
      computeTrendConsensus({
        keywordId: 'k1',
        keyword: 'mug',
        signals: [signal('a', 'rising'), signal('b', 'rising')],
      }),
    ).toMatchObject({ direction: 'rising', agreement: 'unanimous' });

    expect(
      computeTrendConsensus({
        keywordId: 'k1',
        keyword: 'mug',
        signals: [signal('a', 'rising'), signal('b', 'rising'), signal('c', 'stable')],
      }),
    ).toMatchObject({ direction: 'rising', agreement: 'majority' });

    expect(
      computeTrendConsensus({
        keywordId: 'k1',
        keyword: 'mug',
        signals: [signal('a', 'rising'), signal('b', 'declining')],
      }),
    ).toMatchObject({ direction: 'mixed', agreement: 'mixed' });
  });

  it('does not vote a source whose units disagree', () => {
    const result = computeTrendConsensus({
      keywordId: 'k1',
      keyword: 'mug',
      signals: [
        signal('a', 'rising'),
        signal('a', 'declining', 'searchVolume'),
        signal('b', 'rising'),
      ],
    });
    expect(result.agreement).toBe('insufficient_data');
    expect(result.warnings).toContain('source_direction_conflict:a');
  });

  it('computes common intersection window', () => {
    expect(
      resolveCommonTimeWindow([
        { earliest: '2026-01-01T00:00:00.000Z', latest: '2026-03-01T00:00:00.000Z' },
        { earliest: '2026-02-01T00:00:00.000Z', latest: '2026-04-01T00:00:00.000Z' },
      ]),
    ).toEqual({ from: '2026-02-01T00:00:00.000Z', to: '2026-03-01T00:00:00.000Z' });
  });
});
