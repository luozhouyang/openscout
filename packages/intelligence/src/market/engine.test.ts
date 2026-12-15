import { describe, expect, it } from 'vitest';

import { validateMarket } from './engine.ts';
import { computeSeasonality } from './seasonality.ts';

const PERIOD = {
  start: '2026-01-01T00:00:00.000Z',
  end: '2027-01-01T00:00:00.000Z',
};

function monthlyObservations(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    keywordId: 'k1',
    observedAt: new Date(Date.UTC(2026, index, 1)).toISOString(),
    searchVolume: 100 + index * 10,
    sourceType: 'third_party',
    evidenceIds: [`e${index + 1}`],
  }));
}

function observation(overrides: {
  keywordId?: string;
  observedAt: string;
  searchVolume?: number;
  trendIndex?: number;
  sourceType?: string;
  evidenceIds?: string[];
}) {
  return { sourceType: 'third_party', ...overrides };
}

describe('validateMarket search demand', () => {
  it('sums the latest search volume per keyword and reports sample size', () => {
    const metrics = validateMarket({
      nicheId: 'niche-1',
      market: 'US',
      period: PERIOD,
      listings: [],
      keywordObservations: [
        {
          keywordId: 'k1',
          observedAt: '2026-01-01T00:00:00.000Z',
          searchVolume: 100,
          sourceType: 'third_party',
          evidenceIds: ['e1'],
        },
        {
          keywordId: 'k1',
          observedAt: '2026-02-01T00:00:00.000Z',
          searchVolume: 120,
          sourceType: 'third_party',
          evidenceIds: ['e2'],
        },
        {
          keywordId: 'k2',
          observedAt: '2026-02-01T00:00:00.000Z',
          searchVolume: 30,
          sourceType: 'third_party',
          evidenceIds: ['e3'],
        },
      ],
      salesEstimates: [],
      evidenceIds: [],
    });

    expect(metrics.searchDemand?.value).toBe(150);
    expect(metrics.searchDemand?.unit).toBe('searches');
    expect(metrics.searchDemand?.methodology).toContain('2 keywords');
    expect(metrics.searchDemand?.evidenceIds).toEqual(['e1', 'e2', 'e3']);
    expect(metrics.searchDemand?.confidence).toBeLessThan(1);
  });

  it('does not fabricate demand from snapshots without a keywordId', () => {
    const metrics = validateMarket({
      nicheId: 'niche-1',
      market: 'US',
      period: PERIOD,
      listings: [],
      keywordObservations: [
        observation({
          observedAt: '2026-01-01T00:00:00.000Z',
          searchVolume: 100,
        }),
        observation({
          observedAt: '2026-02-01T00:00:00.000Z',
          searchVolume: 120,
        }),
      ],
      salesEstimates: [],
      evidenceIds: [],
    });

    // Two snapshots of the same unknown keyword must not be summed as 220.
    expect(metrics.searchDemand).toBeUndefined();
    expect(metrics.warnings).toContain('search demand ignored 2 observations without keywordId');
    expect(metrics.warnings).toContain(
      'search demand unavailable: no keyword search volume observations',
    );
  });

  it('uses identified keywords only and reports how many were ignored', () => {
    const metrics = validateMarket({
      nicheId: 'niche-1',
      market: 'US',
      period: PERIOD,
      listings: [],
      keywordObservations: [
        observation({
          keywordId: 'k1',
          observedAt: '2026-01-01T00:00:00.000Z',
          searchVolume: 100,
        }),
        observation({
          observedAt: '2026-02-01T00:00:00.000Z',
          searchVolume: 900,
        }),
      ],
      salesEstimates: [],
      evidenceIds: [],
    });

    expect(metrics.searchDemand?.value).toBe(100);
    expect(metrics.searchDemand?.methodology).toContain('1 keyword');
    expect(metrics.warnings).toContain('search demand ignored 1 observation without keywordId');
  });
});

