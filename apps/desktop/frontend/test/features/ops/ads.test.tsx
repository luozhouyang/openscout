import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { AdsPage, summarizeAdsMetrics } from '../../../src/features/ops/ads/page';

const { bindingInvokeMock } = vi.hoisted(() => ({
  bindingInvokeMock: vi.fn(),
}));

vi.mock('../../../src/lib/bindings', async () => {
  const { createBindingsMock } = await import('../../../src/test-support/bindings-mock');
  return createBindingsMock((path: string, ...args: unknown[]) => bindingInvokeMock(path, ...args));
});

function makeConnection(overrides: Record<string, unknown> = {}) {
  return {
    id: 'conn-1',
    platform: 'etsy',
    shopExternalId: 'shop-1',
    shopName: 'My Etsy Shop',
    status: 'connected',
    scopes: ['orders_r'],
    capabilities: {
      productsRead: true,
      productsWrite: true,
      ordersRead: true,
      fulfillmentWrite: true,
      adsRead: true,
    },
    hasToken: true,
    lastSyncedAt: null,
    lastError: null,
    createdAt: '',
    updatedAt: '',
    ...overrides,
  };
}

function makeMetric(overrides: Record<string, unknown> = {}) {
  return {
    id: 'metric-1',
    connectionId: 'conn-1',
    campaignId: 'camp-1',
    campaignName: 'Spring Sale',
    date: '2026-12-01',
    impressions: 1000,
    clicks: 25,
    spendMinor: 1234,
    revenueMinor: 5000,
    currency: 'USD',
    ...overrides,
  };
}

function renderPage(locale: 'zh-CN' | 'en' = 'en') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale={locale}>
        <AdsPage />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  bindingInvokeMock.mockReset();
});

describe('summarizeAdsMetrics', () => {
  it('sums integer minor units and handles zero impressions without NaN', () => {
    const summary = summarizeAdsMetrics([
      makeMetric({ impressions: 0, clicks: 0, spendMinor: 100, revenueMinor: 250 }),
    ] as never);
    expect(summary.ctrPercent).toBe(0);
    expect(summary.spend).toEqual([{ currency: 'USD', minor: 100 }]);
    expect(summary.revenue).toEqual([{ currency: 'USD', minor: 250 }]);
  });
});

