import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { SuppliersPage } from '../../../src/features/ops/suppliers/page';
import { I18nProvider } from '../../../src/i18n';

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
  url: 'https://example.com/supplier-1',
  country: 'CN',
  contact: 'sales@example.com',
  minimumOrderQuantity: 100,
  leadTimeDays: 21,
  metadataJson: '{"note":"Existing"}',
};

function createClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function renderPage(client: QueryClient, locale: 'zh-CN' | 'en' = 'en') {
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale={locale}>
        <SuppliersPage />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

let suppliers: (typeof SUPPLIER)[] = [];

function mockBindings(options: { saveError?: Error } = {}) {
  bindingInvokeMock.mockImplementation((path: string, ...args: unknown[]) => {
    if (path === 'OpsSuppliersService.ListSuppliers') {
      const input = args[0] as { query?: string; limit?: number } | undefined;
      const needle = (input?.query ?? '').toLowerCase();
      const filtered =
        needle === ''
          ? suppliers
          : suppliers.filter((supplier) => supplier.name.toLowerCase().includes(needle));
      return Promise.resolve({ suppliers: filtered });
    }
    if (path === 'OpsSuppliersService.SaveSupplier') {
      if (options.saveError !== undefined) {
        return Promise.reject(options.saveError);
      }
      const input = args[0] as Record<string, unknown>;
      const saved = {
        ...SUPPLIER,
        ...(input as typeof SUPPLIER),
        id: typeof input.id === 'string' ? input.id : 'supplier-new',
        metadataJson: typeof input.metadataJson === 'string' ? input.metadataJson : '{}',
      };
      const index = suppliers.findIndex((supplier) => supplier.id === saved.id);
      if (index >= 0) {
        suppliers = suppliers.map((supplier, itemIndex) =>
          itemIndex === index ? saved : supplier,
        );
      } else {
        suppliers = [...suppliers, saved];
      }
      return Promise.resolve(saved);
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
  suppliers = [];
  bindingInvokeMock.mockReset();
});

describe('SuppliersPage', () => {
  it('lists suppliers through the binding and shows an empty state honestly', async () => {
    mockBindings();
    renderPage(createClient());

    expect(await screen.findByText('No suppliers yet')).toBeInTheDocument();
    expect(bindingInvokeMock).toHaveBeenCalledWith('OpsSuppliersService.ListSuppliers', {
      query: '',
      limit: 100,
    });
  });

  it('creates a supplier and refetches the list', async () => {
    const user = userEvent.setup();
    mockBindings();
    renderPage(createClient());
    await screen.findByText('No suppliers yet');

    await user.click(screen.getByRole('button', { name: 'Add supplier' }));
    await user.type(screen.getByLabelText('Name'), '  New Supplier Co.  ');
    await user.type(screen.getByLabelText('Platform'), '1688');
    await user.type(screen.getByLabelText('Contact'), 'sales@new.example');
    await user.type(screen.getByLabelText('Country/Region'), 'CN');
    await user.type(screen.getByLabelText('URL'), 'https://new.example.com');
    await user.type(screen.getByLabelText('Lead time (days)'), '14');
    await user.type(screen.getByLabelText('Minimum order qty'), '100');
    fireEvent.change(screen.getByLabelText('Metadata JSON'), {
      target: { value: '{"note":"sample"}' },
    });
    await user.click(screen.getByRole('button', { name: 'Save supplier' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsSuppliersService.SaveSupplier', {
        name: 'New Supplier Co.',
        platform: '1688',
        contact: 'sales@new.example',
        country: 'CN',
        url: 'https://new.example.com',
        leadTimeDays: 14,
        minimumOrderQuantity: 100,
        metadataJson: '{"note":"sample"}',
      }),
    );
    expect(await screen.findByText('Supplier saved')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('New Supplier Co.')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Save supplier' })).not.toBeInTheDocument();
    const listCalls = bindingInvokeMock.mock.calls.filter(
      ([path]) => path === 'OpsSuppliersService.ListSuppliers',
    );
    expect(listCalls.length).toBeGreaterThanOrEqual(2);
  });

  it('edits an existing supplier with its id and refetches after saving', async () => {
    const user = userEvent.setup();
    suppliers = [SUPPLIER];
    mockBindings();
    renderPage(createClient());

    await screen.findByText('Shenzhen Example Co.');
    await user.click(screen.getByRole('button', { name: 'Edit supplier Shenzhen Example Co.' }));
    expect(screen.getByLabelText('Name')).toHaveValue('Shenzhen Example Co.');
    expect(screen.getByText('Edit supplier: Shenzhen Example Co.')).toBeInTheDocument();

    await user.clear(screen.getByLabelText('Name'));
    await user.type(screen.getByLabelText('Name'), 'Renamed Co.');
    await user.click(screen.getByRole('button', { name: 'Save supplier' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith(
        'OpsSuppliersService.SaveSupplier',
        expect.objectContaining({
          id: 'supplier-1',
          name: 'Renamed Co.',
          platform: 'Alibaba',
          leadTimeDays: 21,
          minimumOrderQuantity: 100,
          metadataJson: '{"note":"Existing"}',
        }),
      ),
    );
    await waitFor(() => expect(screen.getByText('Renamed Co.')).toBeInTheDocument());
  });

  it('filters suppliers with the query input', async () => {
    const user = userEvent.setup();
    suppliers = [SUPPLIER];
    mockBindings();
    renderPage(createClient());
    await screen.findByText('Shenzhen Example Co.');

    await user.type(screen.getByLabelText('Search suppliers'), 'Shenzhen');
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsSuppliersService.ListSuppliers', {
        query: 'Shenzhen',
        limit: 100,
      }),
    );
  });

  it('validates the supplier name before calling IPC', async () => {
    const user = userEvent.setup();
    mockBindings();
    renderPage(createClient());
    await screen.findByText('No suppliers yet');

    await user.click(screen.getByRole('button', { name: 'Add supplier' }));
    await user.click(screen.getByRole('button', { name: 'Save supplier' }));

    expect(screen.getByText('Name is required.')).toBeInTheDocument();
    expect(
      bindingInvokeMock.mock.calls.some(([path]) => path === 'OpsSuppliersService.SaveSupplier'),
    ).toBe(false);
  });

  it('redacts failed save requests', async () => {
    const user = userEvent.setup();
    mockBindings({ saveError: new Error('Bearer super-secret-token was rejected') });
    renderPage(createClient());
    await screen.findByText('No suppliers yet');

    await user.click(screen.getByRole('button', { name: 'Add supplier' }));
    await user.type(screen.getByLabelText('Name'), 'Example');
    await user.click(screen.getByRole('button', { name: 'Save supplier' }));

    expect(await screen.findByText('Bearer [REDACTED] was rejected')).toBeInTheDocument();
    expect(screen.queryByText(/super-secret-token/)).not.toBeInTheDocument();
  });
});
