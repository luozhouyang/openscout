import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { OrdersPage, readOrderIdFromHash } from '../../../src/features/ops/orders/page';
import { I18nProvider } from '../../../src/i18n';
import { chooseOption } from '../../../src/test-support/select';

const { bindingInvokeMock } = vi.hoisted(() => ({
  bindingInvokeMock: vi.fn(),
}));

vi.mock('../../../src/lib/bindings', async () => {
  const { createBindingsMock } = await import('../../../src/test-support/bindings-mock');
  return createBindingsMock((path: string, ...args: unknown[]) => bindingInvokeMock(path, ...args));
});

const SUPPLIER = {
  id: 'supplier-1',
  name: 'Shenzhen Example Co.',
  platform: 'Alibaba',
  contact: 'sales@example.com',
  country: 'CN',
  url: 'https://example.com/supplier-1',
  minimumOrderQuantity: 100,
  leadTimeDays: 21,
  metadataJson: '{}',
};

const ORDER_SUMMARY = {
  id: 'order-1',
  connectionId: 'connection-1',
  externalOrderId: 'EXT-1001',
  status: 'paid',
  currency: 'USD',
  subtotalMinor: 900,
  shippingMinor: 234,
  taxMinor: 100,
  totalMinor: 1234,
  buyerName: 'Ada Lovelace',
  shippingAddressJson: '',
  placedAt: '2026-12-01T10:00:00.000Z',
  syncedAt: '2026-12-01T10:05:00.000Z',
  createdAt: '2026-12-01T10:05:00.000Z',
  updatedAt: '2026-12-01T10:05:00.000Z',
  items: [],
};

const ORDER_DETAIL = {
  ...ORDER_SUMMARY,
  shippingAddressJson: JSON.stringify({
    name: 'Ada Lovelace',
    line1: '123 Secret Street',
    city: 'London',
    state: 'Greater London',
    country: 'GB',
    phone: '+44 1234 567890',
  }),
  items: [
    {
      id: 'item-1',
      orderId: 'order-1',
      externalLineId: 'line-1',
      opsProductId: null,
      title: 'Ceramic mug',
      sku: 'MUG-01',
      quantity: 2,
      unitPriceMinor: 450,
      costMinor: null,
    },
  ],
};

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

