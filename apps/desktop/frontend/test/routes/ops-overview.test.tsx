import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../src/i18n';
import { OpsOverviewPage } from '../../src/routes/ops/overview';

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock('../../src/lib/bindings', async () => {
  const { createBindingsMock } = await import('../../src/test-support/bindings-mock');
  return createBindingsMock((path: string, ...args: unknown[]) => invokeMock(path, ...args));
});

const CAPABILITIES = {
  productsRead: true,
  productsWrite: true,
  ordersRead: true,
  ordersDetail: true,
  fulfillmentWrite: true,
  adsRead: false,
};

function connection(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'conn-1',
    platform: 'etsy',
    authMethod: 'oauth2',
    shopExternalId: 'shop-1',
    shopName: 'Linen Studio',
    marketplace: 'US',
    currency: 'USD',
    status: 'connected',
    scopes: ['listings_r'],
    capabilities: CAPABILITIES,
    hasCredentials: true,
    lastVerifiedAt: '2026-12-18T10:00:00.000Z',
    lastError: null,
    createdAt: '2026-12-17T00:00:00.000Z',
    updatedAt: '2026-12-18T10:00:00.000Z',
    ...overrides,
  };
}

function setupInvoke(connections: Record<string, unknown>[] | Error): void {
  invokeMock.mockImplementation((callPath: string, ...args: unknown[]) => {
    if (callPath === 'OpsStoresService.ListConnections') {
      if (connections instanceof Error) {
        return Promise.reject(connections);
      }
      const input = (args[0] ?? {}) as Record<string, unknown>;
      const offset = typeof input.offset === 'number' ? input.offset : 0;
      const limit = typeof input.limit === 'number' ? input.limit : 100;
      return Promise.resolve({ connections: connections.slice(offset, offset + limit) });
    }
    return Promise.resolve(undefined);
  });
}

function renderPage(locale: 'zh-CN' | 'en' = 'en') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0, refetchOnWindowFocus: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale={locale}>
        <OpsOverviewPage />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

function cardFor(label: string): HTMLElement {
  const title = screen.getByText(label);
  const card = title.closest('[data-slot="card"]');
  if (!(card instanceof HTMLElement)) {
    throw new Error(`card not found for ${label}`);
  }
  return card;
}

function expectQuickLinks(): void {
  expect(screen.getByRole('link', { name: 'Connect store' })).toHaveAttribute(
    'href',
    '#/ops/stores',
  );
  expect(screen.getByRole('link', { name: 'Products' })).toHaveAttribute('href', '#/ops/products');
  expect(screen.getByRole('link', { name: 'Orders' })).toHaveAttribute('href', '#/ops/orders');
  expect(screen.getByRole('link', { name: 'Logistics' })).toHaveAttribute(
    'href',
    '#/ops/logistics',
  );
  expect(screen.getByRole('link', { name: 'Ads' })).toHaveAttribute('href', '#/ops/ads');
}

beforeEach(() => {
  invokeMock.mockReset();
  window.localStorage.clear();
});

