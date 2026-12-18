import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

interface SupplierRecord {
  id: string;
  name: string;
  platform: string | null;
  url: string | null;
  country: string | null;
  contact: string | null;
  minimumOrderQuantity: number | null;
  leadTimeDays: number | null;
  verificationStatus: string;
  verifiedAt: string | null;
  metadataJson: string;
  createdAt: string;
}

const SUPPLIER: SupplierRecord = {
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
  metadataJson: '{"note":"Existing"}',
  createdAt: '2026-12-01T00:00:00.000Z',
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

let suppliers: SupplierRecord[] = [];

interface MockOptions {
  saveError?: Error;
  listSuppliers?: (input: Record<string, unknown>) => unknown;
}

function mockBindings(options: MockOptions = {}) {
  bindingInvokeMock.mockImplementation(async (path: string, ...args: unknown[]) => {
    const input = (args[0] ?? {}) as Record<string, unknown>;
    if (path === 'OpsSuppliersService.ListSuppliers') {
      if (options.listSuppliers) {
        return await options.listSuppliers(input);
      }
      const needle = typeof input.query === 'string' ? input.query.toLowerCase() : '';
      const filtered =
        needle === ''
          ? suppliers
          : suppliers.filter((supplier) => supplier.name.toLowerCase().includes(needle));
      return { suppliers: filtered };
    }
    if (path === 'OpsSuppliersService.SaveSupplier') {
      if (options.saveError !== undefined) {
        throw options.saveError;
      }
      const id = typeof input.id === 'string' ? input.id : 'supplier-new';
      const existing = suppliers.find((supplier) => supplier.id === id);
      const saved: SupplierRecord = {
        id,
        name: String(input.name ?? ''),
        platform: typeof input.platform === 'string' ? input.platform : null,
        url: typeof input.url === 'string' ? input.url : null,
        country: typeof input.country === 'string' ? input.country : null,
        contact: typeof input.contact === 'string' ? input.contact : null,
        minimumOrderQuantity:
          typeof input.minimumOrderQuantity === 'number' ? input.minimumOrderQuantity : null,
        leadTimeDays: typeof input.leadTimeDays === 'number' ? input.leadTimeDays : null,
        verificationStatus:
          typeof input.verificationStatus === 'string' ? input.verificationStatus : 'unverified',
        verifiedAt:
          existing?.verifiedAt ?? (typeof input.verifiedAt === 'string' ? input.verifiedAt : null),
        metadataJson: typeof input.metadataJson === 'string' ? input.metadataJson : '{}',
        createdAt: existing?.createdAt ?? '2026-12-18T00:00:00.000Z',
      };
      const index = suppliers.findIndex((supplier) => supplier.id === saved.id);
      if (index >= 0) {
        suppliers = suppliers.map((supplier, itemIndex) =>
          itemIndex === index ? saved : supplier,
        );
      } else {
        suppliers = [...suppliers, saved];
      }
      return saved;
    }
    throw new Error('Unexpected binding call: ' + path);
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
  it('shows an honest empty state and requests the first page with query, limit, and offset', async () => {
    mockBindings();
    renderPage(createClient());
    expect(await screen.findByText('No suppliers yet')).toBeInTheDocument();
    expect(bindingInvokeMock).toHaveBeenCalledWith('OpsSuppliersService.ListSuppliers', {
      query: '',
      limit: 100,
      offset: 0,
    });
    expect(screen.queryByRole('table', { name: 'Suppliers' })).not.toBeInTheDocument();
  });

  it('displays supplier fields, searches with the query input, and shows an empty search state', async () => {
    const user = userEvent.setup();
    suppliers = [SUPPLIER];
    mockBindings();
    renderPage(createClient());
    const table = await screen.findByRole('table', { name: 'Suppliers' });
    expect(within(table).getByText('Shenzhen Example Co.')).toBeInTheDocument();
    expect(within(table).getByText('Alibaba')).toBeInTheDocument();
    expect(within(table).getByText('sales@example.com')).toBeInTheDocument();
    expect(within(table).getByText('CN')).toBeInTheDocument();
    expect(within(table).getByText('21')).toBeInTheDocument();
    expect(within(table).getByText('100')).toBeInTheDocument();
    expect(within(table).getByText('verified')).toBeInTheDocument();

    await user.type(screen.getByLabelText('Search suppliers'), 'Shenzhen');
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsSuppliersService.ListSuppliers', {
        query: 'Shenzhen',
        limit: 100,
        offset: 0,
      }),
    );
    expect(screen.getByText('Shenzhen Example Co.')).toBeInTheDocument();
    await user.clear(screen.getByLabelText('Search suppliers'));
    await user.type(screen.getByLabelText('Search suppliers'), 'missing');
    expect(await screen.findByText('No suppliers yet')).toBeInTheDocument();
  });

  it('retries loading after a list error', async () => {
    const user = userEvent.setup();
    let attempts = 0;
    suppliers = [SUPPLIER];
    mockBindings({
      listSuppliers: (input) => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error('suppliers listing down');
        }
        return { suppliers };
      },
    });
    renderPage(createClient());
    expect(await screen.findByText('Could not load suppliers')).toBeInTheDocument();
    expect(screen.getByText('suppliers listing down')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Shenzhen Example Co.')).toBeInTheDocument();
    expect(attempts).toBeGreaterThanOrEqual(2);
  });

  it('creates a supplier with model fields, refetches the list, and shows a success notice', async () => {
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
    await user.type(screen.getByLabelText('Verification status'), 'pending');
    await user.type(screen.getByLabelText('Verified at'), '2026-12-18T00:00:00Z');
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
        verificationStatus: 'pending',
        verifiedAt: '2026-12-18T00:00:00Z',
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
    expect(screen.getByLabelText('Platform')).toHaveValue('Alibaba');
    expect(screen.getByLabelText('Verification status')).toHaveValue('verified');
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
          contact: 'sales@example.com',
          country: 'CN',
          leadTimeDays: 21,
          minimumOrderQuantity: 100,
          verificationStatus: 'verified',
          metadataJson: '{"note":"Existing"}',
        }),
      ),
    );
    await waitFor(() => expect(screen.getByText('Renamed Co.')).toBeInTheDocument());
  });

  it('validates the required name before calling SaveSupplier', async () => {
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

  it('keeps the form and redacts failed save errors', async () => {
    const user = userEvent.setup();
    mockBindings({ saveError: new Error('Bearer super-secret-token was rejected') });
    renderPage(createClient());
    await screen.findByText('No suppliers yet');
    await user.click(screen.getByRole('button', { name: 'Add supplier' }));
    await user.type(screen.getByLabelText('Name'), 'Example');
    await user.click(screen.getByRole('button', { name: 'Save supplier' }));
    expect(await screen.findByText('Bearer [REDACTED] was rejected')).toBeInTheDocument();
    expect(screen.queryByText(/super-secret-token/)).not.toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('Example');
    expect(screen.getByRole('button', { name: 'Save supplier' })).toBeInTheDocument();
  });
});