describe('validateMarket growth', () => {
  it('computes growth from a stable panel and reports coverage', () => {
    const metrics = validateMarket({
      nicheId: 'niche-1',
      market: 'US',
      period: PERIOD,
      listings: [],
      keywordObservations: [
        observation({
          keywordId: 'k1',
          observedAt: '2026-02-01T00:00:00.000Z',
          searchVolume: 150,
        }),
        observation({
          keywordId: 'k1',
          observedAt: '2026-01-01T00:00:00.000Z',
          searchVolume: 100,
        }),
      ],
      salesEstimates: [],
      evidenceIds: [],
    });

    expect(metrics.growthRate?.value).toBeCloseTo(0.5);
    expect(metrics.growthRate?.unit).toBe('ratio');
    expect(metrics.growthRate?.methodology).toContain('1 keyword');
    expect(metrics.growthRate?.methodology).toContain('coverage 1/1 keywords');
    expect(metrics.growthRate?.confidence).toBeLessThan(1);
  });

  it('does not fabricate growth when a keyword joins the panel late', () => {
    const metrics = validateMarket({
      nicheId: 'niche-1',
      market: 'US',
      period: PERIOD,
      listings: [],
      keywordObservations: [
        observation({
          keywordId: 'k1',
          observedAt: '2026-01-01T00:00:00.000Z',
          searchVolume: 100,
        }),
        observation({
          keywordId: 'k1',
          observedAt: '2026-02-01T00:00:00.000Z',
          searchVolume: 150,
        }),
        // Only observed at the later endpoint: adding it would double demand.
        observation({
          keywordId: 'k2',
          observedAt: '2026-02-01T00:00:00.000Z',
          searchVolume: 900,
        }),
      ],
      salesEstimates: [],
      evidenceIds: [],
    });

    expect(metrics.growthRate?.value).toBeCloseTo(0.5);
    expect(metrics.growthRate?.methodology).toContain('coverage 1/2 keywords');
    expect(metrics.searchDemand?.value).toBe(1050);
  });

  it('omits growth when searchVolume and trendIndex are mixed', () => {
    const metrics = validateMarket({
      nicheId: 'niche-1',
      market: 'US',
      period: PERIOD,
      listings: [],
      keywordObservations: [
        observation({
          keywordId: 'k1',
          observedAt: '2026-01-01T00:00:00.000Z',
          searchVolume: 100,
        }),
        observation({
          keywordId: 'k1',
          observedAt: '2026-02-01T00:00:00.000Z',
          searchVolume: 150,
        }),
        observation({
          keywordId: 'k2',
          observedAt: '2026-01-01T00:00:00.000Z',
          trendIndex: 10,
        }),
        observation({
          keywordId: 'k2',
          observedAt: '2026-02-01T00:00:00.000Z',
          trendIndex: 12,
        }),
      ],
      salesEstimates: [],
      evidenceIds: [],
    });

    expect(metrics.growthRate).toBeUndefined();
    expect(metrics.warnings).toContain(
      'growth rate omitted: mixed value kinds (searchVolume vs trendIndex)',
    );
  });

  it('omits growth when one keyword switches value kind between snapshots', () => {
    const metrics = validateMarket({
      nicheId: 'niche-1',
      market: 'US',
      period: PERIOD,
      listings: [],
      keywordObservations: [
        observation({
          keywordId: 'k1',
          observedAt: '2026-01-01T00:00:00.000Z',
          searchVolume: 100,
        }),
        observation({
          keywordId: 'k1',
          observedAt: '2026-02-01T00:00:00.000Z',
          trendIndex: 12,
        }),
      ],
      salesEstimates: [],
      evidenceIds: [],
    });

    expect(metrics.growthRate).toBeUndefined();
    expect(metrics.warnings).toContain(
      'growth rate omitted: mixed value kinds (searchVolume vs trendIndex)',
    );
  });

  it('does not compute growth from a single time point', () => {
    const metrics = validateMarket({
      nicheId: 'niche-1',
      market: 'US',
      period: PERIOD,
      listings: [],
      keywordObservations: [
        observation({
          keywordId: 'k1',
          observedAt: '2026-01-01T00:00:00.000Z',
          searchVolume: 100,
        }),
      ],
      salesEstimates: [],
      evidenceIds: [],
    });

    expect(metrics.growthRate).toBeUndefined();
    expect(metrics.warnings).toContain(
      'growth rate unavailable: fewer than two observation time points',
    );
  });

  it('does not compute growth from a zero baseline', () => {
    const metrics = validateMarket({
      nicheId: 'niche-1',
      market: 'US',
      period: PERIOD,
      listings: [],
      keywordObservations: [
        observation({
          keywordId: 'k1',
          observedAt: '2026-01-01T00:00:00.000Z',
          searchVolume: 0,
        }),
        observation({
          keywordId: 'k1',
          observedAt: '2026-02-01T00:00:00.000Z',
          searchVolume: 50,
        }),
      ],
      salesEstimates: [],
      evidenceIds: [],
    });

    expect(metrics.growthRate).toBeUndefined();
    expect(metrics.warnings).toContain('growth rate excluded 1 keyword with zero baseline');
  });

  it('omits growth and seasonality when observations mix source ids', () => {
    const result = validateMarket({
      nicheId: 'n1',
      market: 'US',
      period: {
        start: '2026-01-01T00:00:00.000Z',
        end: '2026-12-31T00:00:00.000Z',
      },
      listings: [],
      salesEstimates: [],
      keywordObservations: [
        { keywordId: 'k1', observedAt: '2026-02-01T00:00:00.000Z', trendIndex: 40, sourceId: 'a' },
        { keywordId: 'k1', observedAt: '2026-12-01T00:00:00.000Z', trendIndex: 80, sourceId: 'a' },
        { keywordId: 'k1', observedAt: '2026-02-01T00:00:00.000Z', trendIndex: 40, sourceId: 'b' },
        { keywordId: 'k1', observedAt: '2026-12-01T00:00:00.000Z', trendIndex: 80, sourceId: 'b' },
      ],
      evidenceIds: [],
      currency: 'USD',
    });
    expect(result.growthRate).toBeUndefined();
    expect(result.seasonality).toBeUndefined();
    expect(result.warnings.join(' ')).toMatch(/mixed sources/i);
  });
});

