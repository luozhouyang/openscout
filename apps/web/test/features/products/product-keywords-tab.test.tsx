import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { ProductKeywordsTab } from '../../../src/features/products/product-keywords-tab';

const { useIpcQueryMock, invokeIpcMock } = vi.hoisted(() => ({
  useIpcQueryMock: vi.fn(),
  invokeIpcMock: vi.fn(),
}));
vi.mock('../../../src/hooks/use-api-query', () => ({
  useApiQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));
vi.mock('../../../src/lib/ipc', () => ({
  invokeIpc: (...args: unknown[]) => invokeIpcMock(...args),
  subscribeIpcEvent: vi.fn(() => () => {}),
}));
vi.mock('../../../src/lib/api-client', async () => {
  const ipc = await import('../../../src/lib/ipc');
  const invoke = (ipc as { invokeIpc?: (channel: string, ...args: unknown[]) => unknown })
    .invokeIpc;
  const createProxy = (path: string[] = []): unknown =>
    new Proxy(() => undefined, {
      get(_target, property) {
        if (typeof property !== 'string' || property === 'then') return undefined;
        return createProxy([...path, property]);
      },
      apply(_target, _thisArg, args: unknown[]) {
        return invoke?.(path.join('.'), ...args);
      },
    });
  return { apiClient: createProxy() };
});

const result = {
  productId: 'p1',
  keywords: [
    {
      keywordId: 'k1',
      term: 'linen tote',
      marketId: 'US',
      origin: 'manual',
      status: 'confirmed',
      sourceKind: 'search_query',
      confidence: 0.9,
      latestSearchVolume: 1200,
    },
    {
      keywordId: 'k2',
      term: 'canvas tote',
      origin: 'derived',
      status: 'proposed',
      sourceKind: 'title_extract',
      latestEstimate: {
        id: 'e1',
        keywordId: 'k2',
        metric: 'search_volume',
        value: 500,
        unit: 'per_month',
        sourceId: 'imported-source',
        method: 'manual_import',
        createdAt: '2026-12-01T00:00:00.000Z',
      },
    },
    {
      keywordId: 'k3',
      term: 'ignored term',
      status: 'ignored',
      sourceKind: 'description_extract',
    },
    {
      keywordId: 'k5',
      term: 'category term',
      status: 'confirmed',
      sourceKind: 'category_extract',
    },
    {
      keywordId: 'k4',
      term: 'serp linked term',
      status: 'proposed',
      sourceKind: 'serp_observed',
    },
  ],
  observed: [
    {
      keywordId: 'ko1',
      term: 'observed keyword',
      marketId: 'US',
      bestRank: 2,
      latestRank: 5,
      appearances: 4,
      sponsoredAppearances: 1,
      lastSeenAt: '2026-12-02T00:00:00.000Z',
      platforms: ['etsy', 'amazon'],
      latestEvidenceId: 'ev-observer',
    },
  ],
};

function queryResult<T>(data: T, refetch = vi.fn()) {
  return { data, isLoading: false, error: null, refetch };
}

function renderTab(refetch = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidateSpy = vi.spyOn(client, 'invalidateQueries').mockResolvedValue();
  useIpcQueryMock.mockImplementation((channel: string) =>
    channel === 'keywords.getProductKeywords'
      ? queryResult(result, refetch)
      : queryResult(undefined),
  );
  render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale="en">
        <ProductKeywordsTab productId="p1" />
      </I18nProvider>
    </QueryClientProvider>,
  );
  return { invalidateSpy, refetch };
}

beforeEach(() => {
  useIpcQueryMock.mockReset();
  invokeIpcMock.mockReset();
});

