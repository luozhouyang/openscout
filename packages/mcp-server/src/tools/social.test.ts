import type { SocialIngestResult } from '@product-scout/core';
import { describe, expect, it, vi } from 'vitest';

import type {
  SocialMetricRecord,
  SocialPostRecord,
  SocialServicePort,
  SocialSignalRecord,
  SocialTrendRecord,
} from '../services.ts';
import { createFakeServices, NOW } from '../testing.ts';
import { createToolRegistry } from './index.ts';

const testPostA: SocialPostRecord = {
  id: 'sp-1',
  platform: 'tiktok',
  externalId: 'tt-1',
  kind: 'video',
  url: 'https://example.com/tt-1',
  title: 'Cozy desk setup',
  text: 'A cozy desk setup for small apartments',
  publishedAt: '2026-12-01T00:00:00.000Z',
  firstSeenAt: '2026-12-02T00:00:00.000Z',
  lastSeenAt: '2026-12-02T00:00:00.000Z',
  authorHandle: 'desk.maker',
  attributes: {},
  qualityFlags: [],
  evidenceId: 'soc-ev-post-1',
};

const testPostB: SocialPostRecord = {
  id: 'sp-2',
  platform: 'pinterest',
  externalId: 'pin-1',
  kind: 'pin',
  url: 'https://example.com/pin-1',
  title: 'Botanical wall art pin',
  publishedAt: '2026-12-03T00:00:00.000Z',
  firstSeenAt: '2026-12-03T00:00:00.000Z',
  lastSeenAt: '2026-12-03T00:00:00.000Z',
  attributes: {},
  qualityFlags: [],
  evidenceId: 'soc-ev-post-2',
};

const testMetricA: SocialMetricRecord = {
  id: 'sm-1',
  postId: 'sp-1',
  observedAt: '2026-12-02T00:00:00.000Z',
  collectedAt: '2026-12-02T00:00:00.000Z',
  viewCount: 1000,
  likeCount: 50,
  commentCount: 4,
  sourceRunId: 'run-1',
  evidenceId: 'soc-ev-metric-1',
};

const testSignal: SocialSignalRecord = {
  id: 'ss-1',
  subjectType: 'listing',
  subjectId: 'l1',
  platform: 'tiktok',
  signalType: 'demand',
  score: 0.7,
  confidence: 0.8,
  sampleSize: 12,
  windowFrom: '2026-11-01T00:00:00.000Z',
  windowTo: '2026-12-01T00:00:00.000Z',
  methodology: 'social-demand-v1',
  version: 'v1',
  computedAt: '2026-12-08T00:00:00.000Z',
  evidenceIds: ['soc-ev-post-1', 'soc-ev-metric-1'],
  createdAt: NOW,
};

const testTrend: SocialTrendRecord = {
  id: 'tr-1',
  platform: 'tiktok',
  provider: 'zeeschuimer',
  term: '#cozydesk',
  termKind: 'hashtag',
  region: 'US',
  granularity: 'day',
  observedAt: '2026-12-01T00:00:00.000Z',
  rank: 3,
  value: 1200,
  changePct: 12.5,
  sourceRunId: 'run-1',
  evidenceId: 'soc-ev-trend-1',
  createdAt: NOW,
};

const testIngestResult: SocialIngestResult = {
  runId: 'run-2',
  status: 'completed',
  recordCount: 2,
  importedCount: 2,
  updatedCount: 0,
  skippedCount: 0,
  errorCount: 0,
  warnings: [],
  errors: [],
  postIds: ['sp-1', 'sp-2'],
  signals: [testSignal],
};

function createFakeSocial(overrides: Partial<SocialServicePort> = {}): SocialServicePort {
  const metricsByPost: Record<string, SocialMetricRecord[]> = { 'sp-1': [testMetricA] };
  return {
    posts: {
      search: (query, limit = 20) =>
        [testPostA, testPostB]
          .filter((post) =>
            `${post.title ?? ''}\n${post.text ?? ''}`.toLowerCase().includes(query.toLowerCase()),
          )
          .slice(0, limit),
      listByPlatform: (platform, limit = 20) =>
        [testPostA, testPostB].filter((post) => post.platform === platform).slice(0, limit),
      findByPlatformExternalId: (platform, externalId) =>
        [testPostA, testPostB].find(
          (post) => post.platform === platform && post.externalId === externalId,
        ),
    },
    metrics: {
      latestForPost: (postId) => metricsByPost[postId]?.[0],
      listForPost: (postId, limit = 100) => (metricsByPost[postId] ?? []).slice(0, limit),
    },
    signals: {
      listLatestForSubject: (subjectType, subjectId, options = {}) =>
        [testSignal].filter(
          (signal) =>
            signal.subjectType === subjectType &&
            signal.subjectId === subjectId &&
            (options.platform === undefined || signal.platform === options.platform),
        ),
    },
    trends: {
      listLatest: (query = {}) =>
        [testTrend]
          .filter(
            (point) =>
              (query.platform === undefined || point.platform === query.platform) &&
              (query.provider === undefined || point.provider === query.provider) &&
              (query.term === undefined || point.term === query.term) &&
              (query.region === undefined || point.region === query.region) &&
              (query.granularity === undefined || point.granularity === query.granularity),
          )
          .slice(0, query.limit ?? 200),
    },
    ingest: {
      importZeeschuimer: async () => testIngestResult,
    },
    ...overrides,
  };
}

