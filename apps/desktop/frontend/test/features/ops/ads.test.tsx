import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { BindingError } from '../../../src/lib/errors';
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
    authMethod: 'token',
    shopExternalId: 'shop-1',
    shopName: 'My Etsy Shop',
    marketplace: 'etsy',
    currency: 'USD',
    status: 'connected',
    scopes: ['orders_r'],
    capabilities: {
      productsRead: true,
      productsWrite: true,
      ordersRead: true,
      ordersDetail: true,
      fulfillmentWrite: true,
      adsRead: true,
    },
    hasCredentials: true,
    lastVerifiedAt: null,
    lastError: null,
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z',
    ...overrides,
  };
}

function makeMetric(overrides: Record<string, unknown> = {}) {
  return {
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

function mockHandlers(handlers: Record<string, (...args: unknown[]) => unknown> = {}) {
  bindingInvokeMock.mockImplementation((path: string, ...args: unknown[]) => {
    const handler = handlers[path];
    if (handler !== undefined) {
      return Promise.resolve().then(() => handler(...args));
    }
    if (path === 'OpsStoresService.ListConnections') {
      return Promise.resolve({ connections: [makeConnection()] });
    }
    if (path === 'OpsAdsService.GetAdMetrics') {
      return Promise.resolve({ connectionId: 'conn-1', platform: 'etsy', metrics: [] });
    }
    return Promise.resolve(undefined);
  });
}

beforeEach(() => {
  bindingInvokeMock.mockReset();
  mockHandlers();
});

describe('summarizeAdsMetrics', () => {
  it('sums integer minor units and computes CTR and ROI', () => {
    const summary = summarizeAdsMetrics([
      makeMetric(),
      makeMetric({
        campaignId: 'camp-2',
        campaignName: 'Winter Promo',
        date: '2026-12-02',
        impressions: 500,
        clicks: 5,
        spendMinor: 766,
        revenueMinor: 0,
      }),
    ]);
    expect(summary.impressions).toBe(1500);
    expect(summary.clicks).toBe(30);
    expect(summary.ctrPercent).toBe(2);
    expect(summary.spend).toEqual([{ currency: 'USD', minor: 2000 }]);
    expect(summary.revenue).toEqual([{ currency: 'USD', minor: 5000 }]);
    expect(summary.roi).toBe(2.5);
  });

  it('returns null ratios for division by zero', () => {
    const summary = summarizeAdsMetrics([
      makeMetric({ impressions: 0, clicks: 0, spendMinor: 0, revenueMinor: 0 }),
    ]);
    expect(summary.ctrPercent).toBeNull();
    expect(summary.roi).toBeNull();
    expect(summary.spend).toEqual([{ currency: 'USD', minor: 0 }]);
    expect(summary.revenue).toEqual([{ currency: 'USD', minor: 0 }]);
  });
});

describe('AdsPage', () => {
  it('shows an empty state linking to stores when no connection exists', async () => {
    mockHandlers({
      'OpsStoresService.ListConnections': () => ({ connections: [] }),
    });
    renderPage();

    expect(await screen.findByText('No store connections')).toBeInTheDocument();
    expect(bindingInvokeMock).toHaveBeenCalledWith('OpsStoresService.ListConnections', {
      limit: 100,
      offset: 0,
    });
    const link = screen.getByRole('link', { name: 'Go to Stores' });
    expect(link).toHaveAttribute('href', '#/ops/stores');
    expect(bindingInvokeMock).not.toHaveBeenCalledWith(
      'OpsAdsService.GetAdMetrics',
      expect.anything(),
    );
  });

  it.each([
    [
      'adsRead is false',
      makeConnection({
        capabilities: {
          productsRead: true,
          productsWrite: true,
          ordersRead: true,
          ordersDetail: true,
          fulfillmentWrite: true,
          adsRead: false,
        },
      }),
    ],
    ['adsRead is omitted', makeConnection({ capabilities: { productsRead: true } })],
    ['capabilities are missing', makeConnection({ capabilities: undefined })],
  ])(
    'explains unsupported capability when %s without calling GetAdMetrics',
    async (_name, connection) => {
      mockHandlers({
        'OpsStoresService.ListConnections': () => ({ connections: [connection] }),
      });
      renderPage();

      expect(
        await screen.findByText('Ads are not supported for this platform'),
      ).toBeInTheDocument();
      expect(screen.queryByRole('table')).not.toBeInTheDocument();
      expect(bindingInvokeMock).not.toHaveBeenCalledWith(
        'OpsAdsService.GetAdMetrics',
        expect.anything(),
      );
    },
  );

  it('does not call GetAdMetrics while connections are still loading', async () => {
    let resolveConnections!: (value: { connections: unknown[] }) => void;
    const pending = new Promise<{ connections: unknown[] }>((resolve) => {
      resolveConnections = resolve;
    });
    mockHandlers({
      'OpsStoresService.ListConnections': () => pending,
    });
    renderPage();

    expect(await screen.findByText('Loading store connections…')).toBeInTheDocument();
    expect(bindingInvokeMock).not.toHaveBeenCalledWith(
      'OpsAdsService.GetAdMetrics',
      expect.anything(),
    );

    await act(async () => {
      resolveConnections({ connections: [makeConnection()] });
      await pending;
    });
    expect(await screen.findByText('No ad metrics')).toBeInTheDocument();
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsAdsService.GetAdMetrics', {
        connectionId: 'conn-1',
        from: '',
        to: '',
        limit: 100,
      }),
    );
  });

  it('passes date range and switched connection params to GetAdMetrics', async () => {
    const user = userEvent.setup();
    mockHandlers({
      'OpsStoresService.ListConnections': () => ({
        connections: [makeConnection(), makeConnection({ id: 'conn-2', shopName: 'Shop Two' })],
      }),
      'OpsAdsService.GetAdMetrics': () => ({
        connectionId: 'conn-1',
        platform: 'etsy',
        metrics: [makeMetric()],
      }),
    });
    renderPage();

    expect(await screen.findByText('Spring Sale')).toBeInTheDocument();
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsAdsService.GetAdMetrics', {
        connectionId: 'conn-1',
        from: '',
        to: '',
        limit: 100,
      }),
    );

    fireEvent.change(screen.getByLabelText('From date'), { target: { value: '2026-12-01' } });
    fireEvent.change(screen.getByLabelText('To date'), { target: { value: '2026-12-07' } });
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenLastCalledWith('OpsAdsService.GetAdMetrics', {
        connectionId: 'conn-1',
        from: '2026-12-01',
        to: '2026-12-07',
        limit: 100,
      }),
    );

    await user.click(screen.getByRole('combobox', { name: 'Connection' }));
    await user.click(await screen.findByRole('option', { name: 'Shop Two' }));
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenLastCalledWith('OpsAdsService.GetAdMetrics', {
        connectionId: 'conn-2',
        from: '2026-12-01',
        to: '2026-12-07',
        limit: 100,
      }),
    );
  });

  it('renders read-only metric rows, exact minor totals, summary row, CTR and ROI', async () => {
    mockHandlers({
      'OpsAdsService.GetAdMetrics': () => ({
        connectionId: 'conn-1',
        platform: 'etsy',
        metrics: [
          makeMetric(),
          makeMetric({
            campaignId: 'camp-2',
            campaignName: 'Winter Promo',
            date: '2026-12-02',
            impressions: 500,
            clicks: 5,
            spendMinor: 766,
            revenueMinor: 0,
          }),
        ],
      }),
    });
    renderPage();

    const table = await screen.findByRole('table', { name: 'Daily ad metrics' });
    const springRow = within(table).getByText('Spring Sale').closest('tr');
    expect(springRow).not.toBeNull();
    expect(within(springRow as HTMLElement).getByText('2026-12-01')).toBeInTheDocument();
    expect(within(springRow as HTMLElement).getByText('1,000')).toBeInTheDocument();
    expect(within(springRow as HTMLElement).getByText('25')).toBeInTheDocument();
    expect(within(springRow as HTMLElement).getByText('USD 12.34')).toBeInTheDocument();
    expect(within(springRow as HTMLElement).getByText('USD 50.00')).toBeInTheDocument();

    const winterRow = within(table).getByText('Winter Promo').closest('tr');
    expect(winterRow).not.toBeNull();
    expect(within(winterRow as HTMLElement).getByText('500')).toBeInTheDocument();
    expect(within(winterRow as HTMLElement).getByText('USD 7.66')).toBeInTheDocument();
    expect(within(winterRow as HTMLElement).getByText('USD 0.00')).toBeInTheDocument();

    const totalRow = within(table).getByText('Total').closest('tr');
    expect(totalRow).not.toBeNull();
    expect(within(totalRow as HTMLElement).getByText('1,500')).toBeInTheDocument();
    expect(within(totalRow as HTMLElement).getByText('30')).toBeInTheDocument();
    expect(within(totalRow as HTMLElement).getByText('USD 20.00')).toBeInTheDocument();
    expect(within(totalRow as HTMLElement).getByText('USD 50.00')).toBeInTheDocument();

    const summary = screen.getByLabelText('Summary');
    expect(within(summary).getByText('2.00%')).toBeInTheDocument();
    expect(within(summary).getByText('2.50')).toBeInTheDocument();
    expect(
      screen.getByText(/no local history and creates no scheduled reports/),
    ).toBeInTheDocument();
  });

  it('shows dashes for zero-division CTR and ROI instead of NaN or Infinity', async () => {
    mockHandlers({
      'OpsAdsService.GetAdMetrics': () => ({
        connectionId: 'conn-1',
        platform: 'etsy',
        metrics: [
          makeMetric({
            campaignName: 'Zero Spend',
            impressions: 0,
            clicks: 0,
            spendMinor: 0,
            revenueMinor: 0,
          }),
        ],
      }),
    });
    renderPage();

    expect(await screen.findByText('Zero Spend')).toBeInTheDocument();
    const summary = screen.getByLabelText('Summary');
    expect(within(summary).getAllByText('-')).toHaveLength(2);
    expect(document.body.textContent).not.toMatch(/NaN|Infinity/);
  });

  it('shows an empty state for a query window without metric rows', async () => {
    mockHandlers({
      'OpsAdsService.GetAdMetrics': () => ({
        connectionId: 'conn-1',
        platform: 'etsy',
        metrics: [],
      }),
    });
    renderPage();

    expect(await screen.findByText('No ad metrics')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('shows metric errors with retry and recovers after retrying', async () => {
    let metricCalls = 0;
    mockHandlers({
      'OpsAdsService.GetAdMetrics': () => {
        metricCalls += 1;
        if (metricCalls === 1) {
          throw new BindingError({
            code: 'RATE_LIMITED',
            message: 'ads api temporarily unavailable',
            retryable: true,
          });
        }
        return {
          connectionId: 'conn-1',
          platform: 'etsy',
          metrics: [makeMetric()],
        };
      },
    });
    renderPage();

    expect(await screen.findByText('ads api temporarily unavailable')).toBeInTheDocument();
    expect(screen.getByText('RATE_LIMITED')).toBeInTheDocument();

    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(metricCalls).toBe(2));
    expect(await screen.findByText('Spring Sale')).toBeInTheDocument();
  });

  it('renders Chinese copy for ads unsupported state', async () => {
    mockHandlers({
      'OpsStoresService.ListConnections': () => ({
        connections: [makeConnection({ capabilities: { productsRead: true, adsRead: false } })],
      }),
    });
    renderPage('zh-CN');

    expect(await screen.findByText('当前平台不支持广告数据')).toBeInTheDocument();
  });
});