describe('AdsPage', () => {
  it('shows an empty state when the selected connection has no metrics', async () => {
    bindingInvokeMock.mockImplementation((path: string) => {
      if (path === 'OpsStoresService.ListConnections') {
        return Promise.resolve({ connections: [makeConnection()] });
      }
      if (path === 'OpsAdsService.ListMetrics') {
        return Promise.resolve({ metrics: [] });
      }
      return Promise.resolve(undefined);
    });

    renderPage();

    expect(await screen.findByText('No ad metrics')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(bindingInvokeMock).toHaveBeenCalledWith('OpsStoresService.ListConnections', {
      limit: 100,
    });
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsAdsService.ListMetrics', {
        connectionId: 'conn-1',
        limit: 100,
      }),
    );
  });

  it('shows an empty state without loading metrics when no connection exists', async () => {
    bindingInvokeMock.mockImplementation((path: string) => {
      if (path === 'OpsStoresService.ListConnections') {
        return Promise.resolve({ connections: [] });
      }
      return Promise.resolve(undefined);
    });

    renderPage();

    expect(await screen.findByText('No store connections')).toBeInTheDocument();
    expect(bindingInvokeMock).toHaveBeenCalledWith('OpsStoresService.ListConnections', {
      limit: 100,
    });
    expect(bindingInvokeMock).not.toHaveBeenCalledWith(
      'OpsAdsService.ListMetrics',
      expect.anything(),
    );
  });

  it('explains when the connection does not declare adsRead instead of fabricating metrics', async () => {
    bindingInvokeMock.mockImplementation((path: string) => {
      if (path === 'OpsStoresService.ListConnections') {
        return Promise.resolve({
          connections: [
            makeConnection({
              capabilities: {
                productsRead: true,
                productsWrite: true,
                ordersRead: true,
                fulfillmentWrite: true,
                adsRead: false,
              },
            }),
          ],
        });
      }
      return Promise.resolve(undefined);
    });

    renderPage();

    expect(await screen.findByText('Ads are not supported for this platform')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(bindingInvokeMock).not.toHaveBeenCalledWith(
      'OpsAdsService.ListMetrics',
      expect.anything(),
    );
  });

  it('shows unsupported state when capabilities are missing and never loads metrics', async () => {
    bindingInvokeMock.mockImplementation((path: string) => {
      if (path === 'OpsStoresService.ListConnections') {
        return Promise.resolve({
          connections: [makeConnection({ capabilities: undefined })],
        });
      }
      return Promise.resolve(undefined);
    });

    renderPage();

    expect(await screen.findByText('Ads are not supported for this platform')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(bindingInvokeMock).not.toHaveBeenCalledWith(
      'OpsAdsService.ListMetrics',
      expect.anything(),
    );
  });

  it('shows unsupported state when adsRead is omitted from capabilities', async () => {
    bindingInvokeMock.mockImplementation((path: string) => {
      if (path === 'OpsStoresService.ListConnections') {
        return Promise.resolve({
          connections: [makeConnection({ capabilities: {} })],
        });
      }
      return Promise.resolve(undefined);
    });

    renderPage();

    expect(await screen.findByText('Ads are not supported for this platform')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(bindingInvokeMock).not.toHaveBeenCalledWith(
      'OpsAdsService.ListMetrics',
      expect.anything(),
    );
  });

  it('renders read-only metric rows and summary totals', async () => {
    bindingInvokeMock.mockImplementation((path: string) => {
      if (path === 'OpsStoresService.ListConnections') {
        return Promise.resolve({ connections: [makeConnection()] });
      }
      if (path === 'OpsAdsService.ListMetrics') {
        return Promise.resolve({
          metrics: [
            makeMetric(),
            makeMetric({
              id: 'metric-2',
              campaignId: 'camp-2',
              campaignName: 'Winter Promo',
              date: '2026-12-02',
              impressions: 500,
              clicks: 10,
              spendMinor: 766,
              revenueMinor: 2500,
              currency: 'USD',
            }),
          ],
        });
      }
      return Promise.resolve(undefined);
    });

    renderPage();

    const table = await screen.findByRole('table', { name: 'Daily ad metrics' });
    const springRow = within(table).getByText('Spring Sale').closest('tr');
    if (springRow === null) throw new Error('Spring Sale row not found');
    expect(within(springRow).getByText('2026-12-01')).toBeInTheDocument();
    expect(within(springRow).getByText('1,000')).toBeInTheDocument();
    expect(within(springRow).getByText('25')).toBeInTheDocument();
    expect(within(springRow).getByText('USD 12.34')).toBeInTheDocument();
    expect(within(springRow).getByText('USD 50.00')).toBeInTheDocument();
    expect(within(springRow).getByText('USD')).toBeInTheDocument();

    expect(within(table).getByText('Winter Promo')).toBeInTheDocument();

    const summary = document.querySelector<HTMLElement>('dl[aria-label="Summary"]');
    if (summary === null) throw new Error('summary not found');
    expect(within(summary).getByText('1,500')).toBeInTheDocument();
    expect(within(summary).getByText('35')).toBeInTheDocument();
    expect(within(summary).getByText('2.33%')).toBeInTheDocument();
    expect(within(summary).getByText('USD 20.00')).toBeInTheDocument();
    expect(within(summary).getByText('USD 75.00')).toBeInTheDocument();

    const footer = table.querySelector('tfoot');
    expect(footer).not.toBeNull();
    expect(footer).toHaveTextContent('Total');
    expect(footer).toHaveTextContent('1,500');
    expect(footer).toHaveTextContent('35');
    expect(footer).toHaveTextContent('USD 20.00');
    expect(footer).toHaveTextContent('USD 75.00');
    expect(within(table).queryByRole('button', { name: /edit|delete/i })).not.toBeInTheDocument();
  });

  it('shows 0.00% CTR when impressions are zero', async () => {
    bindingInvokeMock.mockImplementation((path: string) => {
      if (path === 'OpsStoresService.ListConnections') {
        return Promise.resolve({ connections: [makeConnection()] });
      }
      if (path === 'OpsAdsService.ListMetrics') {
        return Promise.resolve({
          metrics: [makeMetric({ impressions: 0, clicks: 0, spendMinor: 0, revenueMinor: 0 })],
        });
      }
      return Promise.resolve(undefined);
    });

    renderPage();

    const table = await screen.findByRole('table', { name: 'Daily ad metrics' });
    expect(within(table).getAllByText('0.00%').length).toBeGreaterThan(0);
    expect(screen.queryByText(/NaN/)).not.toBeInTheDocument();
  });

  it('surfaces redacted metrics errors with retry', async () => {
    bindingInvokeMock.mockImplementation((path: string) => {
      if (path === 'OpsStoresService.ListConnections') {
        return Promise.resolve({ connections: [makeConnection()] });
      }
      if (path === 'OpsAdsService.ListMetrics') {
        return Promise.reject(new Error('Bearer secret-token denied'));
      }
      return Promise.resolve(undefined);
    });

    renderPage();

    expect(await screen.findByText('Bearer [REDACTED] denied')).toBeInTheDocument();
    expect(screen.queryByText(/secret-token/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('renders Chinese labels through the i18n provider', async () => {
    bindingInvokeMock.mockImplementation((path: string) => {
      if (path === 'OpsStoresService.ListConnections') {
        return Promise.resolve({ connections: [makeConnection()] });
      }
      if (path === 'OpsAdsService.ListMetrics') {
        return Promise.resolve({ metrics: [] });
      }
      return Promise.resolve(undefined);
    });

    renderPage('zh-CN');

    expect(screen.getByRole('heading', { name: '广告' })).toBeInTheDocument();
    expect(await screen.findByText('暂无广告指标')).toBeInTheDocument();
  });
});
