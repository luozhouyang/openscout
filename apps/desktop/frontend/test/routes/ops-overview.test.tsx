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

interface ConnectionsResponse {
  connections: Array<Record<string, unknown>>;
}
interface ProductsResponse {
  products: Array<Record<string, unknown>>;
}
interface OrdersResponse {
  orders: Array<Record<string, unknown>>;
}

function connection(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'conn-1',
    platform: 'etsy',
    shopExternalId: 'shop-1',
    shopName: 'Linen Studio',
    status: 'connected',
    lastError: null,
    ...overrides,
  };
}

function order(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'order-1',
    status: 'paid',
    ...overrides,
  };
}

function setupInvoke(responses: {
  connections?: ConnectionsResponse | Error;
  products?: ProductsResponse | Error;
  orders?: OrdersResponse | Error;
}) {
  invokeMock.mockImplementation((callPath: string) => {
    if (callPath === 'OpsStoresService.ListConnections') {
      const value = responses.connections ?? { connections: [] };
      if (value instanceof Error) {
        return Promise.reject(value);
      }
      return Promise.resolve(value);
    }
    if (callPath === 'OpsProductsService.ListProducts') {
      const value = responses.products ?? { products: [] };
      if (value instanceof Error) {
        return Promise.reject(value);
      }
      return Promise.resolve(value);
    }
    if (callPath === 'OpsOrdersService.ListOrders') {
      const value = responses.orders ?? { orders: [] };
      if (value instanceof Error) {
        return Promise.reject(value);
      }
      return Promise.resolve(value);
    }
    return Promise.resolve(undefined);
  });
}

function renderPage(locale: 'zh-CN' | 'en' = 'en') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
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

beforeEach(() => {
  invokeMock.mockReset();
  window.localStorage.clear();
});

describe('OpsOverviewPage', () => {
  it('shows an honest empty state with a stores link when there is no data', async () => {
    setupInvoke({});
    renderPage();

    expect(await screen.findByText('No data yet')).toBeInTheDocument();
    expect(screen.getByText('Connect a store or run a sync to see data here.')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'View Stores' });
    expect(link).toHaveAttribute('href', '#/ops/stores');

    expect(invokeMock).toHaveBeenCalledWith('OpsStoresService.ListConnections', { limit: 100 });
    expect(invokeMock).toHaveBeenCalledWith('OpsProductsService.ListProducts', { limit: 100 });
    expect(invokeMock).toHaveBeenCalledWith('OpsOrdersService.ListOrders', { limit: 100 });

    expect(screen.queryByText('Store Connections')).not.toBeInTheDocument();
  });

  it('summarizes counts, open orders, and sync-abnormal connections', async () => {
    setupInvoke({
      connections: {
        connections: [
          connection(),
          connection({
            id: 'conn-2',
            shopName: 'Ceramic House',
            status: 'error',
            lastError: 'Sync failed: Authorization Bearer secret-token-123',
          }),
        ],
      },
      products: { products: [{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }] },
      orders: {
        orders: [
          order({ id: 'o1', status: 'Paid' }),
          order({ id: 'o2', status: 'pending_shipment' }),
          order({ id: 'o3', status: 'shipped' }),
          order({ id: 'o4', status: 'completed' }),
        ],
      },
    });
    renderPage();

    expect(await screen.findByText('Store Connections')).toBeInTheDocument();
    expect(within(cardFor('Store Connections')).getByText('2')).toBeInTheDocument();
    expect(within(cardFor('Products')).getByText('3')).toBeInTheDocument();
    expect(within(cardFor('Orders')).getByText('4')).toBeInTheDocument();
    expect(within(cardFor('Open Orders')).getByText('2')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Counts are based on up to the first 100 records returned for each category.',
      ),
    ).toBeInTheDocument();

    expect(screen.getByText('Ceramic House')).toBeInTheDocument();
    expect(screen.getByText('Sync Issues')).toBeInTheDocument();
    expect(screen.getByText(/Bearer \[REDACTED\]/)).toBeInTheDocument();
    expect(screen.queryByText(/secret-token-123/)).not.toBeInTheDocument();
  });

  it('shows sync-abnormal state without fabricating data when all queries fail, then retries', async () => {
    const user = userEvent.setup();
    let fail = true;
    invokeMock.mockImplementation((callPath: string) => {
      if (fail) {
        return Promise.reject(new Error('backend unavailable'));
      }
      if (callPath === 'OpsStoresService.ListConnections') {
        return Promise.resolve({ connections: [connection()] });
      }
      if (callPath === 'OpsProductsService.ListProducts') {
        return Promise.resolve({ products: [{ id: 'p1' }] });
      }
      if (callPath === 'OpsOrdersService.ListOrders') {
        return Promise.resolve({ orders: [order()] });
      }
      return Promise.resolve(undefined);
    });
    renderPage();

    expect((await screen.findAllByText('backend unavailable')).length).toBeGreaterThan(0);
    expect(screen.getByText('Failed to load')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View Stores' })).toHaveAttribute(
      'href',
      '#/ops/stores',
    );
    expect(screen.queryByText('Store Connections')).not.toBeInTheDocument();

    const callsBeforeRetry = invokeMock.mock.calls.length;
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() => {
      expect(screen.getByText('Store Connections')).toBeInTheDocument();
    });
    expect(invokeMock.mock.calls.length).toBeGreaterThan(callsBeforeRetry);
    expect(within(cardFor('Store Connections')).getByText('1')).toBeInTheDocument();
    expect(within(cardFor('Products')).getByText('1')).toBeInTheDocument();
    expect(within(cardFor('Orders')).getByText('1')).toBeInTheDocument();
    expect(screen.queryByText('Failed to load')).not.toBeInTheDocument();
  });

  it('labels the stats scope in Chinese', async () => {
    setupInvoke({
      connections: { connections: [connection()] },
      products: { products: [{ id: 'p1' }] },
      orders: { orders: [order()] },
    });
    renderPage('zh-CN');

    expect(await screen.findByText('店铺连接')).toBeInTheDocument();
    expect(screen.getByText('统计基于各类别返回的最多前 100 条记录。')).toBeInTheDocument();
  });

  it('renders unavailable stats for failed queries without inventing zeros', async () => {
    setupInvoke({
      connections: { connections: [connection()] },
      products: new Error('products service down'),
      orders: { orders: [order()] },
    });
    renderPage();

    expect(await screen.findByText('Store Connections')).toBeInTheDocument();
    expect(within(cardFor('Store Connections')).getByText('1')).toBeInTheDocument();
    expect(within(cardFor('Products')).getByText('Unavailable')).toBeInTheDocument();
    expect(screen.getByText('products service down')).toBeInTheDocument();
  });

  it('uses Chinese copy for the overview', async () => {
    setupInvoke({});
    renderPage('zh-CN');

    expect(await screen.findByRole('heading', { name: '运营概览' })).toBeInTheDocument();
    expect(await screen.findByText('暂无数据')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '查看店铺' })).toHaveAttribute('href', '#/ops/stores');
  });
});
