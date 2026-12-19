import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  OrdersPage,
  readOrdersHashQuery,
  toSinceRfc3339,
} from '../../../src/features/ops/orders/page';
import { I18nProvider } from '../../../src/i18n';
import { chooseOption } from '../../../src/test-support/select';

const { bindingInvokeMock } = vi.hoisted(() => ({
  bindingInvokeMock: vi.fn(),
}));

vi.mock('../../../src/lib/bindings', async () => {
  const { createBindingsMock } = await import('../../../src/test-support/bindings-mock');
  return createBindingsMock((path: string, ...args: unknown[]) => bindingInvokeMock(path, ...args));
});

const CONNECTION_1 = {
  id: 'conn-1',
  platform: 'etsy',
  authMethod: 'oauth',
  shopExternalId: 'shop-1',
  shopName: 'Shop One',
  marketplace: 'US',
  currency: 'USD',
  status: 'connected',
  scopes: ['orders_r'],
  capabilities: {
    productsRead: true,
    productsWrite: false,
    ordersRead: true,
    ordersDetail: true,
    fulfillmentWrite: true,
    adsRead: false,
  },
  hasCredentials: true,
  lastVerifiedAt: null,
  lastError: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

const CONNECTION_2 = {
  ...CONNECTION_1,
  id: 'conn-2',
  shopExternalId: 'shop-2',
  shopName: 'Shop Two',
};

const CONNECTION_AMAZON = {
  ...CONNECTION_1,
  id: 'conn-amazon',
  platform: 'amazon',
  shopExternalId: 'shop-amazon',
  shopName: 'Amazon Shop',
};

const PLATFORM_CATALOG = [
  {
    platform: 'etsy',
    displayName: 'Etsy',
    available: true,
    unavailableReason: '',
    authMethods: [],
    capabilities: {},
  },
  {
    platform: 'amazon',
    displayName: 'Amazon',
    available: true,
    unavailableReason: '',
    authMethods: [],
    capabilities: {},
  },
];

const CONNECTION_NO_ORDERS = {
  ...CONNECTION_1,
  id: 'conn-3',
  shopExternalId: 'shop-3',
  shopName: 'Orders Disabled',
  capabilities: {
    ...CONNECTION_1.capabilities,
    ordersRead: false,
  },
};

const SUPPLIER = {
  id: 'supplier-1',
  name: 'Shenzhen Example Co.',
  platform: 'Alibaba',
  url: 'https://example.com/supplier-1',
  country: 'CN',
  contact: 'sales@example.com',
  minimumOrderQuantity: 100,
  leadTimeDays: 21,
  verificationStatus: 'verified',
  verifiedAt: null,
  metadataJson: '{}',
  createdAt: '2026-12-01T00:00:00.000Z',
};

const ORDER_SUMMARY = {
  id: 'legacy-local-id-1',
  externalOrderId: 'EXT-1001',
  status: 'paid',
  currency: 'USD',
  subtotalMinor: 900,
  shippingMinor: 234,
  taxMinor: 100,
  totalMinor: 1234,
  buyerName: 'Ada Lovelace',
  shippingAddress: {
    name: 'Ada Lovelace',
    line1: '123 Secret Street',
    line2: 'Apt 4',
    city: 'London',
    state: 'Greater London',
    postalCode: 'SW1A 1AA',
    country: 'GB',
  },
  placedAt: '2026-12-01T10:00:00.000Z',
  items: [],
};

const ORDER_SUMMARY_2 = {
  ...ORDER_SUMMARY,
  id: 'legacy-local-id-2',
  externalOrderId: 'EXT-1002',
  buyerName: 'Grace Hopper',
};

const ORDER_ITEM = {
  externalLineId: 'line-1',
  externalListingId: 'listing-1',
  externalItemId: 'item-1',
  title: 'Ceramic mug',
  sellerSku: 'MUG-01',
  identifiers: [
    { type: 'listing_id', value: 'listing-123' },
    { type: 'sku', value: 'MUG-01' },
  ],
  quantity: 2,
  unitPriceMinor: 450,
  currency: 'USD',
  attributes: {},
};

const ORDER_DETAIL = {
  ...ORDER_SUMMARY,
  items: [ORDER_ITEM],
};

function detailFor(externalOrderId: string, title: string, buyerName: string) {
  return {
    ...ORDER_DETAIL,
    externalOrderId,
    buyerName,
    items: [
      {
        ...ORDER_ITEM,
        externalLineId: 'line-' + externalOrderId,
        externalListingId: 'listing-' + externalOrderId,
        externalItemId: 'item-' + externalOrderId,
        title,
        identifiers: [{ type: 'sku', value: 'SKU-' + externalOrderId }],
      },
    ],
  };
}

type Resolver = (input: Record<string, unknown>) => unknown;

interface MockOptions {
  connections?: unknown[] | Resolver;
  catalog?: unknown[] | Resolver;
  listOrders?: Resolver;
  orders?: unknown[];
  nextCursor?: string;
  detail?: Record<string, unknown> | Resolver;
  supplierLink?: Record<string, unknown> | null | Resolver;
  suppliers?: unknown[] | Resolver;
  linkOrder?: Resolver;
}

function mockBindings(options: MockOptions = {}) {
  bindingInvokeMock.mockImplementation(async (path: string, ...args: unknown[]) => {
    const input = (args[0] ?? {}) as Record<string, unknown>;
    if (path === 'OpsStoresService.ListConnections') {
      const value = options.connections ?? [CONNECTION_1];
      const connections = typeof value === 'function' ? await value(input) : value;
      return { connections };
    }
    if (path === 'OpsStoresService.GetPlatformCatalog') {
      const value = options.catalog ?? PLATFORM_CATALOG;
      return typeof value === 'function' ? await value(input) : value;
    }
    if (path === 'OpsOrdersService.ListOrders') {
      if (options.listOrders) {
        return await options.listOrders(input);
      }
      return {
        connectionId: input.connectionId,
        platform: 'etsy',
        orders: options.orders ?? [ORDER_SUMMARY],
        nextCursor: options.nextCursor ?? '',
      };
    }
    if (path === 'OpsOrdersService.GetOrder') {
      const value = options.detail ?? ORDER_DETAIL;
      return typeof value === 'function' ? await value(input) : value;
    }
    if (path === 'OpsSuppliersService.GetOrderSupplierLink') {
      const value = options.supplierLink === undefined ? null : options.supplierLink;
      return typeof value === 'function' ? await value(input) : value;
    }
    if (path === 'OpsSuppliersService.ListSuppliers') {
      const value = options.suppliers ?? [SUPPLIER];
      return { suppliers: typeof value === 'function' ? await value(input) : value };
    }
    if (path === 'OpsSuppliersService.LinkOrderSupplier') {
      const saved = {
        connectionId: input.connectionId,
        externalOrderId: input.externalOrderId,
        supplierId: input.supplierId,
        purchaseStatus: input.purchaseStatus,
        purchaseCostMinor: input.purchaseCostMinor === undefined ? null : input.purchaseCostMinor,
        currency: input.currency,
        note: input.note,
        updatedAt: '2026-12-18T00:00:00.000Z',
      };
      if (options.linkOrder) {
        return await options.linkOrder(input);
      }
      return saved;
    }
    throw new Error('Unexpected binding call: ' + path);
  });
}

function createClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function renderPage(client: QueryClient, locale: 'zh-CN' | 'en' = 'en') {
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale={locale}>
        <OrdersPage />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

function callsFor(path: string): unknown[][] {
  return bindingInvokeMock.mock.calls.filter(([called]) => called === path);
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
  bindingInvokeMock.mockReset();
  window.history.replaceState(null, '', '#/ops/orders');
});

describe('readOrdersHashQuery', () => {
  it('parses connectionId and externalOrderId from hash query parameters', () => {
    expect(
      readOrdersHashQuery('#/ops/orders?connectionId=conn-2&externalOrderId=EXT-2002'),
    ).toEqual({ connectionId: 'conn-2', externalOrderId: 'EXT-2002' });
    expect(readOrdersHashQuery('#/ops/orders?externalOrderId=EXT%201')).toEqual({
      externalOrderId: 'EXT 1',
    });
    expect(readOrdersHashQuery('#/ops/orders')).toEqual({});
    expect(readOrdersHashQuery('#/ops/orders/legacy-local-id')).toBeUndefined();
    expect(readOrdersHashQuery('#/ops/logistics?connectionId=conn-1')).toBeUndefined();
  });
});

describe('OrdersPage', () => {
  it('shows a no-connections empty state linking to stores without calling orders APIs', async () => {
    mockBindings({ connections: [] });
    renderPage(createClient());
    expect(await screen.findByText('No store connections yet')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to stores' })).toHaveAttribute(
      'href',
      '#/ops/stores',
    );
    expect(bindingInvokeMock).toHaveBeenCalledWith('OpsStoresService.ListConnections', {
      limit: 100,
      offset: 0,
    });
    expect(callsFor('OpsOrdersService.ListOrders')).toHaveLength(0);
    expect(callsFor('OpsOrdersService.GetOrder')).toHaveLength(0);
  });

  it('retries connection loading after an error', async () => {
    let attempts = 0;
    mockBindings({
      connections: () => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error('connections offline');
        }
        return [CONNECTION_1];
      },
    });
    renderPage(createClient());
    expect(await screen.findByText('Could not load store connections')).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('EXT-1001')).toBeInTheDocument();
    expect(attempts).toBeGreaterThanOrEqual(2);
  });

  it('loads live orders with connectionId and limit and supports filters and local search', async () => {
    const user = userEvent.setup();
    mockBindings();
    renderPage(createClient());
    expect(await screen.findByText('EXT-1001')).toBeInTheDocument();
    expect(bindingInvokeMock).toHaveBeenCalledWith('OpsStoresService.ListConnections', {
      limit: 100,
      offset: 0,
    });
    expect(bindingInvokeMock).toHaveBeenCalledWith('OpsStoresService.GetPlatformCatalog');
    expect(bindingInvokeMock).toHaveBeenCalledWith('OpsOrdersService.ListOrders', {
      connectionId: 'conn-1',
      limit: 20,
    });
    expect(screen.getByText('USD 12.34')).toBeInTheDocument();
    expect(screen.getByText('Ada Lovelace')).toBeInTheDocument();
    expect(screen.getByText('Paid')).toBeInTheDocument();
    expect(screen.getByText('2026-12-01T10:00:00.000Z')).toBeInTheDocument();

    await chooseOption(user, screen.getByLabelText('Status'), 'Paid');
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsOrdersService.ListOrders', {
        connectionId: 'conn-1',
        status: 'paid',
        limit: 20,
      }),
    );
    await user.type(screen.getByLabelText('Search orders'), 'Ada');
    expect(await screen.findByText('EXT-1001')).toBeInTheDocument();
    expect(
      callsFor('OpsOrdersService.ListOrders').every(
        ([, input]) => (input as Record<string, unknown>).query === undefined,
      ),
    ).toBe(true);
    expect(screen.getByText(/Filters only orders already loaded on this page/)).toBeInTheDocument();
  });

  it('filters connections by platform and requests the matching connection from the first page', async () => {
    const user = userEvent.setup();
    mockBindings({
      connections: [CONNECTION_1, CONNECTION_AMAZON],
      listOrders: (input) => {
        if (input.cursor === 'next-page') {
          return {
            connectionId: 'conn-1',
            platform: 'etsy',
            orders: [ORDER_SUMMARY_2],
            nextCursor: '',
          };
        }
        return {
          connectionId: input.connectionId,
          platform: input.connectionId === 'conn-amazon' ? 'amazon' : 'etsy',
          orders: input.connectionId === 'conn-amazon' ? [ORDER_SUMMARY_2] : [ORDER_SUMMARY],
          nextCursor: input.connectionId === 'conn-1' ? 'next-page' : '',
        };
      },
    });
    renderPage(createClient());
    expect(await screen.findByText('EXT-1001')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsOrdersService.ListOrders', {
        connectionId: 'conn-1',
        limit: 20,
        cursor: 'next-page',
      }),
    );
    expect(await screen.findByText('Page 2')).toBeInTheDocument();

    await user.click(screen.getByLabelText('Platform'));
    expect(await screen.findByRole('option', { name: 'All platforms' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Etsy' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Amazon' })).toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: 'Amazon' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsOrdersService.ListOrders', {
        connectionId: 'conn-amazon',
        limit: 20,
      }),
    );
    const lastInput = callsFor('OpsOrdersService.ListOrders').at(-1)?.[1] as Record<
      string,
      unknown
    >;
    expect(lastInput).toEqual({ connectionId: 'conn-amazon', limit: 20 });
    expect(await screen.findByText('Page 1')).toBeInTheDocument();
    expect(screen.getByLabelText('Store connection')).toHaveTextContent('Amazon Shop');

    await user.click(screen.getByLabelText('Store connection'));
    expect(await screen.findByRole('option', { name: 'Amazon Shop' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Shop One' })).not.toBeInTheDocument();
  });

  it('paginates orders with next, previous, and page size controls', async () => {
    const user = userEvent.setup();
    mockBindings({
      listOrders: (input) => {
        if (input.cursor === 'next-page') {
          return {
            connectionId: 'conn-1',
            platform: 'etsy',
            orders: [ORDER_SUMMARY_2],
            nextCursor: '',
          };
        }
        return {
          connectionId: 'conn-1',
          platform: 'etsy',
          orders: [ORDER_SUMMARY],
          nextCursor: 'next-page',
        };
      },
    });
    renderPage(createClient());
    expect(await screen.findByText('EXT-1001')).toBeInTheDocument();
    expect(screen.getByText('Page 1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled();

    await user.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsOrdersService.ListOrders', {
        connectionId: 'conn-1',
        limit: 20,
        cursor: 'next-page',
      }),
    );
    expect(await screen.findByText('EXT-1002')).toBeInTheDocument();
    expect(screen.queryByText('EXT-1001')).not.toBeInTheDocument();
    expect(screen.getByText('Page 2')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Previous' }));
    await waitFor(() =>
      expect(callsFor('OpsOrdersService.ListOrders').at(-1)?.[1]).toEqual({
        connectionId: 'conn-1',
        limit: 20,
      }),
    );
    expect(await screen.findByText('EXT-1001')).toBeInTheDocument();
    expect(screen.getByText('Page 1')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('EXT-1002')).toBeInTheDocument();
    await chooseOption(user, screen.getByLabelText('Rows per page'), '50');
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsOrdersService.ListOrders', {
        connectionId: 'conn-1',
        limit: 50,
      }),
    );
    expect(await screen.findByText('EXT-1001')).toBeInTheDocument();
    expect(screen.getByText('Page 1')).toBeInTheDocument();
  });

  it('shows a refresh button in the header, refetches on click, and has no create-order action', async () => {
    const user = userEvent.setup();
    mockBindings();
    renderPage(createClient());
    expect(await screen.findByText('EXT-1001')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /create order/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /创建订单/ })).not.toBeInTheDocument();
    const refreshButtons = screen.getAllByRole('button', { name: 'Refresh' });
    expect(refreshButtons).toHaveLength(1);
    const refreshButton = refreshButtons[0];
    if (!refreshButton) {
      throw new Error('refresh button not found');
    }
    const callsBeforeRefresh = callsFor('OpsOrdersService.ListOrders').length;
    await user.click(refreshButton);
    await waitFor(() =>
      expect(callsFor('OpsOrdersService.ListOrders').length).toBeGreaterThan(callsBeforeRefresh),
    );
  });

  it('shows list loading errors with a retry that reloads orders', async () => {
    const user = userEvent.setup();
    let attempts = 0;
    mockBindings({
      listOrders: (input) => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error('orders backend down');
        }
        return {
          connectionId: input.connectionId,
          platform: 'etsy',
          orders: [ORDER_SUMMARY],
          nextCursor: '',
        };
      },
    });
    renderPage(createClient());
    expect(await screen.findByText('Could not load orders')).toBeInTheDocument();
    expect(screen.getByText('orders backend down')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('EXT-1001')).toBeInTheDocument();
    expect(attempts).toBeGreaterThanOrEqual(2);
  });

  it('disables order calls when ordersRead capability is not true', async () => {
    window.history.replaceState(
      null,
      '',
      '#/ops/orders?connectionId=conn-3&externalOrderId=EXT-1001',
    );
    mockBindings({ connections: [CONNECTION_NO_ORDERS] });
    renderPage(createClient());
    expect(await screen.findByText('This connection cannot read orders')).toBeInTheDocument();
    expect(screen.getByText(/does not have order read capability/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Status')).not.toBeInTheDocument();
    expect(callsFor('OpsOrdersService.ListOrders')).toHaveLength(0);
    expect(callsFor('OpsOrdersService.GetOrder')).toHaveLength(0);
    expect(callsFor('OpsSuppliersService.GetOrderSupplierLink')).toHaveLength(0);
  });

  it('loads order detail with items, identifiers, address fields, and the logistics link', async () => {
    const user = userEvent.setup();
    mockBindings();
    renderPage(createClient());
    await screen.findByText('EXT-1001');
    await user.click(screen.getByRole('button', { name: 'View details for order EXT-1001' }));
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsOrdersService.GetOrder', {
        connectionId: 'conn-1',
        externalOrderId: 'EXT-1001',
      }),
    );
    const itemsTable = await screen.findByRole('table', { name: 'Order items' });
    expect(within(itemsTable).getByText('Ceramic mug')).toBeInTheDocument();
    expect(within(itemsTable).getByText(/SKU: MUG-01/)).toBeInTheDocument();
    expect(within(itemsTable).getByText('Listing ID: listing-1')).toBeInTheDocument();
    expect(within(itemsTable).getByText(/item-1/)).toBeInTheDocument();
    expect(within(itemsTable).getByText('line-1')).toBeInTheDocument();
    expect(within(itemsTable).getByText('USD 4.50')).toBeInTheDocument();
    expect(within(itemsTable).getByText('USD 9.00')).toBeInTheDocument();
    expect(within(itemsTable).getByText('listing_id: listing-123')).toBeInTheDocument();
    expect(within(itemsTable).getByText('sku: MUG-01')).toBeInTheDocument();
    expect(screen.getByText('123 Secret Street')).toBeInTheDocument();
    expect(screen.getByText('Apt 4')).toBeInTheDocument();
    expect(screen.getByText('London')).toBeInTheDocument();
    expect(screen.getByText('Greater London')).toBeInTheDocument();
    expect(screen.getByText('SW1A 1AA')).toBeInTheDocument();
    expect(screen.getByText('GB')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View logistics' })).toHaveAttribute(
      'href',
      '#/ops/logistics?connectionId=conn-1&externalOrderId=EXT-1001',
    );
    expect(screen.getByText(/stored only as a local overlay/)).toBeInTheDocument();
    expect(bindingInvokeMock).toHaveBeenCalledWith('OpsSuppliersService.GetOrderSupplierLink', {
      connectionId: 'conn-1',
      externalOrderId: 'EXT-1001',
    });
    expect(bindingInvokeMock).toHaveBeenCalledWith('OpsSuppliersService.ListSuppliers', {
      limit: 100,
    });
    expect(await screen.findByText('No supplier linked yet.')).toBeInTheDocument();
  });

  it('retries order detail loading after an error', async () => {
    const user = userEvent.setup();
    let attempts = 0;
    mockBindings({
      detail: () => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error('detail unavailable');
        }
        return ORDER_DETAIL;
      },
    });
    renderPage(createClient());
    await screen.findByText('EXT-1001');
    await user.click(screen.getByRole('button', { name: 'View details for order EXT-1001' }));
    expect(await screen.findByText('Could not load order details')).toBeInTheDocument();
    expect(screen.getByText('detail unavailable')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('table', { name: 'Order items' })).toBeInTheDocument();
    expect(attempts).toBeGreaterThanOrEqual(2);
  });

  it('loads deep-linked orders from hash query parameters and reacts to hashchange', async () => {
    const user = userEvent.setup();
    window.history.replaceState(
      null,
      '',
      '#/ops/orders?connectionId=conn-2&externalOrderId=EXT-2002',
    );
    mockBindings({
      connections: [CONNECTION_1, CONNECTION_2],
      listOrders: (input) => ({
        connectionId: input.connectionId,
        platform: 'etsy',
        orders: input.connectionId === 'conn-2' ? [ORDER_SUMMARY_2] : [ORDER_SUMMARY],
        nextCursor: '',
      }),
      detail: (input) =>
        input.externalOrderId === 'EXT-2002'
          ? detailFor('EXT-2002', 'Deep link item', 'Grace Hopper')
          : ORDER_DETAIL,
    });
    renderPage(createClient());
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsOrdersService.ListOrders', {
        connectionId: 'conn-2',
        limit: 20,
      }),
    );
    expect(await screen.findByRole('table', { name: 'Order items' })).toBeInTheDocument();
    expect(await screen.findByText('Deep link item')).toBeInTheDocument();
    expect(bindingInvokeMock).toHaveBeenCalledWith('OpsOrdersService.GetOrder', {
      connectionId: 'conn-2',
      externalOrderId: 'EXT-2002',
    });

    act(() => {
      window.history.replaceState(
        null,
        '',
        '#/ops/orders?connectionId=conn-1&externalOrderId=EXT-1001',
      );
      window.dispatchEvent(new Event('hashchange'));
    });
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsOrdersService.ListOrders', {
        connectionId: 'conn-1',
        limit: 20,
      }),
    );
    expect(await screen.findByText('Ceramic mug')).toBeInTheDocument();
    expect(bindingInvokeMock).toHaveBeenCalledWith('OpsOrdersService.GetOrder', {
      connectionId: 'conn-1',
      externalOrderId: 'EXT-1001',
    });
    await waitFor(() => expect(screen.queryByText('Deep link item')).not.toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'Close details' }));
    await waitFor(() => expect(screen.queryByText('Ceramic mug')).not.toBeInTheDocument());
  });

  it('clears the platform filter when hashchange targets a connection on another platform', async () => {
    const user = userEvent.setup();
    mockBindings({
      connections: [CONNECTION_1, CONNECTION_AMAZON],
      listOrders: (input) => ({
        connectionId: input.connectionId,
        platform: input.connectionId === 'conn-amazon' ? 'amazon' : 'etsy',
        orders: input.connectionId === 'conn-amazon' ? [ORDER_SUMMARY_2] : [ORDER_SUMMARY],
        nextCursor: '',
      }),
    });
    renderPage(createClient());
    expect(await screen.findByText('EXT-1001')).toBeInTheDocument();

    await chooseOption(user, screen.getByLabelText('Platform'), 'Amazon');
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsOrdersService.ListOrders', {
        connectionId: 'conn-amazon',
        limit: 20,
      }),
    );
    expect(await screen.findByText('EXT-1002')).toBeInTheDocument();

    act(() => {
      window.history.replaceState(null, '', '#/ops/orders?connectionId=conn-1');
      window.dispatchEvent(new Event('hashchange'));
    });
    expect(await screen.findByText('EXT-1001')).toBeInTheDocument();
    expect(screen.getByLabelText('Platform')).toHaveTextContent('All platforms');
    expect(screen.getByLabelText('Store connection')).toHaveTextContent('Shop One');
    expect(screen.queryByText(/does not exist or is unavailable/)).not.toBeInTheDocument();
  });

  it('shows a platform empty state and clears the hash when selecting a platform without connections', async () => {
    const user = userEvent.setup();
    window.history.replaceState(
      null,
      '',
      '#/ops/orders?connectionId=conn-1&externalOrderId=EXT-1001',
    );
    mockBindings({
      connections: [CONNECTION_1],
      listOrders: (input) => ({
        connectionId: input.connectionId,
        platform: 'etsy',
        orders: [ORDER_SUMMARY],
        nextCursor: '',
      }),
    });
    renderPage(createClient());
    expect(await screen.findByText('EXT-1001')).toBeInTheDocument();
    expect(window.location.hash).toContain('externalOrderId=EXT-1001');

    await chooseOption(user, screen.getByLabelText('Platform'), 'Amazon');
    expect(
      await screen.findByText(
        'No connected stores for this platform yet. Switch platforms or connect a store on the Stores page.',
      ),
    ).toBeInTheDocument();
    expect(window.location.hash).toBe('#/ops/orders');
    expect(screen.queryByText('Ceramic mug')).not.toBeInTheDocument();
    const listCalls = callsFor('OpsOrdersService.ListOrders').map(([, input]) => input);
    expect(listCalls.some((input) => (input as Record<string, unknown>).connectionId === '')).toBe(
      false,
    );
  });

  it('clears the selected order and hash externalOrderId when paging or changing page size', async () => {
    const user = userEvent.setup();
    mockBindings({
      listOrders: (input) => {
        if (input.cursor === 'next-page') {
          return {
            connectionId: 'conn-1',
            platform: 'etsy',
            orders: [ORDER_SUMMARY_2],
            nextCursor: '',
          };
        }
        return {
          connectionId: 'conn-1',
          platform: 'etsy',
          orders: [ORDER_SUMMARY],
          nextCursor: 'next-page',
        };
      },
    });
    renderPage(createClient());
    expect(await screen.findByText('EXT-1001')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'View details for order EXT-1001' }));
    expect(await screen.findByText('Ceramic mug')).toBeInTheDocument();
    expect(window.location.hash).toContain('externalOrderId=EXT-1001');

    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('EXT-1002')).toBeInTheDocument();
    await waitFor(() => expect(window.location.hash).toBe('#/ops/orders?connectionId=conn-1'));
    await waitFor(() => expect(screen.queryByText('Ceramic mug')).not.toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'View details for order EXT-1002' }));
    expect(await screen.findByText('Ceramic mug')).toBeInTheDocument();
    expect(window.location.hash).toContain('externalOrderId=EXT-1002');

    await user.click(screen.getByRole('button', { name: 'Previous' }));
    expect(await screen.findByText('EXT-1001')).toBeInTheDocument();
    await waitFor(() => expect(window.location.hash).toBe('#/ops/orders?connectionId=conn-1'));
    expect(screen.queryByText('Ceramic mug')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('EXT-1002')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'View details for order EXT-1002' }));
    expect(await screen.findByText('Ceramic mug')).toBeInTheDocument();

    await chooseOption(user, screen.getByRole('combobox', { name: 'Rows per page' }), '50');
    await waitFor(() => {
      const calls = callsFor('OpsOrdersService.ListOrders');
      expect(calls[calls.length - 1]?.[1]).toEqual({ connectionId: 'conn-1', limit: 50 });
    });
    expect(await screen.findByText('EXT-1001')).toBeInTheDocument();
    await waitFor(() => expect(window.location.hash).toBe('#/ops/orders?connectionId=conn-1'));
    expect(screen.queryByText('Ceramic mug')).not.toBeInTheDocument();
  });

  it('keeps pagination visible while loading, on errors, and when local search has no match', async () => {
    const user = userEvent.setup();
    let failPageTwo = true;
    mockBindings({
      listOrders: (input) => {
        if (input.cursor === 'next-page') {
          if (failPageTwo) {
            return Promise.reject(new Error('page two offline'));
          }
          return {
            connectionId: 'conn-1',
            platform: 'etsy',
            orders: [],
            nextCursor: '',
          };
        }
        return {
          connectionId: 'conn-1',
          platform: 'etsy',
          orders: [ORDER_SUMMARY],
          nextCursor: 'next-page',
        };
      },
    });
    renderPage(createClient());
    expect(await screen.findByText('EXT-1001')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Could not load orders')).toBeInTheDocument();
    expect(screen.getByText('Page 2')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous' })).toBeEnabled();

    await user.click(screen.getByRole('button', { name: 'Previous' }));
    expect(await screen.findByText('Page 1')).toBeInTheDocument();
    expect(await screen.findByText('EXT-1001')).toBeInTheDocument();

    await user.type(screen.getByLabelText('Search orders'), 'no-such-order');
    expect(await screen.findByText('No orders yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled();

    failPageTwo = false;
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('No orders yet')).toBeInTheDocument();
    expect(screen.getByText('Page 2')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous' })).toBeEnabled();
  });

  it('renders pagination while the first orders page is loading', async () => {
    let resolveOrders!: (value: unknown) => void;
    const pending = new Promise((resolve) => {
      resolveOrders = resolve;
    });
    mockBindings({
      listOrders: () => pending,
    });
    renderPage(createClient());
    expect(await screen.findByRole('status', { name: 'Loading orders…' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Next' })).toBeInTheDocument();

    await act(async () => {
      resolveOrders({
        connectionId: 'conn-1',
        platform: 'etsy',
        orders: [],
        nextCursor: '',
      });
    });
    expect(await screen.findByText('No orders yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous' })).toBeInTheDocument();
  });

  it('clears the previous detail when switching connections', async () => {
    const user = userEvent.setup();
    mockBindings({
      connections: [CONNECTION_1, CONNECTION_2],
      listOrders: (input) => ({
        connectionId: input.connectionId,
        platform: 'etsy',
        orders: input.connectionId === 'conn-2' ? [ORDER_SUMMARY_2] : [ORDER_SUMMARY],
        nextCursor: '',
      }),
    });
    renderPage(createClient());
    await screen.findByText('EXT-1001');
    await user.click(screen.getByRole('button', { name: 'View details for order EXT-1001' }));
    expect(await screen.findByText('Ceramic mug')).toBeInTheDocument();
    await chooseOption(user, screen.getByLabelText('Store connection'), 'Shop Two');
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsOrdersService.ListOrders', {
        connectionId: 'conn-2',
        limit: 20,
      }),
    );
    await waitFor(() => expect(screen.queryByText('Ceramic mug')).not.toBeInTheDocument());
    expect(await screen.findByText('EXT-1002')).toBeInTheDocument();
  });

  it('links a supplier with exact minor cost when no link exists yet', async () => {
    const user = userEvent.setup();
    mockBindings({ supplierLink: null });
    renderPage(createClient());
    await screen.findByText('EXT-1001');
    await user.click(screen.getByRole('button', { name: 'View details for order EXT-1001' }));
    expect(await screen.findByText('No supplier linked yet.')).toBeInTheDocument();
    await chooseOption(user, screen.getByLabelText('Supplier'), 'Shenzhen Example Co.');
    const statusInput = screen.getByLabelText('Purchase status');
    await user.clear(statusInput);
    await user.type(statusInput, 'ordered');
    await user.type(screen.getByLabelText('Purchase cost'), '4.50');
    await user.type(screen.getByLabelText('Note'), 'fragile');
    await user.click(screen.getByRole('button', { name: 'Save link' }));
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsSuppliersService.LinkOrderSupplier', {
        connectionId: 'conn-1',
        externalOrderId: 'EXT-1001',
        supplierId: 'supplier-1',
        purchaseStatus: 'ordered',
        purchaseCostMinor: 450,
        currency: 'USD',
        note: 'fragile',
      }),
    );
    expect(await screen.findByText('Supplier linked')).toBeInTheDocument();
    expect(
      await screen.findByText(/Order EXT-1001 is linked to Shenzhen Example Co/),
    ).toBeInTheDocument();
    expect(screen.getByText('Linked supplier')).toBeInTheDocument();
    expect(screen.getAllByText('USD 4.50').length).toBeGreaterThan(0);
  });

  it('prefills an existing supplier link and preserves original purchase cost from exact minor input', async () => {
    const user = userEvent.setup();
    mockBindings({
      supplierLink: {
        connectionId: 'conn-1',
        externalOrderId: 'EXT-1001',
        supplierId: 'supplier-1',
        purchaseStatus: 'ordered',
        purchaseCostMinor: 1234,
        currency: 'EUR',
        note: 'old note',
        updatedAt: '2026-12-17T00:00:00.000Z',
      },
    });
    renderPage(createClient());
    await screen.findByText('EXT-1001');
    await user.click(screen.getByRole('button', { name: 'View details for order EXT-1001' }));
    expect(await screen.findByDisplayValue('12.34')).toBeInTheDocument();
    expect(screen.getByLabelText('Purchase status')).toHaveValue('ordered');
    expect(screen.getByLabelText('Currency')).toHaveValue('EUR');
    expect(screen.getByLabelText('Note')).toHaveValue('old note');
    expect(screen.getByText('EUR 12.34')).toBeInTheDocument();
    expect(screen.getByText('2026-12-17T00:00:00.000Z')).toBeInTheDocument();

    await user.clear(screen.getByLabelText('Purchase cost'));
    await user.clear(screen.getByLabelText('Note'));
    await user.type(screen.getByLabelText('Note'), 'updated note');
    await user.click(screen.getByRole('button', { name: 'Save link' }));
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsSuppliersService.LinkOrderSupplier', {
        connectionId: 'conn-1',
        externalOrderId: 'EXT-1001',
        supplierId: 'supplier-1',
        purchaseStatus: 'ordered',
        purchaseCostMinor: 1234,
        currency: 'EUR',
        note: 'updated note',
      }),
    );
    expect(await screen.findByText('Supplier linked')).toBeInTheDocument();
  });

  it('explicitly clears purchase cost by sending null', async () => {
    const user = userEvent.setup();
    mockBindings({
      supplierLink: {
        connectionId: 'conn-1',
        externalOrderId: 'EXT-1001',
        supplierId: 'supplier-1',
        purchaseStatus: 'ordered',
        purchaseCostMinor: 1234,
        currency: 'EUR',
        note: 'old note',
        updatedAt: '2026-12-17T00:00:00.000Z',
      },
    });
    renderPage(createClient());
    await screen.findByText('EXT-1001');
    await user.click(screen.getByRole('button', { name: 'View details for order EXT-1001' }));
    expect(await screen.findByDisplayValue('12.34')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clear cost' }));
    expect(screen.getByLabelText('Purchase cost')).toHaveValue('');
    expect(screen.getByText('Saving will clear the linked purchase cost.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save link' }));
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsSuppliersService.LinkOrderSupplier', {
        connectionId: 'conn-1',
        externalOrderId: 'EXT-1001',
        supplierId: 'supplier-1',
        purchaseStatus: 'ordered',
        purchaseCostMinor: null,
        currency: 'EUR',
        note: 'old note',
      }),
    );
    expect(await screen.findByText('Supplier linked')).toBeInTheDocument();
  });

  it('keeps supplier form values when saving the link fails', async () => {
    const user = userEvent.setup();
    mockBindings({
      supplierLink: null,
      linkOrder: () => {
        throw new Error('Bearer super-secret-token was rejected');
      },
    });
    renderPage(createClient());
    await screen.findByText('EXT-1001');
    await user.click(screen.getByRole('button', { name: 'View details for order EXT-1001' }));
    expect(await screen.findByText('No supplier linked yet.')).toBeInTheDocument();
    await chooseOption(user, screen.getByLabelText('Supplier'), 'Shenzhen Example Co.');
    await user.type(screen.getByLabelText('Note'), 'keep me');
    await user.click(screen.getByRole('button', { name: 'Save link' }));
    expect(await screen.findByText('Bearer [REDACTED] was rejected')).toBeInTheDocument();
    expect(screen.queryByText(/super-secret-token/)).not.toBeInTheDocument();
    expect(screen.getByLabelText('Note')).toHaveValue('keep me');
    expect(screen.getByLabelText('Supplier')).toHaveTextContent('Shenzhen Example Co.');
    expect(screen.getByRole('button', { name: 'Save link' })).toBeInTheDocument();
  });

  it('shows supplier list errors with a retry inside order detail', async () => {
    const user = userEvent.setup();
    let attempts = 0;
    mockBindings({
      supplierLink: null,
      suppliers: () => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error('suppliers down');
        }
        return [SUPPLIER];
      },
    });
    renderPage(createClient());
    await screen.findByText('EXT-1001');
    await user.click(screen.getByRole('button', { name: 'View details for order EXT-1001' }));
    expect(await screen.findByText('Could not load the supplier list.')).toBeInTheDocument();
    expect(screen.getByText('suppliers down')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(attempts).toBeGreaterThanOrEqual(2));
    expect(await screen.findByLabelText('Supplier')).toBeInTheDocument();
  });

  it('does not fall back to the first connection when the hash connectionId is missing', async () => {
    const user = userEvent.setup();
    window.history.replaceState(
      null,
      '',
      '#/ops/orders?connectionId=missing-conn&externalOrderId=EXT-1001',
    );
    mockBindings({ connections: [CONNECTION_1] });
    renderPage(createClient());

    expect(
      await screen.findByText('The linked store connection does not exist or is unavailable'),
    ).toBeInTheDocument();
    expect(screen.getByText(/missing-conn/)).toBeInTheDocument();
    expect(callsFor('OpsOrdersService.ListOrders')).toHaveLength(0);
    expect(callsFor('OpsOrdersService.GetOrder')).toHaveLength(0);
    expect(callsFor('OpsSuppliersService.GetOrderSupplierLink')).toHaveLength(0);
    expect(screen.queryByText('EXT-1001')).not.toBeInTheDocument();

    await chooseOption(user, screen.getByLabelText('Store connection'), 'Shop One');
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsOrdersService.ListOrders', {
        connectionId: 'conn-1',
        limit: 20,
      }),
    );
    expect(callsFor('OpsOrdersService.GetOrder')).toHaveLength(0);
  });

  it('passes since as RFC3339 and omits it when the date input is cleared', async () => {
    mockBindings();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    renderPage(client);
    await screen.findByText('EXT-1001');

    expect(toSinceRfc3339('')).toBeUndefined();
    expect(toSinceRfc3339('   ')).toBeUndefined();
    expect(toSinceRfc3339('2026-12-01')).toBe('2026-12-01T00:00:00Z');

    fireEvent.change(screen.getByLabelText('Since date'), { target: { value: '2026-12-01' } });
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsOrdersService.ListOrders', {
        connectionId: 'conn-1',
        limit: 20,
        since: '2026-12-01T00:00:00Z',
      }),
    );

    fireEvent.change(screen.getByLabelText('Since date'), { target: { value: '' } });
    await waitFor(() =>
      expect(callsFor('OpsOrdersService.ListOrders').at(-1)?.[1]).toEqual({
        connectionId: 'conn-1',
        limit: 20,
      }),
    );
  });

  it('disables order detail entry and deep links without calling GetOrder when ordersDetail is false', async () => {
    const noDetail = {
      ...CONNECTION_1,
      id: 'conn-4',
      shopExternalId: 'shop-4',
      shopName: 'No Detail Shop',
      capabilities: { ...CONNECTION_1.capabilities, ordersDetail: false },
    };
    window.history.replaceState(
      null,
      '',
      '#/ops/orders?connectionId=conn-4&externalOrderId=EXT-1001',
    );
    mockBindings({ connections: [noDetail] });
    renderPage(createClient());

    expect(
      await screen.findByText('This connection cannot load order details'),
    ).toBeInTheDocument();
    expect(screen.getByText(/does not have order detail capability/)).toBeInTheDocument();
    expect(await screen.findByText('EXT-1001')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View details for order EXT-1001' })).toBeDisabled();
    expect(callsFor('OpsOrdersService.GetOrder')).toHaveLength(0);
    expect(callsFor('OpsSuppliersService.GetOrderSupplierLink')).toHaveLength(0);
  });
});
