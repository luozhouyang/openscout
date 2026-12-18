import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ProductsPage,
  formatMinorAmount,
  parsePriceToMinor,
} from '../../../src/features/ops/products/page';
import { I18nProvider } from '../../../src/i18n';
import { chooseOption } from '../../../src/test-support/select';

const { bindingInvokeMock } = vi.hoisted(() => ({ bindingInvokeMock: vi.fn() }));

vi.mock('../../../src/lib/bindings', async () => {
  const { createBindingsMock } = await import('../../../src/test-support/bindings-mock');
  return createBindingsMock((path: string, ...args: unknown[]) => bindingInvokeMock(path, ...args));
});

const CONNECTION = {
  id: 'conn-1',
  platform: 'etsy',
  shopExternalId: 'shop-42',
  shopName: 'Moonlight Studio',
  status: 'connected',
  scopes: [],
  capabilities: {
    productsRead: true,
    productsWrite: true,
    ordersRead: true,
    fulfillmentWrite: true,
    adsRead: false,
  },
  hasToken: true,
  lastSyncedAt: null as string | null,
  lastError: null as string | null,
  createdAt: '2026-12-17T00:00:00.000Z',
  updatedAt: '2026-12-18T10:00:00.000Z',
};

const READ_ONLY_CONNECTION = {
  ...CONNECTION,
  id: 'conn-2',
  shopExternalId: 'shop-read-only',
  shopName: 'Read Only Shop',
  capabilities: {
    ...CONNECTION.capabilities,
    productsWrite: false,
  },
};

const PRODUCT = {
  id: 'prod-1',
  connectionId: 'conn-1',
  externalListingId: 'listing-101',
  title: 'Linen Tote Bag',
  status: 'active',
  priceMinor: 1999,
  currency: 'USD',
  selectionProductId: 'sel-9' as string | null,
  rawSnapshotJson: '{}',
  syncedAt: '2026-12-18T10:00:00.000Z',
  createdAt: '2026-12-18T10:00:00.000Z',
  updatedAt: '2026-12-18T10:00:00.000Z',
};

interface InvokeHandlers {
  connections?: () => unknown;
  products?: (input: unknown) => unknown;
  update?: (input: unknown) => unknown;
}

function setupInvoke(handlers: InvokeHandlers = {}): void {
  bindingInvokeMock.mockImplementation((path: string, ...args: unknown[]) => {
    if (path === 'OpsStoresService.ListConnections') {
      return handlers.connections
        ? handlers.connections()
        : Promise.resolve({ connections: [CONNECTION] });
    }
    if (path === 'OpsProductsService.ListProducts') {
      return handlers.products
        ? handlers.products(args[0])
        : Promise.resolve({ products: [PRODUCT] });
    }
    if (path === 'OpsProductsService.UpdateProduct' && handlers.update) {
      return handlers.update(args[0]);
    }
    return Promise.resolve(undefined);
  });
}

function productListCalls(): unknown[][] {
  return bindingInvokeMock.mock.calls.filter(
    ([path]) => path === 'OpsProductsService.ListProducts',
  );
}

function renderPage(locale: 'zh-CN' | 'en' = 'en') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0, refetchOnWindowFocus: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale={locale}>
        <ProductsPage />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  bindingInvokeMock.mockReset();
});