describe('OpsOverviewPage', () => {
  it('shows an honest empty state, live API note, and quick links without querying products or orders', async () => {
    setupInvoke([]);
    renderPage();

    expect(await screen.findByText('No store connections yet')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Connect a platform store to read products, orders, logistics, and ads live from official APIs.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Ops data is read live from official platform APIs; no local mirror is stored.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to Stores' })).toHaveAttribute(
      'href',
      '#/ops/stores',
    );
    expectQuickLinks();

    expect(invokeMock).toHaveBeenCalledWith('OpsStoresService.ListConnections', {
      limit: 100,
      offset: 0,
    });
    expect(
      invokeMock.mock.calls.some(([path]) => String(path).includes('OpsProductsService')),
    ).toBe(false);
    expect(invokeMock.mock.calls.some(([path]) => String(path).includes('OpsOrdersService'))).toBe(
      false,
    );
    expect(screen.queryByText('Store Connections')).not.toBeInTheDocument();
  });

  it('summarizes connection counts and recent connections with redacted errors', async () => {
    setupInvoke([
      connection(),
      connection({
        id: 'conn-2',
        platform: 'woocommerce',
        authMethod: 'api_key',
        shopName: 'Ceramic House',
        status: 'error',
        lastError: 'Bearer secret-token-123 expired',
        updatedAt: '2026-12-18T12:00:00.000Z',
      }),
      connection({
        id: 'conn-3',
        shopName: 'Needs Reauth Shop',
        status: 'needs_reauth',
        hasCredentials: false,
        updatedAt: '2026-12-17T12:00:00.000Z',
      }),
      connection({
        id: 'conn-4',
        shopName: 'Second Connected Shop',
        updatedAt: '2026-12-16T12:00:00.000Z',
      }),
    ]);
    renderPage();

    expect(await screen.findByText('Store Connections')).toBeInTheDocument();
    expect(within(cardFor('Store Connections')).getByText('4')).toBeInTheDocument();
    expect(within(cardFor('Connected stores')).getByText('2')).toBeInTheDocument();
    expect(within(cardFor('Error stores')).getByText('1')).toBeInTheDocument();
    expect(within(cardFor('Needs re-auth stores')).getByText('1')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Ops data is read live from official platform APIs; no local mirror is stored.',
      ),
    ).toBeInTheDocument();

    expect(screen.getByText('Recent connections')).toBeInTheDocument();
    expect(screen.getByText('Ceramic House')).toBeInTheDocument();
    expect(screen.getByText('Needs Reauth Shop')).toBeInTheDocument();
    expect(screen.getByText('Second Connected Shop')).toBeInTheDocument();
    expect(screen.getByText(/Bearer \[REDACTED\] expired/)).toBeInTheDocument();
    expect(screen.queryByText(/secret-token-123/)).not.toBeInTheDocument();
    expect(screen.getAllByText('Connected').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('Needs re-authorization')).toBeInTheDocument();
    expectQuickLinks();
    expect(
      invokeMock.mock.calls.some(([path]) => String(path).includes('OpsProductsService')),
    ).toBe(false);
    expect(invokeMock.mock.calls.some(([path]) => String(path).includes('OpsOrdersService'))).toBe(
      false,
    );
  });

  it('shows a load error with redaction and retries until the summary loads', async () => {
    const user = userEvent.setup();
    let fail = true;
    invokeMock.mockImplementation((callPath: string) => {
      if (callPath === 'OpsStoresService.ListConnections') {
        if (fail) {
          return Promise.reject(new Error('Bearer secret-token offline'));
        }
        return Promise.resolve({ connections: [connection()] });
      }
      return Promise.resolve(undefined);
    });
    renderPage();

    expect(await screen.findByText('Failed to load')).toBeInTheDocument();
    expect(screen.getByText('Bearer [REDACTED] offline')).toBeInTheDocument();
    expect(screen.queryByText(/secret-token/)).not.toBeInTheDocument();
    expect(screen.queryByText('Store Connections')).not.toBeInTheDocument();
    expect(screen.queryByText('No store connections yet')).not.toBeInTheDocument();
    expectQuickLinks();

    const callsBeforeRetry = invokeMock.mock.calls.length;
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() => expect(screen.getByText('Store Connections')).toBeInTheDocument());
    expect(within(cardFor('Store Connections')).getByText('1')).toBeInTheDocument();
    expect(within(cardFor('Connected stores')).getByText('1')).toBeInTheDocument();
    expect(screen.queryByText('Failed to load')).not.toBeInTheDocument();
    expect(invokeMock.mock.calls.length).toBeGreaterThan(callsBeforeRetry);
  });

  it('pages through more than 100 connections when aggregating overview stats', async () => {
    const all = Array.from({ length: 205 }, (_, index) =>
      connection({
        id: 'conn-' + (index + 1),
        shopName: 'Shop ' + (index + 1),
        status: index < 3 ? 'error' : 'connected',
        updatedAt: '2026-12-18T10:00:00.000Z',
      }),
    );
    setupInvoke(all);
    renderPage();

    expect(await screen.findByText('Store Connections')).toBeInTheDocument();
    expect(within(cardFor('Store Connections')).getByText('205')).toBeInTheDocument();
    expect(within(cardFor('Connected stores')).getByText('202')).toBeInTheDocument();
    expect(within(cardFor('Error stores')).getByText('3')).toBeInTheDocument();
    const listCalls = invokeMock.mock.calls
      .filter(([callPath]) => callPath === 'OpsStoresService.ListConnections')
      .map(([, input]) => input);
    expect(listCalls).toEqual([
      { limit: 100, offset: 0 },
      { limit: 100, offset: 100 },
      { limit: 100, offset: 200 },
    ]);
  });

  it('treats a null ListConnections payload as an empty list without crashing', async () => {
    invokeMock.mockImplementation((callPath: string) => {
      if (callPath === 'OpsStoresService.ListConnections') {
        return Promise.resolve({ connections: null });
      }
      return Promise.resolve(undefined);
    });
    renderPage();

    expect(await screen.findByText('No store connections yet')).toBeInTheDocument();
  });

  it('uses Chinese copy for the overview and quick links', async () => {
    setupInvoke([]);
    renderPage('zh-CN');

    expect(await screen.findByRole('heading', { name: '运营概览' })).toBeInTheDocument();
    expect(await screen.findByText('还没有店铺连接')).toBeInTheDocument();
    expect(
      screen.getByText('运营数据实时来自平台官方 API，不在本地保存镜像。'),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '连接店铺' })).toHaveAttribute('href', '#/ops/stores');
    expect(screen.getByRole('link', { name: '商品' })).toHaveAttribute('href', '#/ops/products');
    expect(screen.getByRole('link', { name: '订单' })).toHaveAttribute('href', '#/ops/orders');
    expect(screen.getByRole('link', { name: '物流' })).toHaveAttribute('href', '#/ops/logistics');
    expect(screen.getByRole('link', { name: '广告' })).toHaveAttribute('href', '#/ops/ads');
  });
});
