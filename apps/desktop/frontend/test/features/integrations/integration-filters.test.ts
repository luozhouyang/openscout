import type { IntegrationConnection, IntegrationProvider } from '@openscout/contracts';
import { describe, expect, it } from 'vitest';

import {
  EMPTY_CATALOG_FILTERS,
  filterProviders,
  providerConnectionCount,
  toggleFilterValue,
} from '../../../src/features/integrations/integration-filters';

const provider = (
  id: string,
  categories: string[],
  model: 'free' | 'freemium' | 'paid',
): IntegrationProvider => ({
  id,
  name: `${id} API`,
  vendor: 'Vendor',
  description: 'desc',
  icon: '',
  websiteUrl: '',
  docsUrl: '',
  categories,
  capabilities: [],
  pricing: { model, label: model, detail: '' },
  auth: { type: 'api_key', fields: [] },
  status: 'stable',
  catalogVersion: 1,
});
const connection = (id: string, providerId: string): IntegrationConnection => ({
  id,
  providerId,
  label: id,
  enabled: true,
  cacheEnabled: true,
  config: {},
  hasApiKey: true,
  lastError: '',
  createdAt: '2026-12-18T00:00:00Z',
  updatedAt: '2026-12-18T00:00:00Z',
});

const providers = [
  provider('anyapi', ['social', 'ecommerce'], 'freemium'),
  provider('freeapi', ['ecommerce'], 'free'),
];
const connections = [connection('int_1', 'anyapi')];

describe('integration filters', () => {
  it('filters search/category/pricing/status with OR categories', () => {
    expect(
      filterProviders(providers, connections, { ...EMPTY_CATALOG_FILTERS, search: 'anyapi' }),
    ).toHaveLength(1);
    expect(
      filterProviders(providers, connections, {
        ...EMPTY_CATALOG_FILTERS,
        categories: ['social'],
      })[0]?.id,
    ).toBe('anyapi');
    expect(
      filterProviders(providers, connections, {
        ...EMPTY_CATALOG_FILTERS,
        pricingModels: ['free'],
      })[0]?.id,
    ).toBe('freeapi');
    expect(
      filterProviders(providers, connections, {
        ...EMPTY_CATALOG_FILTERS,
        connectionStatus: 'connected',
      })[0]?.id,
    ).toBe('anyapi');
    expect(
      filterProviders(providers, connections, {
        ...EMPTY_CATALOG_FILTERS,
        connectionStatus: 'disconnected',
      })[0]?.id,
    ).toBe('freeapi');
  });
  it('toggles values and counts connections', () => {
    expect(toggleFilterValue(['a'], 'b')).toEqual(['a', 'b']);
    expect(toggleFilterValue(['a'], 'a')).toEqual([]);
    expect(providerConnectionCount('anyapi', connections)).toBe(1);
  });
});
