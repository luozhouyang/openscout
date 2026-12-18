import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { StoresPage } from '../../../src/features/ops/stores/page';
import { I18nProvider } from '../../../src/i18n';

const { bindingInvokeMock } = vi.hoisted(() => ({ bindingInvokeMock: vi.fn() }));

vi.mock('../../../src/lib/bindings', async () => {
  const { createBindingsMock } = await import('../../../src/test-support/bindings-mock');
  return createBindingsMock((path: string, ...args: unknown[]) => bindingInvokeMock(path, ...args));
});

const CONNECTED = {
  id: 'conn-1',
  platform: 'etsy',
  shopExternalId: 'shop-42',
  shopName: 'Moonlight Studio',
  status: 'connected',
  scopes: ['listings_r', 'transactions_r'],
  capabilities: {
    productsRead: true,
    productsWrite: true,
    ordersRead: true,
    fulfillmentWrite: true,
    adsRead: false,
  },
  hasToken: true,
  lastSyncedAt: '2026-12-18T10:00:00.000Z',
  lastError: null as string | null,
  createdAt: '2026-12-17T00:00:00.000Z',
  updatedAt: '2026-12-18T10:00:00.000Z',
};

const UNAUTHORIZED = {
  id: 'conn-2',
  platform: 'etsy',
  shopExternalId: 'shop-99',
  shopName: 'No Token Shop',
  status: 'unauthorized',
  scopes: [],
  capabilities: {
    productsRead: true,
    productsWrite: false,
    ordersRead: false,
    fulfillmentWrite: false,
    adsRead: false,
  },
  hasToken: false,
  lastSyncedAt: null as string | null,
  lastError: 'Bearer super-secret-token expired',
  createdAt: '2026-12-17T00:00:00.000Z',
  updatedAt: '2026-12-18T10:00:00.000Z',
};

interface InvokeHandlers {
  connections?: () => unknown;
  save?: (input: unknown) => unknown;
  remove?: (input: unknown) => unknown;
  sync?: (input: unknown) => unknown;
}

function setupInvoke(handlers: InvokeHandlers = {}): void {
  bindingInvokeMock.mockImplementation((path: string, ...args: unknown[]) => {
    if (path === 'OpsStoresService.ListConnections') {
      return handlers.connections
        ? handlers.connections()
        : Promise.resolve({ connections: [CONNECTED] });
    }
    if (path === 'OpsStoresService.SaveConnection' && handlers.save) {
      return handlers.save(args[0]);
    }
    if (path === 'OpsStoresService.DeleteConnection' && handlers.remove) {
      return handlers.remove(args[0]);
    }
    if (path === 'OpsStoresService.SyncConnection' && handlers.sync) {
      return handlers.sync(args[0]);
    }
    return Promise.resolve(undefined);
  });
}

function listCalls(): unknown[][] {
  return bindingInvokeMock.mock.calls.filter(
    ([path]) => path === 'OpsStoresService.ListConnections',
  );
}

function renderPage(locale: 'zh-CN' | 'en' = 'en') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0, refetchOnWindowFocus: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale={locale}>
        <StoresPage />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  bindingInvokeMock.mockReset();
});