describe('validateMarket period scoping', () => {
  it('filters keyword observations to the declared period and warns', () => {
    const metrics = validateMarket({
      nicheId: 'niche-1',
      market: 'US',
      period: {
        start: '2026-01-01T00:00:00.000Z',
        end: '2026-02-01T00:00:00.000Z',
      },
      listings: [],
      keywordObservations: [
        observation({
          keywordId: 'k1',
          observedAt: '2025-12-01T00:00:00.000Z',
          searchVolume: 9999,
        }),
        observation({
          keywordId: 'k1',
          observedAt: '2026-01-01T00:00:00.000Z',
          searchVolume: 100,
        }),
        observation({
          keywordId: 'k1',
          observedAt: '2026-02-01T00:00:00.000Z',
          searchVolume: 200,
        }),
        observation({
          keywordId: 'k1',
          observedAt: '2026-03-01T00:00:00.000Z',
          searchVolume: 8888,
        }),
      ],
      salesEstimates: [],
      evidenceIds: [],
    });

    // Start and end are inclusive; the out-of-period spikes must not leak in.
    expect(metrics.searchDemand?.value).toBe(200);
    expect(metrics.growthRate?.value).toBeCloseTo(1);
    expect(metrics.warnings).toContain('excluded 2 observations outside declared period');
  });

  it('warns and keeps observations when the period bounds are invalid', () => {
    const metrics = validateMarket({
      nicheId: 'niche-1',
      market: 'US',
      period: { start: 'not-a-date', end: 'also-not-a-date' },
      listings: [],
      keywordObservations: [
        observation({
          keywordId: 'k1',
          observedAt: '2026-01-01T00:00:00.000Z',
          searchVolume: 100,
        }),
        observation({
          keywordId: 'k1',
          observedAt: '2026-02-01T00:00:00.000Z',
          searchVolume: 120,
        }),
      ],
      salesEstimates: [],
      evidenceIds: [],
    });

    expect(metrics.searchDemand?.value).toBe(120);
    expect(metrics.warnings).toContain(
      'invalid period bounds: keyword observations were not filtered',
    );
  });
});

