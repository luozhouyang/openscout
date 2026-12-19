import type {
  IntegrationConnection,
  IntegrationProvider,
} from '@openscout/contracts';

export type ConnectionStatusFilter = 'all' | 'connected' | 'disconnected';

export interface IntegrationFilters {
  search: string;
  categories: string[];
  pricingModels: string[];
  connectionStatus: ConnectionStatusFilter;
}

export const EMPTY_CATALOG_FILTERS: IntegrationFilters = {
  search: '',
  categories: [],
  pricingModels: [],
  connectionStatus: 'all',
};

export function toggleFilterValue(values: readonly string[], value: string): string[] {
  return values.includes(value)
    ? values.filter((item) => item !== value)
    : [...values, value];
}

export function providerConnectionCount(
  providerId: string,
  connections: readonly IntegrationConnection[],
): number {
  return connections.filter((connection) => connection.providerId === providerId).length;
}

export function filterProviders(
  providers: readonly IntegrationProvider[],
  connections: readonly IntegrationConnection[],
  filters: IntegrationFilters,
): IntegrationProvider[] {
  const query = filters.search.trim().toLowerCase();
  return providers.filter((provider) => {
    const connected = providerConnectionCount(provider.id, connections);
    if (filters.connectionStatus === 'connected' && connected === 0) return false;
    if (filters.connectionStatus === 'disconnected' && connected > 0) return false;
    if (
      filters.pricingModels.length > 0 &&
      !filters.pricingModels.includes(provider.pricing.model)
    ) {
      return false;
    }
    if (
      filters.categories.length > 0 &&
      !filters.categories.some((category) => provider.categories.includes(category))
    ) {
      return false;
    }
    if (query !== '') {
      const haystack = [
        provider.name,
        provider.vendor,
        provider.description,
        ...provider.categories,
        ...provider.capabilities.map((capability) => capability.name),
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });
}

export function hasActiveFilters(filters: IntegrationFilters): boolean {
  return (
    filters.search.trim() !== '' ||
    filters.categories.length > 0 ||
    filters.pricingModels.length > 0 ||
    filters.connectionStatus !== 'all'
  );
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatSavedUsd(value: number): string {
  return `$${value.toFixed(4)}`;
}