describe('StoresPage', () => {
  it('shows an empty state and calls ListConnections with the page limit', async () => {
    setupInvoke({ connections: () => Promise.resolve({ connections: [] }) });
    renderPage();

    expect(await screen.findByText('No store connections yet')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Add an Etsy shop connection and save an access token to sync products and orders.',
      ),
    ).toBeInTheDocument();
    expect(bindingInvokeMock).toHaveBeenCalledWith('OpsStoresService.ListConnections', {
      limit: 100,
    });
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('renders Chinese copy for the stores page', async () => {
    setupInvoke({ connections: () => Promise.resolve({ connections: [] }) });
    renderPage('zh-CN');

    expect(screen.getByRole('heading', { name: '店铺' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '新增连接' })).toBeInTheDocument();
    expect(await screen.findByText('还没有店铺连接')).toBeInTheDocument();
  });

  it('lists connection details, capability badges, token status and redacted errors', async () => {
    setupInvoke({
      connections: () => Promise.resolve({ connections: [CONNECTED, UNAUTHORIZED] }),
    });
    renderPage();

    const table = await screen.findByRole('table', { name: 'Store connections' });
    expect(within(table).getByText('Moonlight Studio')).toBeInTheDocument();
    expect(within(table).getByText('shop-42')).toBeInTheDocument();
    expect(within(table).getByText('connected')).toBeInTheDocument();
    expect(within(table).getByText('2026-12-18T10:00:00.000Z')).toBeInTheDocument();
    expect(within(table).getAllByText('productsRead').length).toBeGreaterThan(0);
    expect(within(table).getAllByText('adsRead').length).toBeGreaterThan(0);
    expect(within(table).getAllByLabelText('productsRead: supported').length).toBeGreaterThan(0);
    expect(within(table).getAllByLabelText('adsRead: not supported').length).toBeGreaterThan(0);
    expect(within(table).getByText('Configured')).toBeInTheDocument();

    expect(within(table).getByText('No Token Shop')).toBeInTheDocument();
    expect(within(table).getByText('unauthorized')).toBeInTheDocument();
    expect(
      within(table).getByText(
        'The connection is unauthorized or its token expired. Update the access token and retry.',
      ),
    ).toBeInTheDocument();
    expect(within(table).getByText('Missing')).toBeInTheDocument();
    expect(
      within(table).getByText(
        'No access token is stored yet. Edit the connection to add one before syncing.',
      ),
    ).toBeInTheDocument();
    expect(
      within(table).getByText(
        'This connection does not support product writes (productsWrite unavailable).',
      ),
    ).toBeInTheDocument();
    expect(within(table).getByText('Bearer [REDACTED] expired')).toBeInTheDocument();
    expect(screen.queryByText(/super-secret-token/)).not.toBeInTheDocument();
  });

  it('creates a connection with trimmed scopes and an optional access token', async () => {
    const user = userEvent.setup();
    let savedInput: unknown;
    setupInvoke({
      connections: () => Promise.resolve({ connections: [CONNECTED] }),
      save: (input) => {
        savedInput = input;
        return Promise.resolve({
          ...CONNECTED,
          id: 'conn-new',
          shopExternalId: 'shop-7',
          shopName: 'New Shop',
        });
      },
    });
    renderPage();

    await screen.findByText('Moonlight Studio');
    await user.click(screen.getByRole('button', { name: 'Add connection' }));
    expect(screen.getByText('Add store connection')).toBeInTheDocument();

    await user.type(screen.getByLabelText('Shop ID'), 'shop-7');
    await user.type(screen.getByLabelText('Shop name'), 'New Shop');
    await user.type(screen.getByLabelText('Access token'), 'secret-token');
    await user.type(screen.getByLabelText('Scopes'), 'listings_r, transactions_r , ');
    await user.click(screen.getByRole('button', { name: 'Save connection' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsStoresService.SaveConnection', {
        platform: 'etsy',
        shopExternalId: 'shop-7',
        shopName: 'New Shop',
        scopes: ['listings_r', 'transactions_r'],
        accessToken: 'secret-token',
      }),
    );
    expect(savedInput).toEqual({
      platform: 'etsy',
      shopExternalId: 'shop-7',
      shopName: 'New Shop',
      scopes: ['listings_r', 'transactions_r'],
      accessToken: 'secret-token',
    });
    expect(await screen.findByText('Store connection “New Shop” saved.')).toBeInTheDocument();
    await waitFor(() => expect(listCalls().length).toBeGreaterThanOrEqual(2));
    expect(screen.queryByRole('button', { name: 'Save connection' })).not.toBeInTheDocument();
  });

  it('edits an existing connection without overwriting its token when left blank', async () => {
    const user = userEvent.setup();
    setupInvoke({
      connections: () => Promise.resolve({ connections: [CONNECTED] }),
      save: () =>
        Promise.resolve({
          ...CONNECTED,
          shopName: 'Renamed Shop',
        }),
    });
    renderPage();

    await screen.findByText('Moonlight Studio');
    await user.click(screen.getByRole('button', { name: 'Edit Moonlight Studio' }));
    expect(screen.getByLabelText('Shop ID')).toHaveValue('shop-42');
    expect(screen.getByLabelText('Shop name')).toHaveValue('Moonlight Studio');
    expect(screen.getByLabelText('Access token')).toHaveValue('');
    expect(screen.getByLabelText('Scopes')).toHaveValue('listings_r, transactions_r');

    await user.clear(screen.getByLabelText('Shop name'));
    await user.type(screen.getByLabelText('Shop name'), 'Renamed Shop');
    await user.click(screen.getByRole('button', { name: 'Save connection' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsStoresService.SaveConnection', {
        id: 'conn-1',
        platform: 'etsy',
        shopExternalId: 'shop-42',
        shopName: 'Renamed Shop',
        scopes: ['listings_r', 'transactions_r'],
      }),
    );
  });

  it('deletes a connection and refetches the list', async () => {
    const user = userEvent.setup();
    setupInvoke({
      connections: () => Promise.resolve({ connections: [CONNECTED] }),
      remove: () => Promise.resolve(true),
    });
    renderPage();

    await screen.findByText('Moonlight Studio');
    await user.click(screen.getByRole('button', { name: 'Delete Moonlight Studio' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsStoresService.DeleteConnection', {
        id: 'conn-1',
      }),
    );
    expect(
      await screen.findByText('Store connection “Moonlight Studio” deleted.'),
    ).toBeInTheDocument();
    await waitFor(() => expect(listCalls().length).toBeGreaterThanOrEqual(2));
  });

  it('syncs a connection and displays synced product/order counts', async () => {
    const user = userEvent.setup();
    setupInvoke({
      connections: () => Promise.resolve({ connections: [CONNECTED] }),
      sync: () =>
        Promise.resolve({
          connectionId: 'conn-1',
          status: 'connected',
          productsSynced: 4,
          ordersSynced: 7,
          lastSyncedAt: '2026-12-18T11:00:00.000Z',
        }),
    });
    renderPage();

    await screen.findByText('Moonlight Studio');
    await user.click(screen.getByRole('button', { name: 'Sync Moonlight Studio' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsStoresService.SyncConnection', {
        id: 'conn-1',
      }),
    );
    expect(await screen.findByText('Sync complete')).toBeInTheDocument();
    expect(screen.getByText('Synced 4 products and 7 orders.')).toBeInTheDocument();
    await waitFor(() => expect(listCalls().length).toBeGreaterThanOrEqual(2));
  });

  it('surfaces a redacted sync failure and refetches', async () => {
    const user = userEvent.setup();
    setupInvoke({
      connections: () => Promise.resolve({ connections: [CONNECTED] }),
      sync: () => Promise.reject(new Error('Bearer super-secret-token rejected')),
    });
    renderPage();

    await screen.findByText('Moonlight Studio');
    await user.click(screen.getByRole('button', { name: 'Sync Moonlight Studio' }));

    expect(await screen.findByText('Sync failed')).toBeInTheDocument();
    expect(screen.getByText('Bearer [REDACTED] rejected')).toBeInTheDocument();
    expect(screen.queryByText(/super-secret-token/)).not.toBeInTheDocument();
    await waitFor(() => expect(listCalls().length).toBeGreaterThanOrEqual(2));
  });

  it('reports a load error with a retry that recovers', async () => {
    const user = userEvent.setup();
    let attempt = 0;
    setupInvoke({
      connections: () => {
        attempt += 1;
        if (attempt === 1) {
          return Promise.reject(new Error('Bearer secret-token offline'));
        }
        return Promise.resolve({ connections: [CONNECTED] });
      },
    });
    renderPage();

    expect(await screen.findByText('Failed to load store connections')).toBeInTheDocument();
    expect(screen.getByText('Bearer [REDACTED] offline')).toBeInTheDocument();
    expect(screen.queryByText(/secret-token/)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Moonlight Studio')).toBeInTheDocument();
  });
});
