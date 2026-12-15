import type { Keyword, KeywordObservation, TrendObservation } from '@product-scout/contracts';
import type { SeasonalityResult } from '@product-scout/intelligence';
import { describe, expect, it, vi } from 'vitest';

import type { TrendServicePort } from '../services.ts';
import { createFakeServices, testListing } from '../testing.ts';
import { createToolRegistry } from './index.ts';

const keyword: Keyword = {
  id: 'kw-1',
  term: 'ceramic mug',
  normalizedTerm: 'ceramic mug',
  marketId: 'US',
};

const observation: KeywordObservation = {
  id: 'obs-1',
  keywordId: 'kw-1',
  observedAt: '2026-10-01T00:00:00.000Z',
  searchVolume: 120,
  sourceId: 'google_trends',
  evidenceId: 'ev-1',
};

const trendPoint: TrendObservation = {
  id: 'trend-1',
  keywordId: 'kw-1',
  periodStart: '2026-10-01T00:00:00.000Z',
  periodEnd: '2026-10-31T00:00:00.000Z',
  value: 55,
  sourceId: 'google_trends',
  evidenceId: 'ev-2',
};

const seasonalityResult: SeasonalityResult = {
  monthlyIndex: [{ month: 1, average: 120, index: 1, sampleCount: 1 }],
  peakMonth: 1,
  troughMonth: 1,
  sampleSize: 12,
  monthsObserved: 12,
  methodology: 'fixture',
  confidence: 0.6,
  evidenceIds: ['ev-1'],
};

function createFakeTrends(overrides: Partial<TrendServicePort> = {}): TrendServicePort {
  return {
    getKeywordTrends: () => ({
      keyword,
      observations: [observation],
      trendPoints: [trendPoint],
      sources: [],
      directions: [],
      consensus: {
        keywordId: 'unknown',
        keyword: '',
        direction: 'unknown',
        agreement: 'insufficient_data',
        sourceCount: 0,
        signals: [],
        warnings: ['no persisted trend observations'],
        evidenceIds: [],
      },
    }),
    getSeasonality: () => ({
      status: 'ok',
      result: seasonalityResult,
      warnings: [],
      evidenceIds: ['ev-1'],
    }),
    listSources: () => [],
    ...overrides,
  };
}

