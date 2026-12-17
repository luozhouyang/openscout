import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { NichesTab } from '../../../src/routes/discovery/niches';

const { useIpcQueryMock, invokeIpcMock, refetchMock } = vi.hoisted(() => ({
  useIpcQueryMock: vi.fn(),
  invokeIpcMock: vi.fn(),
  refetchMock: vi.fn(),
}));
vi.mock('../../../src/hooks/use-api-query', () => ({
  useApiQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));
vi.mock('../../../src/lib/ipc', () => ({
  invokeIpc: (...args: unknown[]) => invokeIpcMock(...args),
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

beforeEach(() => {
  useIpcQueryMock.mockReset();
  invokeIpcMock.mockReset();
  refetchMock.mockReset();
  window.location.hash = '#/discovery/niches';
});

it('shows persisted niches and refreshes after a manual run with no keyword', async () => {
  useIpcQueryMock.mockImplementation((channel: unknown) => {
    if (channel === 'platforms.list') {
      return { data: [], isLoading: false, error: null, refetch: refetchMock };
    }
    if (channel === 'discovery.getLastRun') {
      return {
        data: {
          runId: 'run-1',
          discoveredAt: '2026-12-15T00:00:00.000Z',
          scope: { listingCount: 4, evidenceCoverage: 1, localCorpusOnly: true },
          warnings: ['local_corpus_only'],
          stats: { listingsScanned: 4, listingsWithEvidence: 4, clusters: 1, productLinksAdded: 2 },
          nicheIds: ['niche-1'],
        },
        isLoading: false,
        error: null,
        refetch: refetchMock,
      };
    }
    return {
      data: [
        {
          id: 'niche-1',
          name: 'botanical wall art',
          keywords: ['botanical', 'wall art'],
          productCount: 2,
          keywordCount: 2,
          listingCount: 4,
          opportunityCount: 1,
          confidence: 0.7,
          createdAt: '2026-12-01T00:00:00.000Z',
        },
      ],
      isLoading: false,
      error: null,
      refetch: refetchMock,
    };
  });
  invokeIpcMock.mockResolvedValue({
    runId: 'run-1',
    discoveredAt: '2026-12-15T00:00:00.000Z',
    scope: { listingCount: 4, evidenceCoverage: 1, localCorpusOnly: true },
    niches: [],
    warnings: ['local_corpus_only'],
    stats: { listingsScanned: 4, listingsWithEvidence: 4, clusters: 0, productLinksAdded: 0 },
  });
  const user = userEvent.setup();

  render(
    <I18nProvider initialLocale="en">
      <NichesTab />
    </I18nProvider>,
  );

  expect(screen.getByText('botanical wall art')).toBeInTheDocument();
  expect(screen.getByText(/Trend: Unknown/i)).toBeInTheDocument();
  const viewLink = screen.getByRole('link', { name: /View opportunities/i });
  expect(viewLink).toHaveAttribute('href', '#/discovery/opportunities?nicheId=niche-1');
  await user.click(screen.getByRole('button', { name: 'Run discovery' }));
  await waitFor(() => expect(invokeIpcMock).toHaveBeenCalled());
  await waitFor(() => expect(refetchMock).toHaveBeenCalled());
});

it('shows an empty state with an action instead of the old placeholder', () => {
  useIpcQueryMock.mockImplementation((channel: unknown) => ({
    data: channel === 'discovery.getLastRun' || channel === 'platforms.list' ? null : [],
    isLoading: false,
    error: null,
    refetch: refetchMock,
  }));
  render(
    <I18nProvider initialLocale="en">
      <NichesTab />
    </I18nProvider>,
  );
  expect(screen.getByText(/No discovery results yet/i)).toBeInTheDocument();
  expect(screen.queryByText(/not connected/i)).not.toBeInTheDocument();
  expect(screen.getAllByRole('button', { name: 'Run discovery' })).toHaveLength(2);
});

it('redacts a niche loading error before rendering it', () => {
  useIpcQueryMock.mockImplementation((channel: unknown) => {
    if (channel === 'platforms.list') {
      return { data: [], isLoading: false, error: null, refetch: refetchMock };
    }
    if (channel === 'discovery.getLastRun') {
      return { data: null, isLoading: false, error: null, refetch: refetchMock };
    }
    return {
      data: undefined,
      isLoading: false,
      error: new Error('cannot open /Users/secret/store.sqlite'),
      refetch: refetchMock,
    };
  });
  render(
    <I18nProvider initialLocale="en">
      <NichesTab />
    </I18nProvider>,
  );
  expect(screen.getByText('Could not load niches')).toBeInTheDocument();
  expect(screen.queryByText(/secret/)).not.toBeInTheDocument();
});
