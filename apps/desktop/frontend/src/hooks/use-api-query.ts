import { useQuery, type UseQueryOptions, type UseQueryResult } from '@tanstack/react-query';
import type { ApiOperations } from '@openscout/api-schema';

import { apiQueryKeys } from '../lib/api-query';
import { apiClient } from '../lib/api-client';

type UnionToIntersection<Union> = (Union extends unknown ? (value: Union) => void : never) extends (
  value: infer Intersection,
) => void
  ? Intersection
  : never;

type OperationMapShape<T, Prefix extends string = ''> = {
  [K in keyof T & string]: T[K] extends (...args: never[]) => unknown
    ? { [P in Prefix extends '' ? K : `${Prefix}.${K}`]: T[K] }
    : OperationMapShape<T[K], Prefix extends '' ? K : `${Prefix}.${K}`>;
}[keyof T & string];

type OperationMap = UnionToIntersection<OperationMapShape<ApiOperations>>;

type OperationName = keyof OperationMap;

type OperationMethod<K extends OperationName> = OperationMap[K] extends (
  ...args: never[]
) => unknown
  ? OperationMap[K]
  : never;

type OperationInput<K extends OperationName> = Parameters<OperationMethod<K>>[0];

type OperationOutput<K extends OperationName> = Awaited<ReturnType<OperationMethod<K>>>;

type QueryOptions<TData> = Omit<
  UseQueryOptions<TData, Error, TData, readonly unknown[]>,
  'queryKey' | 'queryFn'
>;

function resolveOperation(operation: string): ((input?: unknown) => Promise<unknown>) | undefined {
  const parts = operation.split('.');
  let target: unknown = apiClient;
  const isLookup = (value: unknown): value is Record<string, unknown> =>
    (typeof value === 'object' || typeof value === 'function') && value !== null;
  for (const part of parts.slice(0, -1)) {
    if (!isLookup(target)) return undefined;
    target = target[part];
  }
  if (!isLookup(target)) return undefined;
  const method = (target as Record<string, unknown>)[parts[parts.length - 1] ?? ''];
  if (typeof method !== 'function') return undefined;
  return (input) => (method as (value?: unknown) => Promise<unknown>)(input);
}

/**
 * Typed TanStack Query wrapper for api-client resource operations.
 *
 * The operation name maps to the matching api-client resource method, and the
 * query key includes both the operation name and its input for caching.
 */
export function useApiQuery<K extends OperationName>(
  operation: K,
  input?: OperationInput<K>,
  options?: QueryOptions<OperationOutput<K>>,
): UseQueryResult<OperationOutput<K>, Error> {
  return useQuery<OperationOutput<K>, Error, OperationOutput<K>, readonly unknown[]>({
    ...options,
    queryKey: apiQueryKeys.operation(operation, input),
    queryFn: () => {
      const call = resolveOperation(operation);
      if (call === undefined) {
        return Promise.reject(new Error(`Unknown API operation: ${operation}`));
      }
      return call(input) as Promise<OperationOutput<K>>;
    },
  });
}
