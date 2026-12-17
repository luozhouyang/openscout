import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useApiQuery } from '../../src/hooks/use-api-query';
import { invalidateApiOperation, invalidateApiResource } from '../../src/lib/api-query';

const mocks = vi.hoisted(() => ({
  listListings: vi.fn(),
}));

vi.mock('../../src/lib/api-client', () => ({
  apiClient: {
    listings: {
      list: mocks.listListings,
    },
  },
}));

const LISTINGS = {
  items: [],
  total: 0,
};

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

describe('useApiQuery', () => {
  beforeEach(() => {
    mocks.listListings.mockReset();
  });

  it('maps the operation name to the api-client resource method and caches by input', async () => {
    mocks.listListings.mockResolvedValue(LISTINGS);
    const client = createClient();

    const { result } = renderHook(() => useApiQuery('listings.list', { limit: 10 }), {
      wrapper: createWrapper(client),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mocks.listListings).toHaveBeenCalledWith({ limit: 10 });
    expect(result.current.data).toEqual(LISTINGS);
    expect(
      client
        .getQueryCache()
        .getAll()
        .map((query) => query.queryKey),
    ).toEqual([['api', 'listings', 'list', { limit: 10 }]]);
  });

  it('reuses cached data for the same key', async () => {
    mocks.listListings.mockResolvedValue(LISTINGS);
    const client = createClient();
    const wrapper = createWrapper(client);

    const first = renderHook(
      () => useApiQuery('listings.list', { limit: 10 }, { staleTime: Infinity }),
      { wrapper },
    );
    await waitFor(() => expect(first.result.current.isSuccess).toBe(true));

    const second = renderHook(
      () => useApiQuery('listings.list', { limit: 10 }, { staleTime: Infinity }),
      { wrapper },
    );
    expect(second.result.current.data).toEqual(LISTINGS);
    expect(mocks.listListings).toHaveBeenCalledTimes(1);
  });

  it('refreshes a cached query after invalidation', async () => {
    mocks.listListings
      .mockResolvedValueOnce(LISTINGS)
      .mockResolvedValueOnce({ ...LISTINGS, total: 1 });
    const client = createClient();

    const { result } = renderHook(
      () => useApiQuery('listings.list', { limit: 10 }, { staleTime: Infinity }),
      { wrapper: createWrapper(client) },
    );
    await waitFor(() => expect(result.current.data?.total).toBe(0));

    await invalidateApiOperation(client, 'listings.list');
    await waitFor(() => expect(result.current.data?.total).toBe(1));
    expect(mocks.listListings).toHaveBeenCalledTimes(2);
  });

  it('builds nested keys for resource invalidation', async () => {
    const client = createClient();
    const invalidateSpy = vi.spyOn(client, 'invalidateQueries').mockResolvedValue();

    await invalidateApiResource(client, 'listings');

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['api', 'listings'] });
  });
});
