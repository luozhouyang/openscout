import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { RunDiscoveryPanel } from '../../../src/features/discovery/run-discovery-panel';

const { invokeIpcMock, useIpcQueryMock } = vi.hoisted(() => ({
  invokeIpcMock: vi.fn(),
  useIpcQueryMock: vi.fn(),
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

vi.mock('../../../src/hooks/use-api-query', () => ({
  useApiQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

const PLATFORMS = [
  { id: 'etsy', displayName: 'Etsy', enabled: true },
  { id: 'amazon', displayName: 'Amazon', enabled: true },
  { id: 'temu', displayName: 'Temu', enabled: false },
];

beforeEach(() => {
  invokeIpcMock.mockReset();
  useIpcQueryMock.mockReset();
  useIpcQueryMock.mockImplementation((channel: unknown) => {
    if (channel === 'platforms.list') {
      return { data: PLATFORMS, isLoading: false, error: null, refetch: vi.fn() };
    }
    return { data: undefined, isLoading: false, error: null, refetch: vi.fn() };
  });
});

describe('RunDiscoveryPanel', () => {
  it('runs local discovery with optional query and shows stats, warnings and niche names', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockResolvedValue({
      runId: 'run-1',
      discoveredAt: '2026-12-15T00:00:00.000Z',
      scope: { listingCount: 2, evidenceCoverage: 1, localCorpusOnly: true },
      niches: [
        {
          id: 'niche-1',
          name: 'ceramic mug',
          keywords: ['ceramic', 'mug'],
          listingIds: ['l1', 'l2'],
          productIds: ['p1'],
          trendDirection: 'unknown',
          opportunityHypothesis: 'candidate',
          confidence: 0.6,
          evidenceIds: ['ev-1'],
          opportunityId: 'opportunity-1',
          scoreStatus: 'insufficient_data',
          missingData: ['growth', 'competition', 'profitability', 'entryFeasibility'],
        },
      ],
      warnings: ['local_corpus_only', 'keyword_and_trend_observations_missing'],
      stats: { listingsScanned: 2, listingsWithEvidence: 2, clusters: 1, productLinksAdded: 1 },
    });
    const onCompleted = vi.fn();

    render(
      <I18nProvider initialLocale="en">
        <RunDiscoveryPanel onCompleted={onCompleted} />
      </I18nProvider>,
    );

    await user.type(screen.getByLabelText(/Keyword/i), 'mug');
    await user.click(screen.getByRole('button', { name: 'Run discovery' }));

    await waitFor(() => {
      expect(invokeIpcMock).toHaveBeenCalledWith('discovery.discoverNiches', {
        query: 'mug',
        minClusterSize: 2,
        similarityThreshold: 0.35,
      });
    });
    expect(onCompleted).toHaveBeenCalled();
    expect(await screen.findByText(/ceramic mug/)).toBeInTheDocument();
    expect(screen.getByText(/2 listings scanned/i)).toBeInTheDocument();
    expect(screen.getByText(/1 product link\(s\) added/i)).toBeInTheDocument();
    expect(screen.getByText(/keyword.*trend observations/i)).toBeInTheDocument();
  });

  it('allows running with no query and renders a redacted error', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockRejectedValueOnce(new Error('database locked at /Users/secret/path'));
    render(
      <I18nProvider initialLocale="en">
        <RunDiscoveryPanel />
      </I18nProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'Run discovery' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByText(/secret\/path/)).not.toBeInTheDocument();
  });

  it('lists enabled platforms from the platform catalogue and explains local keyword filtering', async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider initialLocale="en">
        <RunDiscoveryPanel />
      </I18nProvider>,
    );

    const trigger = screen.getByRole('combobox', { name: /Platform/i });
    await user.click(trigger);
    expect(await screen.findByRole('option', { name: 'Etsy' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Amazon' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Temu' })).not.toBeInTheDocument();

    const keywordInput = screen.getByLabelText(/Keyword/i);
    expect(keywordInput).toHaveAttribute(
      'placeholder',
      expect.stringMatching(/local title filter/i),
    );

    const details = screen.getByText(/Advanced options/i).closest('details');
    expect(details).not.toBeNull();
    expect(details?.open).toBe(false);
    await user.click(screen.getByText(/Advanced options/i));
    expect(details?.open).toBe(true);
    expect(screen.getByLabelText(/Similarity/i)).toBeInTheDocument();
    expect(screen.getByText(/higher means more similar/i)).toBeInTheDocument();
  });

  it('clears a previous successful result when a later run fails', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockResolvedValueOnce({
      runId: 'run-1',
      discoveredAt: '2026-12-15T00:00:00.000Z',
      scope: { listingCount: 2, evidenceCoverage: 1, localCorpusOnly: true },
      niches: [],
      warnings: ['local_corpus_only'],
      stats: { listingsScanned: 2, listingsWithEvidence: 2, clusters: 0, productLinksAdded: 0 },
    });
    invokeIpcMock.mockRejectedValueOnce(new Error('database locked at /Users/secret/path'));

    render(
      <I18nProvider initialLocale="en">
        <RunDiscoveryPanel />
      </I18nProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Run discovery' }));
    expect(await screen.findByText('Discovery run completed')).toBeInTheDocument();
    expect(screen.getByText(/2 listings scanned/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Run discovery' }));
    expect(await screen.findByText('Discovery run failed')).toBeInTheDocument();
    expect(screen.queryByText('Discovery run completed')).not.toBeInTheDocument();
    expect(screen.queryByText(/2 listings scanned/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/secret\/path/)).not.toBeInTheDocument();
  });
});