describe('validateMarket sales estimates', () => {
  it('uses only estimates that carry a methodology and provenance', () => {
    const metrics = validateMarket({
      nicheId: 'niche-1',
      market: 'US',
      currency: 'USD',
      period: PERIOD,
      listings: [],
      keywordObservations: [],
      salesEstimates: [
        {
          unitsSold: 1200,
          revenue: 23988,
          methodology: 'review velocity model v1',
          confidence: 0.6,
          sourceType: 'estimated',
          evidenceIds: ['e2'],
        },
      ],
      evidenceIds: ['e1'],
    });

    expect(metrics.estimatedSales?.value).toBe(1200);
    expect(metrics.estimatedSales?.unit).toBe('units');
    expect(metrics.estimatedSales?.methodology).toContain('review velocity model v1');
    expect(metrics.estimatedSales?.sourceType).toBe('estimated');
    expect(metrics.estimatedSales?.confidence).toBe(0.6);
    expect(metrics.estimatedSales?.evidenceIds).toEqual(['e2']);

    expect(metrics.estimatedRevenue?.value).toBe(23988);
    expect(metrics.estimatedRevenue?.unit).toBe('USD');
    expect(metrics.estimatedRevenue?.methodology).toContain('review velocity model v1');
  });

  it('takes the median across multiple sourced estimates', () => {
    const metrics = validateMarket({
      nicheId: 'niche-1',
      market: 'US',
      period: PERIOD,
      listings: [],
      keywordObservations: [],
      salesEstimates: [
        { unitsSold: 100, methodology: 'model a', confidence: 0.5, sourceType: 'estimated' },
        { unitsSold: 200, methodology: 'model b', confidence: 0.7, sourceType: 'estimated' },
        { unitsSold: 900, methodology: 'model c', confidence: 0.4, sourceType: 'estimated' },
      ],
      evidenceIds: [],
    });

    expect(metrics.estimatedSales?.value).toBe(200);
    expect(metrics.estimatedSales?.confidence).toBe(0.4);
    expect(metrics.estimatedSales?.methodology).toContain('3 estimates');
    expect(metrics.estimatedSales?.methodology).toContain('model a');
    expect(metrics.estimatedSales?.methodology).toContain('model b');
    expect(metrics.estimatedSales?.methodology).toContain('model c');
  });

  it('reports the specific reason each sales figure is missing', () => {
    const withoutMethodology = validateMarket({
      nicheId: 'niche-1',
      market: 'US',
      period: PERIOD,
      listings: [],
      keywordObservations: [],
      salesEstimates: [{ unitsSold: 900, revenue: 1000 }],
      evidenceIds: [],
    });
    expect(withoutMethodology.estimatedSales).toBeUndefined();
    expect(withoutMethodology.estimatedRevenue).toBeUndefined();
    expect(withoutMethodology.warnings).toContain('sales estimates without methodology ignored: 1');
    expect(withoutMethodology.warnings).toContain(
      'estimated sales unavailable: all estimates lack methodology',
    );
    expect(withoutMethodology.warnings).toContain(
      'estimated revenue unavailable: all estimates lack methodology',
    );

    const withoutUnits = validateMarket({
      nicheId: 'niche-1',
      market: 'US',
      currency: 'USD',
      period: PERIOD,
      listings: [],
      keywordObservations: [],
      salesEstimates: [{ revenue: 1000, methodology: 'model a' }],
      evidenceIds: [],
    });
    expect(withoutUnits.estimatedSales).toBeUndefined();
    expect(withoutUnits.estimatedRevenue?.value).toBe(1000);
    expect(withoutUnits.warnings).toContain(
      'estimated sales unavailable: sourced estimates lack unitsSold',
    );
  });

  it('warns when revenue is reported without a known currency', () => {
    const metrics = validateMarket({
      nicheId: 'niche-1',
      market: 'US',
      period: PERIOD,
      listings: [{ reviewCount: 1, price: 20 }],
      keywordObservations: [],
      salesEstimates: [{ unitsSold: 10, revenue: 200, methodology: 'model a' }],
      evidenceIds: [],
    });

    expect(metrics.estimatedRevenue?.unit).toBe('currency');
    expect(metrics.warnings).toContain('currency unknown for price metrics');
    expect(metrics.warnings).toContain('currency unknown for estimated revenue');
  });

  it('does not double count a single estimate in overall confidence', () => {
    const withBoth = validateMarket({
      nicheId: 'niche-1',
      market: 'US',
      currency: 'USD',
      period: PERIOD,
      listings: [],
      keywordObservations: [],
      salesEstimates: [{ unitsSold: 10, revenue: 200, methodology: 'model a', confidence: 0.5 }],
      evidenceIds: [],
    });
    const withSalesOnly = validateMarket({
      nicheId: 'niche-1',
      market: 'US',
      currency: 'USD',
      period: PERIOD,
      listings: [],
      keywordObservations: [],
      salesEstimates: [{ unitsSold: 10, methodology: 'model a', confidence: 0.5 }],
      evidenceIds: [],
    });

    expect(withBoth.estimatedSales).toBeDefined();
    expect(withBoth.estimatedRevenue).toBeDefined();
    expect(withBoth.confidence).toBeCloseTo(withSalesOnly.confidence);
  });
});

