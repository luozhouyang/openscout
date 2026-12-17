import type { InvalidateQueryFilters, QueryClient } from '@tanstack/react-query';
import type { ApiOperations } from '@openscout/api-schema';

export type ApiResource = keyof ApiOperations;

/**
 * Shared query-key shape for api-client resources.
 * Keys are nested by operation segment so cache invalidation can target a
 * whole resource, a single operation, or one operation + input.
 */
export const apiQueryKeys = {
  all: ['api'] as const,
  resource: (resource: ApiResource) => ['api', resource] as const,
  operationPrefix: (operation: string) => ['api', ...operation.split('.')] as const,
  operation: (operation: string, input?: unknown) =>
    ['api', ...operation.split('.'), input] as const,
};

type InvalidateFilters = Omit<InvalidateQueryFilters, 'queryKey'>;

/** Invalidates every cached query under one api-client resource namespace. */
export function invalidateApiResource(
  queryClient: QueryClient,
  resource: ApiResource,
  filters?: InvalidateFilters,
): Promise<void> {
  return queryClient.invalidateQueries({
    ...filters,
    queryKey: apiQueryKeys.resource(resource),
  });
}

/** Invalidates every cached query for one operation, across all inputs. */
export function invalidateApiOperation(
  queryClient: QueryClient,
  operation: string,
  filters?: InvalidateFilters,
): Promise<void> {
  return queryClient.invalidateQueries({
    ...filters,
    queryKey: apiQueryKeys.operationPrefix(operation),
  });
}
