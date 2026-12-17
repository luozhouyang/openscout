import { useQuery, type UseQueryOptions, type UseQueryResult } from '@tanstack/react-query';

export type BindingQueryOptions<TData> = Omit<
  UseQueryOptions<TData, Error, TData, readonly unknown[]>,
  'queryKey' | 'queryFn'
>;

/**
 * Thin TanStack Query wrapper for direct Wails binding calls. Query keys are
 * explicit arrays owned by the calling feature; data types are inferred from
 * the generated binding method's return type.
 */
export function useBindingQuery<TData>(
  queryKey: readonly unknown[],
  queryFn: () => Promise<TData>,
  options?: BindingQueryOptions<TData>,
): UseQueryResult<TData, Error> {
  return useQuery<TData, Error, TData, readonly unknown[]>({
    ...options,
    queryKey,
    queryFn,
  });
}