function mockBindings(options: { orders: unknown[]; detail?: unknown; link?: unknown }) {
  bindingInvokeMock.mockImplementation((path: string, ...args: unknown[]) => {
    if (path === 'OpsOrdersService.ListOrders') {
      return Promise.resolve({ orders: options.orders });
    }
    if (path === 'OpsOrdersService.GetOrder') {
      return Promise.resolve(options.detail ?? ORDER_DETAIL);
    }
    if (path === 'OpsSuppliersService.ListSuppliers') {
      return Promise.resolve({ suppliers: [SUPPLIER] });
    }
    if (path === 'OpsSuppliersService.LinkOrderSupplier') {
      const input = args[0] as Record<string, unknown>;
      return Promise.resolve(options.link ?? { ...input, updatedAt: '2026-12-18T00:00:00.000Z' });
    }
    return Promise.reject(new Error(`Unexpected binding call: ${path}`));
  });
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

describe('readOrderIdFromHash', () => {
  it('parses an order id from the /ops/orders/:id deep link path', () => {
    expect(readOrderIdFromHash('#/ops/orders/order-1')).toBe('order-1');
    expect(readOrderIdFromHash('#/ops/orders/order%201')).toBe('order 1');
    expect(readOrderIdFromHash('#/ops/orders')).toBeUndefined();
    expect(readOrderIdFromHash('#/ops/orders/')).toBeUndefined();
    expect(readOrderIdFromHash('#/ops/logistics?orderId=order-1')).toBeUndefined();
  });
});

describe('OrdersPage', () => {
  it('shows an honest empty state and never fabricates orders', async () => {
    mockBindings({ orders: [] });
    renderPage(createClient());

    expect(await screen.findByText('No orders yet')).toBeInTheDocument();
    expect(bindingInvokeMock).toHaveBeenCalledWith('OpsOrdersService.ListOrders', {
      limit: 100,
      offset: 0,
    });
    expect(screen.queryByRole('table', { name: 'Orders' })).not.toBeInTheDocument();
  });

  it('lists orders and loads item amounts and a redacted shipping summary in detail', async () => {
    const user = userEvent.setup();
    mockBindings({ orders: [ORDER_SUMMARY] });
    renderPage(createClient());

    expect(await screen.findByText('EXT-1001')).toBeInTheDocument();
    expect(screen.getByText('USD 12.34')).toBeInTheDocument();
    expect(screen.getByText('Ada Lovelace')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'View details for order EXT-1001' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsOrdersService.GetOrder', {
        id: 'order-1',
      }),
    );
    const itemsTable = await screen.findByRole('table', { name: 'Order items' });
    expect(within(itemsTable).getByText('Ceramic mug')).toBeInTheDocument();
    expect(within(itemsTable).getByText('MUG-01')).toBeInTheDocument();
    expect(within(itemsTable).getByText('USD 4.50')).toBeInTheDocument();
    expect(within(itemsTable).getByText('USD 9.00')).toBeInTheDocument();
    expect(screen.getByText('London, Greater London, GB')).toBeInTheDocument();
    expect(screen.queryByText(/Secret Street/)).not.toBeInTheDocument();
    expect(screen.queryByText(/\+44/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View logistics' })).toHaveAttribute(
      'href',
      '#/ops/logistics?orderId=order-1',
    );
  });

  it('safely reports invalid shipping JSON instead of rendering the raw value', async () => {
    const user = userEvent.setup();
    mockBindings({
      orders: [ORDER_SUMMARY],
      detail: { ...ORDER_DETAIL, shippingAddressJson: '{not valid json' },
    });
    renderPage(createClient());

    await screen.findByText('EXT-1001');
    await user.click(screen.getByRole('button', { name: 'View details for order EXT-1001' }));

    expect(
      await screen.findByText('Shipping details could not be parsed and are hidden.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/not valid json/)).not.toBeInTheDocument();
    expect(screen.queryByText('None')).not.toBeInTheDocument();
  });

  it('passes status and search filters to ListOrders', async () => {
    const user = userEvent.setup();
    mockBindings({ orders: [ORDER_SUMMARY] });
    renderPage(createClient());

    await screen.findByText('EXT-1001');
    await chooseOption(user, screen.getByLabelText('Status'), 'Paid');
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsOrdersService.ListOrders', {
        status: 'paid',
        limit: 100,
        offset: 0,
      }),
    );

    await user.type(screen.getByLabelText('Search orders'), 'MUG');
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsOrdersService.ListOrders', {
        status: 'paid',
        query: 'MUG',
        limit: 100,
        offset: 0,
      }),
    );
  });

  it('links a supplier with exact minor-unit cost and shows the saved link', async () => {
    const user = userEvent.setup();
    mockBindings({ orders: [ORDER_SUMMARY] });
    renderPage(createClient());

    await screen.findByText('EXT-1001');
    await user.click(screen.getByRole('button', { name: 'View details for order EXT-1001' }));
    await screen.findByText('Ceramic mug');
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsSuppliersService.ListSuppliers', {
        limit: 100,
      }),
    );

    await chooseOption(user, screen.getByLabelText('Supplier'), 'Shenzhen Example Co.');
    const statusInput = screen.getByLabelText('Purchase status');
    await user.clear(statusInput);
    await user.type(statusInput, 'ordered');
    await user.type(screen.getByLabelText('Purchase cost'), '4.5');
    await user.type(screen.getByLabelText('Note'), 'first batch');
    await user.click(screen.getByRole('button', { name: 'Save link' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsSuppliersService.LinkOrderSupplier', {
        orderId: 'order-1',
        supplierId: 'supplier-1',
        purchaseStatus: 'ordered',
        purchaseCostMinor: 450,
        currency: 'USD',
        note: 'first batch',
      }),
    );
    expect(await screen.findByText('Supplier linked')).toBeInTheDocument();
    expect(
      screen.getByText(/Order EXT-1001 is linked to Shenzhen Example Co\./),
    ).toBeInTheDocument();
    expect(screen.getAllByText('USD 4.50').length).toBeGreaterThanOrEqual(2);
  });

  it('loads order detail from a deep-linked /ops/orders/:id hash', async () => {
    window.history.replaceState(null, '', '#/ops/orders/order-1');
    mockBindings({ orders: [ORDER_SUMMARY] });
    renderPage(createClient());

    expect(await screen.findByText('Ceramic mug')).toBeInTheDocument();
    expect(bindingInvokeMock).toHaveBeenCalledWith('OpsOrdersService.GetOrder', {
      id: 'order-1',
    });
    const listTable = await screen.findByRole('table', { name: 'Orders' });
    const row = within(listTable).getByText('EXT-1001').closest('tr');
    expect(row).toHaveAttribute('data-state', 'selected');
  });

  it('prefills linked purchase cost exactly and keeps it when only the note changes', async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, '', '#/ops/orders/order-1');
    mockBindings({
      orders: [ORDER_SUMMARY],
      detail: {
        ...ORDER_DETAIL,
        supplierLink: {
          orderId: 'order-1',
          supplierId: 'supplier-1',
          purchaseStatus: 'ordered',
          purchaseCostMinor: 450,
          currency: 'USD',
          note: 'old note',
          updatedAt: '2026-12-18T00:00:00.000Z',
        },
      },
    });
    renderPage(createClient());

    await screen.findByText('Ceramic mug');
    expect(screen.getByLabelText('Purchase cost')).toHaveValue('4.50');

    const note = screen.getByLabelText('Note');
    await user.clear(note);
    await user.type(note, 'updated note');
    await user.click(screen.getByRole('button', { name: 'Save link' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsSuppliersService.LinkOrderSupplier', {
        orderId: 'order-1',
        supplierId: 'supplier-1',
        purchaseStatus: 'ordered',
        purchaseCostMinor: 450,
        currency: 'USD',
        note: 'updated note',
      }),
    );
  });

  it('preserves existing cost when the cost input is emptied without explicit clear', async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, '', '#/ops/orders/order-1');
    mockBindings({
      orders: [ORDER_SUMMARY],
      detail: {
        ...ORDER_DETAIL,
        supplierLink: {
          orderId: 'order-1',
          supplierId: 'supplier-1',
          purchaseStatus: 'ordered',
          purchaseCostMinor: 1999,
          currency: 'USD',
          note: 'old note',
          updatedAt: '2026-12-18T00:00:00.000Z',
        },
      },
    });
    renderPage(createClient());

    await screen.findByText('Ceramic mug');
    expect(screen.getByLabelText('Purchase cost')).toHaveValue('19.99');
    await user.clear(screen.getByLabelText('Purchase cost'));
    await user.click(screen.getByRole('button', { name: 'Save link' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsSuppliersService.LinkOrderSupplier', {
        orderId: 'order-1',
        supplierId: 'supplier-1',
        purchaseStatus: 'ordered',
        purchaseCostMinor: 1999,
        currency: 'USD',
        note: 'old note',
      }),
    );
  });

  it('clears an existing supplier cost only through the explicit clear control', async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, '', '#/ops/orders/order-1');
    mockBindings({
      orders: [ORDER_SUMMARY],
      detail: {
        ...ORDER_DETAIL,
        supplierLink: {
          orderId: 'order-1',
          supplierId: 'supplier-1',
          purchaseStatus: 'ordered',
          purchaseCostMinor: 450,
          currency: 'USD',
          note: 'old note',
          updatedAt: '2026-12-18T00:00:00.000Z',
        },
      },
    });
    renderPage(createClient());

    await screen.findByText('Ceramic mug');
    await user.click(screen.getByRole('button', { name: 'Clear cost' }));
    expect(screen.getByLabelText('Purchase cost')).toHaveValue('');
    await user.click(screen.getByRole('button', { name: 'Save link' }));

    await waitFor(() => {
      const call = bindingInvokeMock.mock.calls.find(
        ([path]) => path === 'OpsSuppliersService.LinkOrderSupplier',
      );
      expect(call).toBeDefined();
      const input = call?.[1] as Record<string, unknown>;
      expect(input).not.toHaveProperty('purchaseCostMinor');
    });
  });

  it('restores a persisted supplierLink per order across order switches and detail refreshes', async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, '', '#/ops/orders/order-1');
    const ORDER_2 = {
      ...ORDER_SUMMARY,
      id: 'order-2',
      externalOrderId: 'EXT-2002',
    };
    let order1DetailCalls = 0;
    bindingInvokeMock.mockImplementation((path: string, ...args: unknown[]) => {
      if (path === 'OpsOrdersService.ListOrders') {
        return Promise.resolve({ orders: [ORDER_SUMMARY, ORDER_2] });
      }
      if (path === 'OpsOrdersService.GetOrder') {
        const id = (args[0] as { id: string }).id;
        if (id === 'order-1') {
          order1DetailCalls += 1;
          if (order1DetailCalls === 1) {
            return Promise.resolve({
              ...ORDER_DETAIL,
              supplierLink: {
                orderId: 'order-1',
                supplierId: 'supplier-1',
                purchaseStatus: 'ordered',
                purchaseCostMinor: 450,
                currency: 'USD',
                note: 'persisted note',
                updatedAt: '2026-12-18T00:00:00.000Z',
              },
            });
          }
          return Promise.resolve({ ...ORDER_DETAIL, supplierLink: null });
        }
        return Promise.resolve({
          ...ORDER_DETAIL,
          id: 'order-2',
          externalOrderId: 'EXT-2002',
          items: [],
          supplierLink: null,
        });
      }
      if (path === 'OpsSuppliersService.ListSuppliers') {
        return Promise.resolve({ suppliers: [SUPPLIER] });
      }
      if (path === 'OpsSuppliersService.LinkOrderSupplier') {
        return Promise.resolve(args[0]);
      }
      return Promise.reject(new Error(`Unexpected binding call: ${path}`));
    });
    renderPage(createClient());

    await screen.findByText('Ceramic mug');
    expect(screen.getByLabelText('Purchase status')).toHaveValue('ordered');
    expect(screen.getByLabelText('Purchase cost')).toHaveValue('4.50');
    expect(screen.getByLabelText('Note')).toHaveValue('persisted note');

    await user.click(screen.getByRole('button', { name: 'View details for order EXT-2002' }));
    const secondStatus = await screen.findByLabelText('Purchase status');
    expect(secondStatus).toHaveValue('pending');
    expect(screen.getByLabelText('Purchase cost')).toHaveValue('');

    await user.click(screen.getByRole('button', { name: 'View details for order EXT-1001' }));
    await screen.findByText('Ceramic mug');
    await waitFor(() => expect(screen.getByLabelText('Purchase cost')).toHaveValue('4.50'));
    expect(screen.getByLabelText('Purchase status')).toHaveValue('ordered');
    expect(screen.getByLabelText('Note')).toHaveValue('persisted note');
  });

  it('shows a supplier list error and retries loading suppliers', async () => {
    const user = userEvent.setup();
    let supplierAttempts = 0;
    bindingInvokeMock.mockImplementation((path: string, ...args: unknown[]) => {
      if (path === 'OpsOrdersService.ListOrders') {
        return Promise.resolve({ orders: [ORDER_SUMMARY] });
      }
      if (path === 'OpsOrdersService.GetOrder') {
        return Promise.resolve(ORDER_DETAIL);
      }
      if (path === 'OpsSuppliersService.ListSuppliers') {
        supplierAttempts += 1;
        if (supplierAttempts === 1) {
          return Promise.reject(new Error('supplier backend down'));
        }
        return Promise.resolve({ suppliers: [SUPPLIER] });
      }
      if (path === 'OpsSuppliersService.LinkOrderSupplier') {
        return Promise.resolve(args[0]);
      }
      return Promise.reject(new Error(`Unexpected binding call: ${path}`));
    });
    renderPage(createClient());

    await screen.findByText('EXT-1001');
    await user.click(screen.getByRole('button', { name: 'View details for order EXT-1001' }));
    expect(await screen.findByText('supplier backend down')).toBeInTheDocument();
    expect(screen.getByText('Could not load the supplier list.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(supplierAttempts).toBeGreaterThanOrEqual(2));
    await waitFor(() =>
      expect(screen.queryByText('supplier backend down')).not.toBeInTheDocument(),
    );
  });

  it('redacts failed order list requests', async () => {
    bindingInvokeMock.mockImplementation((path: string) => {
      if (path === 'OpsOrdersService.ListOrders') {
        return Promise.reject(new Error('Bearer super-secret-token was rejected'));
      }
      return Promise.resolve({ suppliers: [] });
    });
    renderPage(createClient());

    expect(await screen.findByText('Bearer [REDACTED] was rejected')).toBeInTheDocument();
    expect(screen.queryByText(/super-secret-token/)).not.toBeInTheDocument();
    expect(screen.queryByText('No orders yet')).not.toBeInTheDocument();
  });
});
