import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../src/i18n';
import { chooseOption } from '../../src/test-support/select';
import { KeywordsPage } from '../../src/routes/keywords';

const { useIpcQueryMock, invokeIpcMock } = vi.hoisted(() => ({
  useIpcQueryMock: vi.fn(),
  invokeIpcMock: vi.fn(),
}));
vi.mock('../../src/hooks/use-api-query', () => ({
  useApiQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));
vi.mock('../../src/lib/ipc', () => ({
  invokeIpc: (...args: unknown[]) => invokeIpcMock(...args),
  subscribeIpcEvent: vi.fn(() => () => {}),
}));
vi.mock('../../src/lib/api-client', async () => {
  const ipc = await import('../../src/lib/ipc');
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

const summary = {
  id: 'k1',
  term: 'linen tote',
  normalizedTerm: 'linen tote',
  marketId: 'US',
  snapshotCount: 1,
  resultCount: 2,
  productCount: 1,
  lastSeenAt: undefined,
  platforms: ['etsy'],
  latestObservedAt: '2026-12-01T00:00:00.000Z',
};

const detail = {
  keyword: {
    id: 'k1',
    term: 'linen tote',
    normalizedTerm: 'linen tote',
    marketId: 'US',
  },
  snapshots: [
    {
      id: 's1',
      keywordId: 'k1',
      platformId: 'etsy',
      queryText: 'linen tote query',
      observedAt: '2026-12-01T00:00:00.000Z',
      pageIndex: 0,
      evidenceId: 'ev-snapshot',
      createdAt: '2026-12-01T00:00:00.000Z',
      results: [
        {
          id: 'r2',
          snapshotId: 's1',
          position: 2,
          resultType: 'sponsored',
          platform: 'etsy',
          listingExternalId: 'listing-2',
          title: 'Sponsored tote',
          price: 25,
          currency: 'USD',
        },
        {
          id: 'r1',
          snapshotId: 's1',
          position: 1,
          resultType: 'organic',
          platform: 'etsy',
          listingExternalId: 'listing-1',
          title: 'Organic tote',
          price: 30,
          currency: 'USD',
          rating: 4.8,
          reviewCount: 120,
          evidenceId: 'ev-result',
        },
      ],
    },
  ],
  products: [
    {
      productId: 'p1',
      productName: 'Linen tote product',
      bestRank: 1,
      latestRank: 2,
      appearances: 3,
      sponsoredAppearances: 1,
      lastSeenAt: '2026-12-02T00:00:00.000Z',
      platforms: ['etsy'],
    },
  ],
  observations: [
    {
      id: 'o1',
      keywordId: 'k1',
      observedAt: '2026-12-01T00:00:00.000Z',
      searchVolume: 1200,
      sourceId: 'similarweb',
      evidenceId: 'ev-observation',
    },
  ],
  trendPoints: [
    {
      id: 't1',
      keywordId: 'k1',
      periodStart: '2026-11-01T00:00:00.000Z',
      periodEnd: '2026-11-30T00:00:00.000Z',
      value: 88.5,
      sourceId: 'trends-source',
    },
  ],
  estimates: [
    {
      id: 'e1',
      keywordId: 'k1',
      metric: 'search_volume',
      value: 1300,
      unit: 'per_month',
      periodStart: '2026-11-01T00:00:00.000Z',
      periodEnd: '2026-11-30T00:00:00.000Z',
      sourceId: 'imported-source',
      method: 'manual_import',
      confidence: 0.8,
      evidenceId: 'ev-estimate',
      createdAt: '2026-12-03T00:00:00.000Z',
    },
  ],
};

function queryResult<T>(data: T) {
  return { data, isLoading: false, error: null, refetch: vi.fn() };
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale="en">
        <KeywordsPage />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

beforeEach(() => {
  useIpcQueryMock.mockReset();
  invokeIpcMock.mockReset();
  useIpcQueryMock.mockImplementation((channel: string) => {
    if (channel === 'keywords.list') {
      return queryResult({ items: [summary], total: 1 });
    }
    if (channel === 'keywords.get') {
      return queryResult(detail);
    }
    return queryResult(undefined);
  });
});

describe('KeywordsPage', () => {
  it('shows the keyword table with unmeasured labels for missing metrics', () => {
    renderPage();

    expect(
      screen.getByRole('button', { name: 'Open keyword linen tote details' }),
    ).toBeInTheDocument();
    expect(screen.getAllByText('Not measured')).toHaveLength(2);
    expect(screen.getByText('US')).toBeInTheDocument();
    expect(screen.getByText('etsy')).toBeInTheDocument();
    expect(screen.queryByText('0')).not.toBeInTheDocument();
    expect(useIpcQueryMock).toHaveBeenCalledWith('keywords.list', {
      limit: 50,
      offset: 0,
    });
  });

  it('queries only defined filters and resets them', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.type(screen.getByLabelText('Search keywords'), 'linen');
    await user.type(screen.getByLabelText('Market'), 'US');
    await chooseOption(user, screen.getByLabelText('Platform'), 'Etsy');
    await user.click(screen.getByRole('button', { name: 'Search' }));

    await waitFor(() => {
      expect(useIpcQueryMock).toHaveBeenCalledWith('keywords.list', {
        limit: 50,
        offset: 0,
        query: 'linen',
        marketId: 'US',
        platformId: 'etsy',
      });
    });

    await user.click(screen.getByRole('button', { name: 'Reset' }));
    await waitFor(() => {
      expect(useIpcQueryMock).toHaveBeenCalledWith('keywords.list', {
        limit: 50,
        offset: 0,
      });
    });
  });

  it('opens the detail drawer with SERP snapshots, products and attributed metrics', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole('button', { name: 'Open keyword linen tote details' }));

    expect(useIpcQueryMock).toHaveBeenCalledWith(
      'keywords.get',
      { id: 'k1' },
      expect.objectContaining({ enabled: true }),
    );
    expect(screen.getByRole('heading', { name: 'SERP snapshots' })).toBeInTheDocument();
    expect(screen.getByText('linen tote query')).toBeInTheDocument();
    expect(screen.getByText('Organic')).toBeInTheDocument();
    expect(screen.getByText('Sponsored')).toBeInTheDocument();
    expect(screen.getByText('Organic tote')).toBeInTheDocument();
    expect(screen.getByText('30 USD')).toBeInTheDocument();
    expect(screen.getByText('4.8')).toBeInTheDocument();
    expect(screen.getByText('120')).toBeInTheDocument();

    const resultsTable = screen.getByRole('table', { name: 'Search results' });
    const rows = within(resultsTable).getAllByRole('row');
    expect(rows[1]).toHaveTextContent('Organic tote');
    expect(rows[2]).toHaveTextContent('Sponsored tote');

    expect(screen.getByText('Linen tote product')).toHaveAttribute('href', '#/products/p1');
    expect(screen.getAllByText('Best rank').length).toBeGreaterThan(0);
    expect(screen.getByText('1200')).toBeInTheDocument();
    expect(screen.getByText('similarweb')).toBeInTheDocument();
    expect(screen.getByText('88.5')).toBeInTheDocument();
    expect(screen.getByText('trends-source')).toBeInTheDocument();
    expect(screen.getByText('1300 per_month')).toBeInTheDocument();
    expect(screen.getByText('imported-source')).toBeInTheDocument();
    expect(screen.getByText('manual_import')).toBeInTheDocument();
    expect(screen.getByText('80%')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Every external metric is attributed to a source and method; estimates are not platform-official data.',
      ),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Evidence' }).length).toBeGreaterThan(0);

    const closeButtons = screen.getAllByRole('button', { name: 'Close' });
    await user.click(closeButtons[closeButtons.length - 1]!);
    await waitFor(() => {
      const calls = useIpcQueryMock.mock.calls.filter(([channel]) => channel === 'keywords.get');
      const lastCall = calls[calls.length - 1];
      expect(lastCall?.[1]).toEqual({ id: '' });
      expect(lastCall?.[2]).toEqual(expect.objectContaining({ enabled: false }));
    });
  });

  it('shows empty section copy for missing metrics in the detail drawer', async () => {
    const user = userEvent.setup();
    useIpcQueryMock.mockImplementation((channel: string) => {
      if (channel === 'keywords.list') {
        return queryResult({ items: [summary], total: 1 });
      }
      if (channel === 'keywords.get') {
        return queryResult({
          ...detail,
          snapshots: [],
          products: [],
          observations: [],
          trendPoints: [],
          estimates: [],
        });
      }
      return queryResult(undefined);
    });
    renderPage();

    await user.click(screen.getByRole('button', { name: 'Open keyword linen tote details' }));

    expect(screen.getByText('No SERP snapshots yet')).toBeInTheDocument();
    expect(screen.getByText('No observed products yet')).toBeInTheDocument();
    expect(screen.getByText('No metric observations yet')).toBeInTheDocument();
    expect(screen.getByText('No trend points yet')).toBeInTheDocument();
    expect(screen.getByText('No metric estimates yet')).toBeInTheDocument();
  });

  it('validates and submits the metric import dialog', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockResolvedValue({
      inserted: 1,
      updated: 2,
      unchanged: 0,
      skipped: 3,
      warnings: ['row 2 skipped: invalid metric'],
    });
    renderPage();

    await user.click(screen.getByRole('button', { name: 'Import metrics' }));
    const dialog = await screen.findByRole('dialog');

    await user.click(within(dialog).getByRole('button', { name: 'Import' }));
    expect(await within(dialog).findByText('Enter the import content.')).toBeInTheDocument();
    expect(invokeIpcMock).not.toHaveBeenCalled();

    await chooseOption(user, within(dialog).getByLabelText('Format'), 'CSV');
    await user.type(
      within(dialog).getByLabelText('Content'),
      'term,metric,value\nlinen tote,search_volume,1200',
    );
    await user.type(within(dialog).getByLabelText('Source ID'), 'manual.source');
    await user.type(within(dialog).getByLabelText('Source method'), 'manual_upload');
    await user.type(
      within(dialog).getByLabelText('Source URL (optional)'),
      'https://example.com/data',
    );

    await user.click(within(dialog).getByRole('button', { name: 'Import' }));

    await waitFor(() => {
      expect(invokeIpcMock).toHaveBeenCalledWith('keywords.importMetrics', {
        format: 'csv',
        content: 'term,metric,value\nlinen tote,search_volume,1200',
        source: {
          id: 'manual.source',
          method: 'manual_upload',
          url: 'https://example.com/data',
        },
      });
    });

    expect(await within(dialog).findByText('Import result')).toBeInTheDocument();
    expect(
      within(dialog).getByText('Inserted 1 · Updated 2 · Unchanged 0 · Skipped 3'),
    ).toBeInTheDocument();
    expect(within(dialog).getByText('row 2 skipped: invalid metric')).toBeInTheDocument();
  });
});