describe('ProductKeywordsTab', () => {
  it('groups linked keywords by source kind and shows unmeasured metrics honestly', () => {
    renderTab();

    const searchSection = screen.getByText('Source search terms').closest('section');
    if (searchSection === null) throw new Error('search section not found');
    expect(within(searchSection).getByText('linen tote')).toBeInTheDocument();
    expect(within(searchSection).getByText('Confirmed')).toBeInTheDocument();
    expect(within(searchSection).getByText('Confidence: 90%')).toBeInTheDocument();
    expect(within(searchSection).getByText('Latest search volume: 1200')).toBeInTheDocument();
    expect(within(searchSection).getByText('Latest trend index: Not measured')).toBeInTheDocument();
    expect(within(searchSection).getByText('Latest estimate: Not measured')).toBeInTheDocument();
    expect(
      within(searchSection).queryByRole('button', { name: 'Confirm' }),
    ).not.toBeInTheDocument();
    expect(within(searchSection).queryByRole('button', { name: 'Ignore' })).not.toBeInTheDocument();

    const extractedSection = screen.getByText('Extracted candidates').closest('section');
    if (extractedSection === null) throw new Error('extracted section not found');
    expect(within(extractedSection).getByText('canvas tote')).toBeInTheDocument();
    expect(within(extractedSection).getByText('Proposed')).toBeInTheDocument();
    const canvasRow = within(extractedSection).getByText('canvas tote').closest('li');
    if (canvasRow === null) throw new Error('canvas row not found');
    expect(within(canvasRow).getByText('Latest search volume: Not measured')).toBeInTheDocument();
    expect(within(canvasRow).getByText('Latest trend index: Not measured')).toBeInTheDocument();
    expect(within(canvasRow).getByText('Latest estimate: 500 per_month')).toBeInTheDocument();
    expect(within(canvasRow).getByText('Source imported-source')).toBeInTheDocument();
    expect(within(canvasRow).getByText('Method manual_import')).toBeInTheDocument();
    expect(within(canvasRow).getByText('Estimate, not platform-official data')).toBeInTheDocument();
    expect(within(extractedSection).getByText('ignored term')).toBeInTheDocument();
    expect(within(extractedSection).getByText('Ignored')).toBeInTheDocument();
    expect(within(extractedSection).getByText('category term')).toBeInTheDocument();
    expect(
      within(extractedSection).queryByRole('button', { name: 'Confirm keyword ignored term' }),
    ).not.toBeInTheDocument();

    const rankedSection = screen.getByText('Ranked keywords').closest('section');
    if (rankedSection === null) throw new Error('ranked section not found');
    expect(within(rankedSection).getByText('observed keyword')).toBeInTheDocument();
    expect(within(rankedSection).getByText('Best rank: 2')).toBeInTheDocument();
    expect(within(rankedSection).getByText('Latest rank: 5')).toBeInTheDocument();
    expect(within(rankedSection).getByText('Appearances: 4')).toBeInTheDocument();
    expect(within(rankedSection).getByText('Sponsored appearances: 1')).toBeInTheDocument();
    expect(within(rankedSection).getByText('Platforms: etsy, amazon')).toBeInTheDocument();
    expect(within(rankedSection).getByRole('button', { name: 'Evidence' })).toBeInTheDocument();
    expect(within(rankedSection).getByText('serp linked term')).toBeInTheDocument();
  });

  it('confirms and ignores proposed keywords and invalidates queries', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockResolvedValue([]);
    const { invalidateSpy, refetch } = renderTab();

    await user.click(screen.getByRole('button', { name: 'Confirm keyword canvas tote' }));
    expect(invokeIpcMock).toHaveBeenCalledWith('products.updateKeywords', {
      productId: 'p1',
      confirm: ['k2'],
    });
    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ['api', 'keywords', 'getProductKeywords'],
      });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['api', 'products', 'get'] });
      expect(refetch).toHaveBeenCalled();
    });

    await user.click(screen.getByRole('button', { name: 'Ignore keyword serp linked term' }));
    expect(invokeIpcMock).toHaveBeenCalledWith('products.updateKeywords', {
      productId: 'p1',
      ignore: ['k4'],
    });
  });

  it('extracts candidate keywords and invalidates the keyword query', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockResolvedValue(result);
    const { invalidateSpy, refetch } = renderTab();

    await user.click(screen.getByRole('button', { name: 'Extract candidate keywords' }));

    expect(invokeIpcMock).toHaveBeenCalledWith('keywords.extractProductKeywords', {
      productId: 'p1',
    });
    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ['api', 'keywords', 'getProductKeywords'],
      });
      expect(refetch).toHaveBeenCalled();
    });
  });

  it('surfaces extraction and mutation errors', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockRejectedValue(new Error('extract failed'));
    renderTab();

    await user.click(screen.getByRole('button', { name: 'Extract candidate keywords' }));
    expect(await screen.findByText('Could not extract candidate keywords')).toBeInTheDocument();
    expect(screen.getByText('extract failed')).toBeInTheDocument();

    invokeIpcMock.mockRejectedValue(new Error('ignore failed'));
    await user.click(screen.getByRole('button', { name: 'Ignore keyword canvas tote' }));
    expect(await screen.findByText('Could not update keywords')).toBeInTheDocument();
    expect(screen.getByText('ignore failed')).toBeInTheDocument();
  });

  it('shows an honest empty state', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    useIpcQueryMock.mockImplementation(() =>
      queryResult({ productId: 'p1', keywords: [], observed: [] }),
    );
    render(
      <QueryClientProvider client={client}>
        <I18nProvider initialLocale="en">
          <ProductKeywordsTab productId="p1" />
        </I18nProvider>
      </QueryClientProvider>,
    );
    expect(screen.getByText('No keywords yet')).toBeInTheDocument();
  });
});