describe('validateMarket listings', () => {
  it('does not claim a listing dedupe that never happened', () => {
    const metrics = validateMarket({
      nicheId: 'niche-1',
      market: 'US',
      period: PERIOD,
      listings: [{ reviewCount: 1, price: 10 }],
      keywordObservations: [],
      salesEstimates: [],
      evidenceIds: [],
    });

    expect(metrics.listingCount?.methodology).toBe(
      'count of observed listing pages supplied by caller',
    );
  });

  it('ignores negative review counts and warns', () => {
    const metrics = validateMarket({
      nicheId: 'niche-1',
      market: 'US',
      period: PERIOD,
      listings: [
        { reviewCount: -5, price: 10 },
        { reviewCount: 10, price: 20 },
      ],
      keywordObservations: [],
      salesEstimates: [],
      evidenceIds: [],
    });

    expect(metrics.reviewCount?.value).toBe(10);
    expect(metrics.warnings).toContain('ignored 1 negative review count');
  });
});

describe('validateMarket seasonality', () => {
  it('computes a monthly index once a full year is observed', () => {
    const metrics = validateMarket({
      nicheId: 'niche-1',
      market: 'US',
      period: PERIOD,
      listings: [],
      keywordObservations: monthlyObservations(12),
      salesEstimates: [],
      evidenceIds: [],
    });

    expect(metrics.seasonality?.monthsObserved).toBe(12);
    expect(metrics.seasonality?.monthlyIndex).toHaveLength(12);
    expect(metrics.seasonality?.peakMonth).toBe(12);
    expect(metrics.seasonality?.troughMonth).toBe(1);
    expect(metrics.seasonality?.confidence).toBeLessThan(1);
    expect(metrics.seasonality?.methodology).toContain('observation-weighted monthly average');
    expect(metrics.seasonality?.evidenceIds).toEqual(
      Array.from({ length: 12 }, (_, index) => `e${index + 1}`),
    );
  });

  it('returns undefined with a warning when fewer than 12 months exist', () => {
    const metrics = validateMarket({
      nicheId: 'niche-1',
      market: 'US',
      period: PERIOD,
      listings: [],
      keywordObservations: monthlyObservations(11),
      salesEstimates: [],
      evidenceIds: [],
    });

    expect(metrics.seasonality).toBeUndefined();
    expect(metrics.warnings).toContain('seasonality requires at least 12 months of observations');
  });

  it('omits seasonality when months mix searchVolume and trendIndex', () => {
    const mixed = Array.from({ length: 12 }, (_, index) => {
      const base = {
        keywordId: 'k1',
        observedAt: new Date(Date.UTC(2026, index, 1)).toISOString(),
        sourceType: 'third_party',
      };
      return index % 2 === 0
        ? { ...base, searchVolume: 100 + index }
        : { ...base, trendIndex: 100 + index };
    });

    const metrics = validateMarket({
      nicheId: 'niche-1',
      market: 'US',
      period: PERIOD,
      listings: [],
      keywordObservations: mixed,
      salesEstimates: [],
      evidenceIds: [],
    });

    expect(metrics.seasonality).toBeUndefined();
    expect(metrics.warnings).toContain(
      'seasonality omitted: mixed value kinds (searchVolume vs trendIndex)',
    );
  });

  it('omits seasonality when source types are mixed', () => {
    const mixed = monthlyObservations(12).map((entry, index) => ({
      ...entry,
      sourceType: index < 6 ? 'third_party' : 'marketplace',
    }));

    const metrics = validateMarket({
      nicheId: 'niche-1',
      market: 'US',
      period: PERIOD,
      listings: [],
      keywordObservations: mixed,
      salesEstimates: [],
      evidenceIds: [],
    });

    expect(metrics.seasonality).toBeUndefined();
    expect(metrics.warnings).toContain('seasonality omitted: mixed source types');
  });

  it('reports a non-positive baseline instead of blaming the month count', () => {
    const zeros = monthlyObservations(12).map((entry) => ({ ...entry, searchVolume: 0 }));

    const metrics = validateMarket({
      nicheId: 'niche-1',
      market: 'US',
      period: PERIOD,
      listings: [],
      keywordObservations: zeros,
      salesEstimates: [],
      evidenceIds: [],
    });

    expect(metrics.seasonality).toBeUndefined();
    expect(metrics.warnings).toContain('seasonality omitted: non-positive baseline');
  });

  it('ignores negative seasonality observations and warns', () => {
    const observations = [
      ...monthlyObservations(12),
      observation({
        keywordId: 'k1',
        observedAt: '2026-06-15T00:00:00.000Z',
        searchVolume: -50,
      }),
    ];

    const metrics = validateMarket({
      nicheId: 'niche-1',
      market: 'US',
      period: PERIOD,
      listings: [],
      keywordObservations: observations,
      salesEstimates: [],
      evidenceIds: [],
    });

    expect(metrics.seasonality).toBeDefined();
    expect(metrics.warnings).toContain('seasonality ignored 1 negative observation');
  });
});