function servicesWithSocial(overrides: Partial<SocialServicePort> = {}) {
  return createFakeServices({ social: createFakeSocial(overrides) });
}

describe('social tools', () => {
  it('searches posts by query and returns engagement plus evidence', async () => {
    const registry = createToolRegistry(servicesWithSocial());
    const result = (await registry.call('search_social_posts', { query: 'desk' }, {})) as {
      status: string;
      items: Array<{
        id: string;
        engagement?: { viewCount?: number };
        evidenceIds: string[];
      }>;
      evidenceIds: string[];
      total: number;
    };

    expect(result.status).toBe('ok');
    expect(result.total).toBe(1);
    expect(result.items[0]).toMatchObject({
      id: testPostA.id,
      engagement: { viewCount: 1000 },
      evidenceIds: ['soc-ev-post-1', 'soc-ev-metric-1'],
    });
    expect(result.evidenceIds).toEqual(['soc-ev-post-1', 'soc-ev-metric-1']);
  });

  it('lists platform posts and applies the kind filter', async () => {
    const registry = createToolRegistry(servicesWithSocial());
    const result = (await registry.call(
      'search_social_posts',
      { platform: 'pinterest', kind: 'pin' },
      {},
    )) as { status: string; items: Array<{ id: string }> };

    expect(result.status).toBe('ok');
    expect(result.items.map((item) => item.id)).toEqual([testPostB.id]);
  });

  it('returns not_found with a warning when filters match nothing', async () => {
    const registry = createToolRegistry(servicesWithSocial());
    const result = (await registry.call(
      'search_social_posts',
      { platform: 'pinterest', kind: 'video' },
      {},
    )) as { status: string; warnings: string[]; evidenceIds: string[] };

    expect(result).toMatchObject({ status: 'not_found', evidenceIds: [] });
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it('is unsupported when the social repositories are absent', async () => {
    const registry = createToolRegistry(createFakeServices());
    const result = (await registry.call('search_social_posts', { query: 'desk' }, {})) as {
      status: string;
      warnings: string[];
      evidenceIds: string[];
      items: unknown[];
    };

    expect(result).toMatchObject({ status: 'unsupported', evidenceIds: [], items: [] });
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it('returns the latest signals per platform and signal type', async () => {
    const registry = createToolRegistry(servicesWithSocial());
    const result = (await registry.call(
      'get_product_social_signals',
      { subjectType: 'listing', subjectId: 'l1' },
      {},
    )) as {
      status: string;
      signals: Array<{
        id: string;
        platform: string;
        signalType: string;
        score?: number;
        window: { from: string; to: string };
        evidenceIds: string[];
      }>;
      evidenceIds: string[];
      count: number;
    };

    expect(result.status).toBe('ok');
    expect(result.count).toBe(1);
    expect(result.signals[0]).toMatchObject({
      id: testSignal.id,
      platform: 'tiktok',
      signalType: 'demand',
      score: 0.7,
      window: { from: testSignal.windowFrom, to: testSignal.windowTo },
    });
    expect(result.evidenceIds).toEqual(testSignal.evidenceIds);
  });

  it('reports missing product signals as not_found', async () => {
    const registry = createToolRegistry(servicesWithSocial());
    const result = (await registry.call(
      'get_product_social_signals',
      { subjectType: 'keyword', subjectId: 'unknown' },
      {},
    )) as { status: string; warnings: string[]; count: number };

    expect(result).toMatchObject({ status: 'not_found', count: 0 });
    expect(result.warnings[0]).toContain('unknown');
  });

  it('returns persisted social trend points', async () => {
    const registry = createToolRegistry(servicesWithSocial());
    const result = (await registry.call(
      'get_social_trends',
      { platform: 'tiktok', term: '#cozydesk', granularity: 'day' },
      {},
    )) as {
      status: string;
      points: Array<{ id: string; term: string; evidenceIds: string[] }>;
      evidenceIds: string[];
    };

    expect(result.status).toBe('ok');
    expect(result.points[0]).toMatchObject({
      id: testTrend.id,
      term: '#cozydesk',
      evidenceIds: ['soc-ev-trend-1'],
    });
    expect(result.evidenceIds).toEqual(['soc-ev-trend-1']);
  });

  it('reports missing trend points as not_found', async () => {
    const registry = createToolRegistry(servicesWithSocial());
    const result = (await registry.call('get_social_trends', { term: '#missing' }, {})) as {
      status: string;
      warnings: string[];
      count: number;
    };

    expect(result).toMatchObject({ status: 'not_found', count: 0 });
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it('is unsupported for signals and trends without the social service', async () => {
    const registry = createToolRegistry(createFakeServices());
    const signals = (await registry.call(
      'get_product_social_signals',
      { subjectType: 'listing', subjectId: 'l1' },
      {},
    )) as { status: string; warnings: string[] };
    const trends = (await registry.call('get_social_trends', {}, {})) as {
      status: string;
      warnings: string[];
    };

    expect(signals.status).toBe('unsupported');
    expect(signals.warnings.length).toBeGreaterThan(0);
    expect(trends.status).toBe('unsupported');
    expect(trends.warnings.length).toBeGreaterThan(0);
  });

  it('requires confirmation and exactly one import source', async () => {
    const registry = createToolRegistry(servicesWithSocial());

    await expect(registry.call('import_social_export', { ndjson: '{}' }, {})).rejects.toMatchObject(
      { code: 'INVALID_INPUT' },
    );

    await expect(
      registry.call(
        'import_social_export',
        { filePath: '/tmp/a.ndjson', ndjson: '{}' },
        { confirmed: true },
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    await expect(
      registry.call('import_social_export', {}, { confirmed: true }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('imports inline NDJSON and mirrors the ingest result', async () => {
    const registry = createToolRegistry(servicesWithSocial());
    const result = (await registry.call(
      'import_social_export',
      { ndjson: '{"platform":"tiktok"}\n', includeRaw: false },
      { confirmed: true },
    )) as {
      status: string;
      ingestStatus: string;
      runId: string;
      recordCount: number;
      importedCount: number;
      postIds: string[];
      postIdsTotal: number;
      signalCount: number;
      evidenceIds: string[];
    };

    expect(result).toMatchObject({
      status: 'ok',
      ingestStatus: 'completed',
      runId: 'run-2',
      recordCount: 2,
      importedCount: 2,
      postIds: ['sp-1', 'sp-2'],
      postIdsTotal: 2,
      signalCount: 1,
    });
    expect(result.evidenceIds).toEqual(testSignal.evidenceIds);
  });

  it('passes the import options through to the ingest service', async () => {
    const importZeeschuimer = vi.fn(async () => testIngestResult);
    const registry = createToolRegistry(servicesWithSocial({ ingest: { importZeeschuimer } }));

    await registry.call(
      'import_social_export',
      {
        ndjson: '{}',
        runId: 'run-9',
        query: 'cozy desk',
        subject: { type: 'niche', id: 'n1' },
        window: { from: '2026-12-01T00:00:00.000Z', to: '2026-12-02T00:00:00.000Z' },
        includeRaw: true,
      },
      { confirmed: true },
    );

    expect(importZeeschuimer).toHaveBeenCalledWith({
      ndjson: '{}',
      runId: 'run-9',
      query: 'cozy desk',
      subject: { type: 'niche', id: 'n1' },
      window: { from: '2026-12-01T00:00:00.000Z', to: '2026-12-02T00:00:00.000Z' },
      includeRaw: true,
    });
  });

  it('returns unsupported without importing when the social service is absent', async () => {
    const registry = createToolRegistry(createFakeServices());
    const result = (await registry.call(
      'import_social_export',
      { ndjson: '{}' },
      { confirmed: true },
    )) as { status: string; warnings: string[]; recordCount: number; postIds: string[] };

    expect(result).toMatchObject({
      status: 'unsupported',
      recordCount: 0,
      postIds: [],
    });
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it('returns unsupported for a missing export file instead of throwing', async () => {
    const registry = createToolRegistry(servicesWithSocial());
    const result = (await registry.call(
      'import_social_export',
      { filePath: '/definitely/missing/social-export.ndjson' },
      { confirmed: true },
    )) as { status: string; warnings: string[] };

    expect(result.status).toBe('unsupported');
    expect(result.warnings[0]).toContain('could not read');
  });

  it('keeps the social tools out of the core budget', () => {
    const registry = createToolRegistry(servicesWithSocial(), { toolset: 'core' });
    expect(registry.get('search_social_posts')).toBeUndefined();
    expect(registry.get('get_product_social_signals')).toBeUndefined();
    expect(registry.get('get_social_trends')).toBeUndefined();
    expect(registry.get('import_social_export')).toBeUndefined();
  });
});
