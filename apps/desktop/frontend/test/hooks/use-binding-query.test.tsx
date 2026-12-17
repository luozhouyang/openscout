import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useBindingQuery } from '../../src/hooks/use-binding-query';

const LISTINGS: { items: unknown[]; total: number } = { items: [], total: 0 };

function createClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });
}

function createWrapper(client: QueryClient) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

describe('useBindingQuery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('calls the supplied binding function and caches by query key', async () => {
    const listListings = vi.fn(async (_input: { limit: number }) => LISTINGS);
    const client = createClient();

    const { result } = renderHook(
      () => useBindingQuery(['listings', 'list', { limit: 10 }], () => listListings({ limit: 10 })),
      { wrapper: createWrapper(client) },
    );

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(listListings).toHaveBeenCalledWith({ limit: 10 });
    expect(result.current.data).toEqual(LISTINGS);
    expect(
      client
        .getQueryCache()
        .getAll()
        .map((query) => query.queryKey),
    ).toEqual([['listings', 'list', { limit: 10 }]]);
  });

  it('reuses cached data for the same key', async () => {
    const listListings = vi.fn().mockResolvedValue(LISTINGS);
    const client = createClient();
    const wrapper = createWrapper(client);

    const first = renderHook(
      () =>
        useBindingQuery(['listings', 'list', { limit: 10 }], () => listListings({ limit: 10 }), {
          staleTime: Infinity,
        }),
      { wrapper },
    );
    await waitFor(() => expect(first.result.current.isSuccess).toBe(true));

    const second = renderHook(
      () =>
        useBindingQuery(['listings', 'list', { limit: 10 }], () => listListings({ limit: 10 }), {
          staleTime: Infinity,
        }),
      { wrapper },
    );
    expect(second.result.current.data).toEqual(LISTINGS);
    expect(listListings).toHaveBeenCalledTimes(1);
  });

  it('refreshes a cached query after invalidation', async () => {
    const listListings = vi
      .fn<(input: { limit: number }) => Promise<typeof LISTINGS>>()
      .mockResolvedValueOnce(LISTINGS)
      .mockResolvedValueOnce({ ...LISTINGS, total: 1 });
    const client = createClient();

    const { result } = renderHook(
      () =>
        useBindingQuery(['listings', 'list', { limit: 10 }], () => listListings({ limit: 10 }), {
          staleTime: Infinity,
        }),
      { wrapper: createWrapper(client) },
    );
    await waitFor(() => expect(result.current.data?.total).toBe(0));

    await client.invalidateQueries({ queryKey: ['listings', 'list'] });
    await waitFor(() => expect(result.current.data?.total).toBe(1));
    expect(listListings).toHaveBeenCalledTimes(2);
  });
});