describe('ProductsPage', () => {
  it('shows an honest empty state and lists products with filters disabled by default', async () => {
    setupInvoke({
      connections: () => Promise.resolve({ connections: [] }),
      products: () => Promise.resolve({ products: [] }),
    });
    renderPage();

    expect(await screen.findByText('No products yet')).toBeInTheDocument();
    expect(
      screen.getByText('Connect a store and run a sync to see platform products here.'),
    ).toBeInTheDocument();
    expect(bindingInvokeMock).toHaveBeenCalledWith('OpsStoresService.ListConnections', {
      limit: 100,
    });
    expect(bindingInvokeMock).toHaveBeenCalledWith('OpsProductsService.ListProducts', {
      limit: 100,
      offset: 0,
    });
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('renders Chinese copy for the products page', async () => {
    setupInvoke({
      connections: () => Promise.resolve({ connections: [] }),
      products: () => Promise.resolve({ products: [] }),
    });
    renderPage('zh-CN');

    expect(screen.getByRole('heading', { name: '商品' })).toBeInTheDocument();
    expect(await screen.findByText('还没有商品数据')).toBeInTheDocument();
  });

  it('renders product title, status, formatted price, listing id and sourcing link', async () => {
    setupInvoke();
    renderPage();

    const table = await screen.findByRole('table', { name: 'Platform products' });
    expect(within(table).getByText('Linen Tote Bag')).toBeInTheDocument();
    expect(within(table).getByText('active')).toBeInTheDocument();
    expect(within(table).getByText('USD 19.99')).toBeInTheDocument();
    expect(within(table).getByText('listing-101')).toBeInTheDocument();
    expect(within(table).getByText('sel-9')).toBeInTheDocument();
  });

  it('edits a product title and price with exact minor-unit integer conversion', async () => {
    const user = userEvent.setup();
    let updated = false;
    setupInvoke({
      products: () =>
        Promise.resolve({
          products: updated ? [{ ...PRODUCT, title: 'Updated Tote', priceMinor: 2010 }] : [PRODUCT],
        }),
      update: () => {
        updated = true;
        return Promise.resolve({ ...PRODUCT, title: 'Updated Tote', priceMinor: 2010 });
      },
    });
    renderPage();

    await screen.findByText('Linen Tote Bag');
    await user.click(screen.getByRole('button', { name: 'Edit Linen Tote Bag' }));
    expect(screen.getByLabelText('Title')).toHaveValue('Linen Tote Bag');
    expect(screen.getByLabelText('Price')).toHaveValue('19.99');

    await user.clear(screen.getByLabelText('Title'));
    await user.type(screen.getByLabelText('Title'), 'Updated Tote');
    await user.clear(screen.getByLabelText('Price'));
    await user.type(screen.getByLabelText('Price'), '20.10');
    await user.click(screen.getByRole('button', { name: 'Save product' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsProductsService.UpdateProduct', {
        id: 'prod-1',
        title: 'Updated Tote',
        priceMinor: 2010,
      }),
    );
    expect(await screen.findByText('Product updated.')).toBeInTheDocument();
    await waitFor(() => expect(productListCalls().length).toBeGreaterThanOrEqual(2));
    expect(await screen.findByText('USD 20.10')).toBeInTheDocument();
  });

  it('shows redacted backend errors when updating a product fails', async () => {
    const user = userEvent.setup();
    setupInvoke({
      update: () => Promise.reject(new Error('Bearer super-secret-token rejected')),
    });
    renderPage();

    await screen.findByText('Linen Tote Bag');
    await user.click(screen.getByRole('button', { name: 'Edit Linen Tote Bag' }));
    await user.click(screen.getByRole('button', { name: 'Save product' }));

    expect(await screen.findByText('Failed to save product')).toBeInTheDocument();
    expect(screen.getByText('Bearer [REDACTED] rejected')).toBeInTheDocument();
    expect(screen.queryByText(/super-secret-token/)).not.toBeInTheDocument();
    expect(screen.getByLabelText('Title')).toBeInTheDocument();
  });

  it('disables editing and explains why when productsWrite capability is false', async () => {
    setupInvoke({
      connections: () => Promise.resolve({ connections: [READ_ONLY_CONNECTION] }),
      products: () => Promise.resolve({ products: [{ ...PRODUCT, connectionId: 'conn-2' }] }),
    });
    renderPage();

    await screen.findByText('Linen Tote Bag');
    const editButton = screen.getByRole('button', { name: 'Edit Linen Tote Bag' });
    await waitFor(() => expect(editButton).toBeDisabled());
    expect(
      screen.getAllByText(
        'The productsWrite capability is unavailable for this connection, so this product cannot be edited.',
      ).length,
    ).toBeGreaterThan(0);
    expect(bindingInvokeMock).not.toHaveBeenCalledWith(
      'OpsProductsService.UpdateProduct',
      expect.anything(),
    );
  });

  it('disables editing when the product connection is missing', async () => {
    setupInvoke({
      connections: () => Promise.resolve({ connections: [CONNECTION] }),
      products: () =>
        Promise.resolve({ products: [{ ...PRODUCT, connectionId: 'missing-connection' }] }),
    });
    renderPage();

    await screen.findByText('Linen Tote Bag');
    const editButton = screen.getByRole('button', { name: 'Edit Linen Tote Bag' });
    await waitFor(() => expect(editButton).toBeDisabled());
    expect(
      screen.getByText(
        'The productsWrite capability is unavailable for this connection, so this product cannot be edited.',
      ),
    ).toBeInTheDocument();
    expect(bindingInvokeMock).not.toHaveBeenCalledWith(
      'OpsProductsService.UpdateProduct',
      expect.anything(),
    );
  });

  it('disables editing when connection capabilities are missing', async () => {
    setupInvoke({
      connections: () =>
        Promise.resolve({ connections: [{ ...CONNECTION, capabilities: undefined }] }),
      products: () => Promise.resolve({ products: [PRODUCT] }),
    });
    renderPage();

    await screen.findByText('Linen Tote Bag');
    const editButton = screen.getByRole('button', { name: 'Edit Linen Tote Bag' });
    await waitFor(() => expect(editButton).toBeDisabled());
    expect(
      screen.getByText(
        'The productsWrite capability is unavailable for this connection, so this product cannot be edited.',
      ),
    ).toBeInTheDocument();
  });

  it('shows a redacted connections error and retries loading connections', async () => {
    const user = userEvent.setup();
    let attempt = 0;
    setupInvoke({
      connections: () => {
        attempt += 1;
        if (attempt === 1) {
          return Promise.reject(new Error('Bearer secret-token connection offline'));
        }
        return Promise.resolve({ connections: [CONNECTION] });
      },
      products: () => Promise.resolve({ products: [PRODUCT] }),
    });
    renderPage();

    expect(await screen.findByText('Failed to load store connections')).toBeInTheDocument();
    expect(screen.getByText('Bearer [REDACTED] connection offline')).toBeInTheDocument();
    expect(screen.queryByText(/secret-token/)).not.toBeInTheDocument();
    const editButton = screen.getByRole('button', { name: 'Edit Linen Tote Bag' });
    await waitFor(() => expect(editButton).toBeDisabled());

    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(editButton).toBeEnabled());
    expect(attempt).toBeGreaterThanOrEqual(2);
  });

  it('filters products by keyword and connection', async () => {
    const user = userEvent.setup();
    setupInvoke({
      connections: () => Promise.resolve({ connections: [CONNECTION, READ_ONLY_CONNECTION] }),
    });
    renderPage();

    await screen.findByText('Linen Tote Bag');
    await user.type(screen.getByLabelText('Keyword'), 'tote');
    await user.click(screen.getByRole('button', { name: 'Search' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsProductsService.ListProducts', {
        query: 'tote',
        limit: 100,
        offset: 0,
      }),
    );

    await chooseOption(user, screen.getByLabelText('Connection'), 'Moonlight Studio');
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsProductsService.ListProducts', {
        connectionId: 'conn-1',
        query: 'tote',
        limit: 100,
        offset: 0,
      }),
    );
  });

  it('shows a redacted load error and recovers through retry', async () => {
    const user = userEvent.setup();
    let attempt = 0;
    setupInvoke({
      products: () => {
        attempt += 1;
        if (attempt === 1) {
          return Promise.reject(new Error('Bearer secret-token offline'));
        }
        return Promise.resolve({ products: [PRODUCT] });
      },
    });
    renderPage();

    expect(await screen.findByText('Failed to load products')).toBeInTheDocument();
    expect(screen.getByText('Bearer [REDACTED] offline')).toBeInTheDocument();
    expect(screen.queryByText(/secret-token/)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Linen Tote Bag')).toBeInTheDocument();
  });
});

describe('price helpers', () => {
  it('parses decimal strings into integer minor units without floating point errors', () => {
    expect(parsePriceToMinor('19.99')).toBe(1999);
    expect(parsePriceToMinor('0.29')).toBe(29);
    expect(parsePriceToMinor('20.10')).toBe(2010);
    expect(parsePriceToMinor('12')).toBe(1200);
    expect(parsePriceToMinor('12.')).toBe(1200);
    expect(parsePriceToMinor('12.345')).toBeNull();
    expect(parsePriceToMinor('-1')).toBeNull();
    expect(parsePriceToMinor('abc')).toBeNull();
    expect(parsePriceToMinor('')).toBeNull();
  });

  it('formats minor units for display with two decimal places', () => {
    expect(formatMinorAmount(1999, 'USD')).toBe('USD 19.99');
    expect(formatMinorAmount(2010, 'USD')).toBe('USD 20.10');
    expect(formatMinorAmount(5, 'EUR')).toBe('EUR 0.05');
  });
});