describe('trend tools', () => {
  it('stays unsupported without a trends service', async () => {
    const services = createFakeServices({ trends: undefined });
    const registry = createToolRegistry(services);

    const search = (await registry.call('search_trend_keywords', { query: 'mug' }, {})) as {
      status: string;
      warnings: string[];
    };
    const trends = (await registry.call('get_keyword_trends', { keyword: 'mug' }, {})) as {
      status: string;
      warnings: string[];
    };
    const seasonality = (await registry.call('analyze_seasonality', { keyword: 'mug' }, {})) as {
      status: string;
      warnings: string[];
    };

    expect(search.status).toBe('unsupported');
    expect(search.warnings.length).toBeGreaterThan(0);
    expect(trends.status).toBe('unsupported');
    expect(trends.warnings.length).toBeGreaterThan(0);
    expect(seasonality.status).toBe('unsupported');
    expect(seasonality.warnings.length).toBeGreaterThan(0);
  });

  it('maps search_trend_keywords provider results and artifacts', async () => {
    const services = createFakeServices({
      trends: createFakeTrends({
        searchKeywords: async () => ({
          status: 'ok',
          data: [
            {
              keyword: 'ceramic mug',
              observations: [
                {
                  observedAt: observation.observedAt,
                  searchVolume: 120,
                  evidenceId: 'ev-1',
                },
              ],
            },
          ],
          warnings: ['provider warning'],
        }),
      }),
    });
    const registry = createToolRegistry(services);

    const result = (await registry.call(
      'search_trend_keywords',
      { query: 'ceramic mug', market: 'US', researchId: 'r1' },
      {},
    )) as {
      status: string;
      warnings: string[];
      evidenceIds: string[];
      keywords: Array<{ keyword: string }>;
    };

    expect(result.status).toBe('ok');
    expect(result.keywords).toEqual([expect.objectContaining({ keyword: 'ceramic mug' })]);
    expect(result.evidenceIds).toEqual(['ev-1']);
    expect(result.warnings).toEqual(['provider warning']);
    expect(services.runs.artifacts[0]?.kind).toBe('trend');
    expect(services.runs.artifacts[0]?.scope['tool']).toBe('search_trend_keywords');
  });

  it('maps unavailable and failed keyword searches without fabricating data', async () => {
    const unavailableServices = createFakeServices({
      trends: createFakeTrends({
        searchKeywords: async () => ({ status: 'unavailable' }),
      }),
    });
    const unavailableRegistry = createToolRegistry(unavailableServices);
    const unavailable = (await unavailableRegistry.call(
      'search_trend_keywords',
      { query: 'mug' },
      {},
    )) as { status: string; keywords: unknown[]; warnings: string[] };
    expect(unavailable.status).toBe('unsupported');
    expect(unavailable.keywords).toEqual([]);
    expect(unavailable.warnings.length).toBeGreaterThan(0);

    const failedServices = createFakeServices({
      trends: createFakeTrends({
        searchKeywords: async () => ({ status: 'failed', warnings: ['provider down'] }),
      }),
    });
    const failedRegistry = createToolRegistry(failedServices);
    const failed = (await failedRegistry.call('search_trend_keywords', { query: 'mug' }, {})) as {
      status: string;
      keywords: unknown[];
      warnings: string[];
    };
    expect(failed.status).toBe('not_found');
    expect(failed.warnings).toContain('provider down');
  });

  it('returns persisted keyword trend observations', async () => {
    const services = createFakeServices({ trends: createFakeTrends() });
    const registry = createToolRegistry(services);

    const result = (await registry.call(
      'get_keyword_trends',
      { keyword: 'ceramic mug', market: 'US', researchId: 'r1' },
      {},
    )) as {
      status: string;
      warnings: string[];
      evidenceIds: string[];
      keyword: Keyword;
      observations: KeywordObservation[];
      trendPoints: TrendObservation[];
    };

    expect(result.status).toBe('ok');
    expect(result.warnings).toEqual([]);
    expect(result.evidenceIds).toEqual(['ev-1', 'ev-2']);
    expect(result.keyword).toEqual(keyword);
    expect(result.observations).toEqual([observation]);
    expect(result.trendPoints).toEqual([trendPoint]);
    expect(services.runs.artifacts[0]?.kind).toBe('trend');
  });

  it('returns persisted sources, directions and consensus without synthesizing values', async () => {
    const observations: KeywordObservation[] = [
      {
        id: 'kwo-1',
        keywordId: 'k1',
        observedAt: '2026-01-01T00:00:00.000Z',
        trendIndex: 40,
        sourceId: 'manual',
        evidenceId: 'ev-1',
      },
      {
        id: 'kwo-2',
        keywordId: 'k1',
        observedAt: '2026-02-01T00:00:00.000Z',
        trendIndex: 55,
        sourceId: 'manual',
        evidenceId: 'ev-2',
      },
    ];
    const services = createFakeServices({
      trends: {
        ...createFakeTrends(),
        getKeywordTrends: () => ({
          keyword: { id: 'k1', term: 'mug', normalizedTerm: 'mug', marketId: 'US' },
          observations,
          trendPoints: [],
          sources: [
            {
              sourceId: 'manual',
              sourceType: 'user_provided',
              unit: 'trendIndex',
              pointCount: 2,
              earliest: '2026-01-01T00:00:00.000Z',
              latest: '2026-02-01T00:00:00.000Z',
            },
          ],
          directions: [
            {
              sourceId: 'manual',
              sourceType: 'user_provided',
              unit: 'trendIndex',
              direction: 'rising',
              pointCount: 2,
              latestAt: '2026-02-01T00:00:00.000Z',
              evidenceIds: ['ev-1', 'ev-2'],
            },
          ],
          consensus: {
            keywordId: 'k1',
            keyword: 'mug',
            direction: 'unknown',
            agreement: 'insufficient_data',
            sourceCount: 1,
            signals: [],
            warnings: ['insufficient_directional_sources'],
            evidenceIds: ['ev-1', 'ev-2'],
          },
        }),
      },
    });
    const registry = createToolRegistry(services);
    const result = (await registry.call(
      'get_keyword_trends',
      { keyword: 'mug', market: 'US' },
      {},
    )) as {
      status: string;
      evidenceIds: string[];
      observations: KeywordObservation[];
      sources?: Array<{ sourceId: string }>;
      consensus?: { agreement: string };
    };
    expect(result.status).toBe('ok');
    expect(result.evidenceIds).toEqual(['ev-1', 'ev-2']);
    expect(result.observations).toEqual(observations);
    expect(result).toMatchObject({
      sources: [expect.objectContaining({ sourceId: 'manual' })],
      consensus: { agreement: 'insufficient_data' },
    });
  });

  it('returns insufficient_data for sources-only metadata without point evidence', async () => {
    const sources = [
      {
        sourceId: 'manual',
        sourceType: 'user_provided' as const,
        unit: 'trendIndex' as const,
        pointCount: 2,
        earliest: '2026-01-01T00:00:00.000Z',
        latest: '2026-02-01T00:00:00.000Z',
      },
    ];
    const services = createFakeServices({
      trends: createFakeTrends({
        getKeywordTrends: () => ({
          keyword: { id: 'k1', term: 'mug', normalizedTerm: 'mug', marketId: 'US' },
          observations: [],
          trendPoints: [],
          sources,
          directions: [],
          consensus: {
            keywordId: 'k1',
            keyword: 'mug',
            direction: 'unknown',
            agreement: 'insufficient_data',
            sourceCount: 0,
            signals: [],
            warnings: ['no persisted trend observations'],
            evidenceIds: [],
          },
        }),
      }),
    });
    const registry = createToolRegistry(services);

    const result = (await registry.call(
      'get_keyword_trends',
      { keyword: 'mug', market: 'US' },
      {},
    )) as {
      status: string;
      warnings: string[];
      evidenceIds: string[];
      sources: typeof sources;
    };

    expect(result.status).toBe('insufficient_data');
    expect(result.warnings).toEqual(['no persisted trend observations for keyword']);
    expect(result.evidenceIds).toEqual([]);
    expect(result.sources).toEqual(sources);
  });

  it('returns insufficient_data when no persisted trend observations exist', async () => {
    const services = createFakeServices({
      trends: createFakeTrends({
        getKeywordTrends: () => ({
          observations: [],
          trendPoints: [],
          sources: [],
          directions: [],
          consensus: {
            keywordId: 'unknown',
            keyword: 'missing',
            direction: 'unknown',
            agreement: 'insufficient_data',
            sourceCount: 0,
            signals: [],
            warnings: ['no persisted trend observations'],
            evidenceIds: [],
          },
        }),
      }),
    });
    const registry = createToolRegistry(services);

    const result = (await registry.call('get_keyword_trends', { keyword: 'missing' }, {})) as {
      status: string;
      warnings: string[];
      evidenceIds: string[];
      observations: unknown[];
      trendPoints: unknown[];
    };

    expect(result.status).toBe('insufficient_data');
    expect(result.warnings).toEqual(['no persisted trend observations for keyword']);
    expect(result.evidenceIds).toEqual([]);
    expect(result.observations).toEqual([]);
    expect(result.trendPoints).toEqual([]);
  });

  it('returns seasonality insufficient_data and ok branches', async () => {
    const insufficientServices = createFakeServices({
      trends: createFakeTrends({
        getSeasonality: () => ({
          status: 'insufficient_data',
          warnings: ['seasonality unavailable: insufficient_months'],
          evidenceIds: [],
        }),
      }),
    });
    const insufficientRegistry = createToolRegistry(insufficientServices);
    const insufficient = (await insufficientRegistry.call(
      'analyze_seasonality',
      { keyword: 'mug', market: 'US' },
      {},
    )) as { status: string; warnings: string[]; evidenceIds: string[]; result?: unknown };
    expect(insufficient.status).toBe('insufficient_data');
    expect(insufficient.warnings).toEqual(['seasonality unavailable: insufficient_months']);
    expect(insufficient.evidenceIds).toEqual([]);
    expect(insufficient.result).toBeUndefined();

    const okServices = createFakeServices({ trends: createFakeTrends() });
    const okRegistry = createToolRegistry(okServices);
    const ok = (await okRegistry.call(
      'analyze_seasonality',
      { keyword: 'mug', market: 'US', researchId: 'r1' },
      {},
    )) as {
      status: string;
      warnings: string[];
      evidenceIds: string[];
      result: SeasonalityResult;
    };
    expect(ok.status).toBe('ok');
    expect(ok.warnings).toEqual([]);
    expect(ok.evidenceIds).toEqual(['ev-1']);
    expect(ok.result).toEqual(seasonalityResult);
    expect(okServices.runs.artifacts[0]?.kind).toBe('trend');
  });

  it('forwards from/to range to the seasonality reader', async () => {
    const getSeasonality = vi.fn(() => ({
      status: 'insufficient_data' as const,
      warnings: ['seasonality unavailable: insufficient_months'],
      evidenceIds: [],
    }));
    const services = createFakeServices({
      trends: createFakeTrends({ getSeasonality }),
    });
    const registry = createToolRegistry(services);
    await registry.call(
      'analyze_seasonality',
      {
        keyword: 'mug',
        market: 'US',
        from: '2026-01-01T00:00:00.000Z',
        to: '2026-12-31T00:00:00.000Z',
      },
      {},
    );
    expect(getSeasonality).toHaveBeenCalledWith({
      keyword: 'mug',
      marketId: 'US',
      from: '2026-01-01T00:00:00.000Z',
      to: '2026-12-31T00:00:00.000Z',
    });
  });

  it('forwards sourceId to the seasonality reader', async () => {
    const getSeasonality = vi.fn(() => ({
      status: 'insufficient_data' as const,
      warnings: ['seasonality unavailable: insufficient_months'],
      evidenceIds: [],
    }));
    const services = createFakeServices({
      trends: createFakeTrends({ getSeasonality }),
    });
    const registry = createToolRegistry(services);
    await registry.call(
      'analyze_seasonality',
      { keyword: 'mug', market: 'US', sourceId: 'manual' },
      {},
    );
    expect(getSeasonality).toHaveBeenCalledWith({
      keyword: 'mug',
      marketId: 'US',
      sourceId: 'manual',
    });
  });

  it('injects persisted keyword and trend observations for an explicit market', async () => {
    const getDiscoveryInput = vi.fn(() => ({
      keywordObservations: [
        {
          keyword: 'wall art print',
          observedAt: '2026-01-01T00:00:00.000Z',
          value: 120,
          evidenceId: 'ev-keyword-1',
        },
      ],
      trendObservations: [
        {
          keyword: 'wall art print',
          observedAt: '2026-01-01T00:00:00.000Z',
          value: 20,
          evidenceId: 'ev-trend-1',
        },
        {
          keyword: 'wall art print',
          observedAt: '2026-02-01T00:00:00.000Z',
          value: 45,
          evidenceId: 'ev-trend-2',
        },
      ],
      warnings: [],
    }));
    const services = createFakeServices({
      trends: createFakeTrends({ getDiscoveryInput }),
      listings: {
        findById: (id) => (id === 'l1' ? { ...testListing, id: 'l1' } : undefined),
        search: () => [
          testListing,
          {
            ...testListing,
            id: 'l2',
            externalId: 'e2',
            title: 'Botanical Wall Art Print Poster',
          },
        ],
      },
    });
    const registry = createToolRegistry(services);

    const result = (await registry.call(
      'discover_emerging_niches',
      { query: 'wall art', market: 'US', researchId: 'r1' },
      {},
    )) as {
      status: string;
      warnings: string[];
      evidenceIds: string[];
      niches: Array<{ trendDirection: string; demandSignals: Array<{ evidenceId: string }> }>;
    };

    expect(result.status).toBe('ok');
    expect(getDiscoveryInput).toHaveBeenCalledWith({ marketId: 'US' });
    expect(result.niches[0]?.trendDirection).toBe('rising');
    expect(result.niches[0]?.demandSignals.map((signal) => signal.evidenceId)).toEqual(
      expect.arrayContaining(['ev-keyword-1', 'ev-trend-1', 'ev-trend-2']),
    );
    expect(result.evidenceIds).toEqual(
      expect.arrayContaining(['ev-keyword-1', 'ev-trend-1', 'ev-trend-2']),
    );
    expect(result.warnings).not.toContain(
      'trend direction is unknown because no keyword trend observations are wired',
    );
    expect(services.runs.artifacts[0]?.scope).toMatchObject({ market: 'US' });
  });

  it('requires an explicit market before injecting trend observations', async () => {
    const getDiscoveryInput = vi.fn(() => ({
      keywordObservations: [],
      trendObservations: [],
      warnings: [],
    }));
    const services = createFakeServices({
      trends: createFakeTrends({ getDiscoveryInput }),
      listings: {
        findById: (id) => (id === 'l1' ? { ...testListing, id: 'l1' } : undefined),
        search: () => [
          testListing,
          { ...testListing, id: 'l2', externalId: 'e2', title: 'Botanical Wall Art Print Poster' },
        ],
      },
    });
    const registry = createToolRegistry(services);

    const result = (await registry.call('discover_emerging_niches', { query: 'wall art' }, {})) as {
      status: string;
      warnings: string[];
      niches: Array<{ trendDirection: string }>;
    };

    expect(result.status).toBe('ok');
    expect(getDiscoveryInput).not.toHaveBeenCalled();
    expect(result.warnings).toContain('market_scope_required_for_trends');
    expect(result.niches[0]?.trendDirection).toBe('unknown');
    expect(result.warnings).not.toContain(
      'trend direction is unknown because no keyword trend observations are wired',
    );
  });

  it('warns honestly when the trend service has no discovery input', async () => {
    const legacyTrends: TrendServicePort = {
      getKeywordTrends: () => ({
        observations: [],
        trendPoints: [],
        sources: [],
        directions: [],
        consensus: {
          keywordId: 'unknown',
          keyword: '',
          direction: 'unknown',
          agreement: 'insufficient_data',
          sourceCount: 0,
          signals: [],
          warnings: [],
          evidenceIds: [],
        },
      }),
      getSeasonality: () => ({
        status: 'insufficient_data',
        warnings: [],
        evidenceIds: [],
      }),
      listSources: () => [],
    };
    const services = createFakeServices({
      trends: legacyTrends,
      listings: {
        findById: (id) => (id === 'l1' ? { ...testListing, id: 'l1' } : undefined),
        search: () => [
          testListing,
          { ...testListing, id: 'l2', externalId: 'e2', title: 'Botanical Wall Art Print Poster' },
        ],
      },
    });
    const registry = createToolRegistry(services);

    const result = (await registry.call(
      'discover_emerging_niches',
      { query: 'wall art', market: 'US' },
      {},
    )) as { status: string; warnings: string[]; niches: Array<{ trendDirection: string }> };

    expect(result.status).toBe('ok');
    expect(result.warnings.some((warning) => warning.includes('trend'))).toBe(true);
    expect(result.warnings).not.toContain(
      'trend direction is unknown because no keyword trend observations are wired',
    );
    expect(result.niches[0]?.trendDirection).toBe('unknown');
  });

  it('uses the default fake trends service without throwing', async () => {
    const services = createFakeServices();
    const registry = createToolRegistry(services);
    const trends = (await registry.call('get_keyword_trends', { keyword: 'mug' }, {})) as {
      status: string;
      warnings: string[];
    };
    const seasonality = (await registry.call('analyze_seasonality', { keyword: 'mug' }, {})) as {
      status: string;
      warnings: string[];
    };
    expect(trends.status).toBe('insufficient_data');
    expect(trends.warnings.length).toBeGreaterThan(0);
    expect(seasonality.status).toBe('insufficient_data');
    expect(seasonality.warnings).toEqual(['no persisted observations']);
  });
});
