import { describe, expect, it } from 'vitest';

import {
  IntegrationCacheStatsSchema,
  IntegrationCatalogSchema,
  IntegrationConnectionSchema,
  IntegrationSaveConnectionInputSchema,
} from './integration.ts';

const provider = {
  id: 'anyapi',
  name: 'AnyAPI',
  vendor: 'AnyAPI',
  description: 'gateway',
  icon: 'anyapi',
  websiteUrl: 'https://getanyapi.com/catalog',
  docsUrl: 'https://getanyapi.com/docs',
  categories: ['social', 'ecommerce'],
  capabilities: [{ id: 'anyapi.social', name: 'Social', categoryId: 'social' }],
  pricing: { model: 'freemium', label: 'Free trial + pay per use', detail: 'detail' },
  auth: {
    type: 'api_key',
    fields: [
      {
        key: 'apiKey',
        label: 'API Key',
        placeholder: 'aa_live_...',
        hint: 'hint',
        required: true,
        secret: true,
      },
    ],
  },
  status: 'stable',
  catalogVersion: 1,
};

describe('integration contracts', () => {
  it('parses a valid catalog and connection', () => {
    const catalog = IntegrationCatalogSchema.parse({
      providers: [provider],
      categories: ['social', 'ecommerce'],
      connectedCounts: { anyapi: 1 },
    });
    expect(catalog.providers[0]?.id).toBe('anyapi');
    const connection = IntegrationConnectionSchema.parse({
      id: 'int_1',
      providerId: 'anyapi',
      label: 'Main',
      enabled: true,
      cacheEnabled: true,
      config: {},
      hasApiKey: true,
      lastTestedAt: null,
      lastTestOk: null,
      lastLatencyMs: null,
      lastError: '',
      createdAt: '2026-12-18T00:00:00Z',
      updatedAt: '2026-12-18T00:00:00Z',
    });
    expect(connection.hasApiKey).toBe(true);
  });

  it('rejects invalid pricing model and accepts API key save payload', () => {
    expect(() =>
      IntegrationCatalogSchema.parse({
        providers: [{ ...provider, pricing: { ...provider.pricing, model: 'unknown' } }],
        categories: ['social'],
        connectedCounts: {},
      }),
    ).toThrow();
    const input = IntegrationSaveConnectionInputSchema.parse({
      providerId: 'anyapi',
      label: 'Main',
      apiKey: 'aa_live_secret',
    });
    expect(input.providerId).toBe('anyapi');
    const credentials = IntegrationSaveConnectionInputSchema.parse({
      providerId: 'amazon_sp',
      label: 'Amazon',
      credentials: { clientId: 'client-1', clientSecret: 'secret-1' },
    });
    expect(credentials.credentials?.clientId).toBe('client-1');
  });

  it('parses cache stats', () => {
    const stats = IntegrationCacheStatsSchema.parse({
      entries: 2,
      totalBytes: 128,
      hits: 3,
      savedUsd: 0.01,
      lastHitAt: '2026-12-18T00:00:00Z',
    });
    expect(stats.entries).toBe(2);
  });
});