describe('validateMarket status', () => {
  it('reports ok only when every required source is present and consistent', () => {
    const metrics = validateMarket({
      nicheId: 'niche-1',
      market: 'US',
      currency: 'USD',
      period: PERIOD,
      listings: [
        { reviewCount: 5, price: 20 },
        { reviewCount: 7, price: 30 },
      ],
      keywordObservations: monthlyObservations(12),
      salesEstimates: [
        {
          unitsSold: 1000,
          revenue: 25000,
          methodology: 'model v1',
          confidence: 0.6,
          sourceType: 'estimated',
          evidenceIds: ['s1'],
        },
      ],
      evidenceIds: ['e1'],
    });

    expect(metrics.status).toBe('ok');
    expect(metrics.warnings).toEqual([]);
    expect(metrics.confidence).toBeLessThan(1);
    expect(metrics.growthRate).toBeDefined();
    expect(metrics.seasonality).toBeDefined();
    expect(metrics.estimatedSales).toBeDefined();
    expect(metrics.estimatedRevenue).toBeDefined();
  });
});

describe('computeSeasonality', () => {
  it('returns undefined for fewer than 12 distinct months', () => {
    expect(
      computeSeasonality(
        Array.from({ length: 11 }, (_, index) => ({
          observedAt: new Date(Date.UTC(2026, index, 1)).toISOString(),
          value: 100 + index,
        })),
      ),
    ).toBeUndefined();
  });

  it('does not count multiple observations in one month as multiple months', () => {
    const observations = Array.from({ length: 12 }, (_, index) => ({
      observedAt: '2026-01-01T00:00:00.000Z',
      value: 100 + index,
    }));

    expect(computeSeasonality(observations)).toBeUndefined();
  });

  it('ignores non-finite and unparseable observations', () => {
    const observations = [
      ...Array.from({ length: 12 }, (_, index) => ({
        observedAt: new Date(Date.UTC(2026, index, 1)).toISOString(),
        value: 100,
      })),
      { observedAt: 'not-a-date', value: 100 },
      { observedAt: '2026-06-01T00:00:00.000Z', value: Number.NaN },
    ];

    const result = computeSeasonality(observations);
    expect(result?.sampleSize).toBe(12);
    expect(result?.monthlyIndex.every((month) => month.index === 1)).toBe(true);
  });

  it('uses an observation-weighted overall average for unequal monthly samples', () => {
    const observations = [
      { observedAt: '2026-01-01T00:00:00.000Z', value: 50 },
      { observedAt: '2026-01-15T00:00:00.000Z', value: 50 },
      ...Array.from({ length: 11 }, (_, index) => ({
        observedAt: new Date(Date.UTC(2026, index + 1, 1)).toISOString(),
        value: 100,
      })),
    ];

    const result = computeSeasonality(observations);
    expect(result?.monthsObserved).toBe(12);
    expect(result?.sampleSize).toBe(13);
    expect(result?.peakMonth).toBe(2);
    expect(result?.methodology).toContain('observation-weighted monthly average');

    const january = result?.monthlyIndex.find((month) => month.month === 1);
    expect(january?.index).toBeLessThan(1);

    // Weighted normalisation means the 12 indexes do not average to exactly 1;
    // only the sample-weighted mean is guaranteed to be 1.
    const meanIndex = (result?.monthlyIndex.reduce((sum, month) => sum + month.index, 0) ?? 0) / 12;
    expect(meanIndex).not.toBeCloseTo(1);
    const weightedMean =
      (result?.monthlyIndex.reduce((sum, month) => sum + month.index * month.sampleCount, 0) ?? 0) /
      (result?.sampleSize ?? 1);
    expect(weightedMean).toBeCloseTo(1);
  });
});
