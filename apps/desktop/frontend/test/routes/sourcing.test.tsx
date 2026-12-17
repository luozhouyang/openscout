import type { Supplier, SupplierQuote } from '@openscout/contracts';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../src/i18n';
import { chooseOption } from '../../src/test-support/select';
import { SourcingPage } from '../../src/routes/sourcing';

const { useIpcQueryMock, bindingInvokeMock } = vi.hoisted(() => ({
  useIpcQueryMock: vi.fn(),
  bindingInvokeMock: vi.fn(),
}));

vi.mock('../../src/hooks/use-binding-query', () => ({
  useBindingQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

vi.mock('../../src/lib/errors', () => ({
  isBindingError: (value: unknown) =>
    typeof value === 'object' && value !== null && 'code' in value,
}));
vi.mock('../../src/lib/bindings', async () => {
  const { createBindingsMock } = await import('../../src/test-support/bindings-mock');
  return createBindingsMock((path: string, ...args: unknown[]) => bindingInvokeMock(path, ...args));
});

const SUPPLIER: Supplier = {
  id: 'supplier-1',
  name: 'Shenzhen Example Co.',
  platform: 'Alibaba',
  url: 'https://example.com/supplier-1',
  country: 'CN',
  minimumOrderQuantity: 100,
  leadTimeDays: 21,
  verificationStatus: 'verified',
  verifiedAt: '2026-12-01T00:00:00.000Z',
  metadata: {},
};

const QUOTE: SupplierQuote = {
  id: 'quote-1',
  supplierId: 'supplier-1',
  unitPrice: 4.25,
  currency: 'USD',
  minimumOrderQuantity: 100,
  leadTimeDays: 14,
  sourceUrl: 'https://example.com/quote-1',
  verifiedAt: new Date().toISOString(),
};

interface QueryState<T> {
  data?: T | undefined;
  isLoading?: boolean;
  error?: Error | null;
}

interface QueryOptions {
  suppliers?: QueryState<Supplier[]>;
  quotes?: QueryState<SupplierQuote[]>;
}

function mockQueries(options: QueryOptions = {}): {
  supplierRefetch: ReturnType<typeof vi.fn>;
  quoteRefetch: ReturnType<typeof vi.fn>;
} {
  const supplierRefetch = vi.fn().mockResolvedValue(undefined);
  const quoteRefetch = vi.fn().mockResolvedValue(undefined);
  useIpcQueryMock.mockImplementation((queryKey: unknown[]) => {
    const channel = [queryKey[0], queryKey[1]].join('.');
    if (channel === 'sourcing.listSuppliers') {
      const state = options.suppliers ?? { data: [SUPPLIER] };
      return {
        data: state.data,
        isLoading: state.isLoading ?? false,
        error: state.error ?? null,
        refetch: supplierRefetch,
      };
    }
    const state = options.quotes ?? { data: [QUOTE] };
    return {
      data: state.data,
      isLoading: state.isLoading ?? false,
      error: state.error ?? null,
      refetch: quoteRefetch,
    };
  });
  return { supplierRefetch, quoteRefetch };
}

function renderPage(locale: 'zh-CN' | 'en' = 'en'): ReturnType<typeof render> {
  return render(
    <I18nProvider initialLocale={locale}>
      <SourcingPage />
    </I18nProvider>,
  );
}

beforeEach(() => {
  useIpcQueryMock.mockReset();
  bindingInvokeMock.mockReset();
});

describe('SourcingPage', () => {
  it('loads suppliers and quotes through their IPC channels', () => {
    mockQueries();

    renderPage();

    expect(useIpcQueryMock).toHaveBeenCalledWith(
      ['sourcing', 'listSuppliers', { limit: 100 }],
      expect.any(Function),
    );
    expect(useIpcQueryMock).toHaveBeenCalledWith(
      ['sourcing', 'getQuotes', {}],
      expect.any(Function),
    );
    expect(screen.getAllByText('Shenzhen Example Co.').length).toBeGreaterThan(0);
    expect(screen.getByText('USD 4.25')).toBeInTheDocument();
    expect(screen.getByText('Current')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add supplier' })).toBeInTheDocument();
  });

  it('defaults to Chinese copy', () => {
    mockQueries();

    renderPage('zh-CN');

    expect(screen.getByRole('heading', { name: '采购寻源' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '供应商', level: 2 })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '报价', level: 2 })).toBeInTheDocument();
    expect(screen.getByText('已核验')).toBeInTheDocument();
    expect(screen.getByText('最新')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '添加供应商' })).toBeInTheDocument();
  });

  it('keeps empty responses visibly empty and requires a supplier for quotes', () => {
    mockQueries({ suppliers: { data: [] }, quotes: { data: [] } });

    renderPage();

    expect(screen.getByText('No supplier data')).toBeInTheDocument();
    expect(screen.getByText('No supplier quotes')).toBeInTheDocument();
    expect(screen.getByText('Select a supplier before adding a quote.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add quote' })).toBeDisabled();
  });

  it('shows loading states for both sections', () => {
    mockQueries({
      suppliers: { data: undefined, isLoading: true },
      quotes: { data: undefined, isLoading: true },
    });

    renderPage();

    expect(screen.getByText('Loading suppliers…')).toBeInTheDocument();
    expect(screen.getByText('Loading quotes…')).toBeInTheDocument();
  });

  it('reports a NOT_IMPLEMENTED sourcing backend without fabricating data', () => {
    const error = Object.assign(new Error('Sourcing data is not available yet.'), {
      code: 'NOT_IMPLEMENTED',
    });
    mockQueries({ suppliers: { error }, quotes: { error } });

    renderPage();

    expect(screen.getByText('Sourcing is not available yet')).toBeInTheDocument();
    expect(screen.getByText('Sourcing data is not available yet.')).toBeInTheDocument();
    expect(screen.queryByText('No supplier data')).not.toBeInTheDocument();
  });

  it('redacts failed sourcing requests', () => {
    const error = Object.assign(new Error('Bearer super-secret-token was rejected'), {
      code: 'RATE_LIMITED',
    });
    mockQueries({ suppliers: { error }, quotes: { data: [] } });

    renderPage();

    expect(screen.getByText('Could not load sourcing data')).toBeInTheDocument();
    expect(screen.getByText('Bearer [REDACTED] was rejected')).toBeInTheDocument();
    expect(screen.queryByText(/super-secret-token/)).not.toBeInTheDocument();
  });

  it('adds a supplier, reports success and refetches the list', async () => {
    const user = userEvent.setup();
    const { supplierRefetch } = mockQueries();
    bindingInvokeMock.mockResolvedValue({ ...SUPPLIER, id: 'supplier-9', name: 'New Co.' });

    renderPage();

    await user.click(screen.getByRole('button', { name: 'Add supplier' }));
    await user.type(screen.getByLabelText('Name'), 'New Co.');
    await chooseOption(user, screen.getByLabelText('Platform'), 'Alibaba');
    await user.type(screen.getByLabelText('MOQ'), '100');
    await user.click(screen.getByRole('button', { name: 'Save supplier' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith(
        'SourcingService.SaveSupplier',
        expect.objectContaining({
          name: 'New Co.',
          platform: 'alibaba',
          minimumOrderQuantity: 100,
          verificationStatus: 'unverified',
          metadata: {},
        }),
      ),
    );
    expect(await screen.findByText('New Co. saved.')).toBeInTheDocument();
    await waitFor(() => expect(supplierRefetch).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Save supplier' })).not.toBeInTheDocument();
  });

  it('validates a new supplier before calling IPC', async () => {
    const user = userEvent.setup();
    mockQueries();

    renderPage();

    await user.click(screen.getByRole('button', { name: 'Add supplier' }));
    await user.click(screen.getByRole('button', { name: 'Save supplier' }));

    expect(screen.getByText('Name is required.')).toBeInTheDocument();
    expect(bindingInvokeMock).not.toHaveBeenCalled();
  });

  it('edits an existing supplier with its id', async () => {
    const user = userEvent.setup();
    mockQueries();
    bindingInvokeMock.mockResolvedValue({ ...SUPPLIER, name: 'Renamed Co.' });

    renderPage();

    await user.click(screen.getByRole('button', { name: 'Edit Shenzhen Example Co.' }));
    expect(screen.getByLabelText('Name')).toHaveValue('Shenzhen Example Co.');
    await user.clear(screen.getByLabelText('Name'));
    await user.type(screen.getByLabelText('Name'), 'Renamed Co.');
    await user.click(screen.getByRole('button', { name: 'Save supplier' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith(
        'SourcingService.SaveSupplier',
        expect.objectContaining({ id: 'supplier-1', name: 'Renamed Co.' }),
      ),
    );
    expect(await screen.findByText('Renamed Co. saved.')).toBeInTheDocument();
  });

  it('confirms before deleting a supplier and refetches both lists', async () => {
    const user = userEvent.setup();
    const { supplierRefetch, quoteRefetch } = mockQueries();
    bindingInvokeMock.mockResolvedValue({ deleted: true });

    renderPage();

    await user.click(screen.getByRole('button', { name: 'Delete Shenzhen Example Co.' }));
    expect(bindingInvokeMock).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Confirm delete' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('SourcingService.DeleteSupplier', {
        id: 'supplier-1',
      }),
    );
    expect(await screen.findByText('Shenzhen Example Co. deleted.')).toBeInTheDocument();
    await waitFor(() => expect(supplierRefetch).toHaveBeenCalled());
    expect(quoteRefetch).toHaveBeenCalled();
  });

  it('reports an already-deleted supplier without claiming success', async () => {
    const user = userEvent.setup();
    const { supplierRefetch, quoteRefetch } = mockQueries();
    bindingInvokeMock.mockResolvedValue({ deleted: false });

    renderPage();

    await user.click(screen.getByRole('button', { name: 'Delete Shenzhen Example Co.' }));
    await user.click(screen.getByRole('button', { name: 'Confirm delete' }));

    expect(
      await screen.findByText('Shenzhen Example Co. was already deleted or no longer exists.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Supplier not found')).toBeInTheDocument();
    expect(screen.queryByText('Shenzhen Example Co. deleted.')).not.toBeInTheDocument();
    await waitFor(() => expect(supplierRefetch).toHaveBeenCalled());
    expect(quoteRefetch).toHaveBeenCalled();
  });

  it('surfaces a failed supplier delete with its code', async () => {
    const user = userEvent.setup();
    mockQueries();
    bindingInvokeMock.mockRejectedValue(
      Object.assign(new Error('Supplier is referenced by a quote.'), { code: 'CONFLICT' }),
    );

    renderPage();

    await user.click(screen.getByRole('button', { name: 'Delete Shenzhen Example Co.' }));
    await user.click(screen.getByRole('button', { name: 'Confirm delete' }));

    expect(await screen.findByText('CONFLICT')).toBeInTheDocument();
    expect(screen.getByText('Supplier is referenced by a quote.')).toBeInTheDocument();
  });

  it('scopes quotes to the selected supplier and adds a quote', async () => {
    const user = userEvent.setup();
    mockQueries();
    bindingInvokeMock.mockResolvedValue({ ...QUOTE, id: 'quote-9', unitPrice: 3.5 });

    renderPage();

    expect(screen.getByRole('button', { name: 'Add quote' })).toBeDisabled();
    await chooseOption(user, screen.getByLabelText('Filter by supplier'), 'Shenzhen Example Co.');
    expect(useIpcQueryMock).toHaveBeenCalledWith(
      ['sourcing', 'getQuotes', { supplierId: 'supplier-1' }],
      expect.any(Function),
    );
    expect(screen.getByRole('button', { name: 'Add quote' })).toBeEnabled();

    await user.click(screen.getByRole('button', { name: 'Add quote' }));
    expect(screen.getByLabelText('Supplier')).toHaveTextContent('Shenzhen Example Co.');
    await user.type(screen.getByLabelText('Unit price'), '3.5');
    await user.type(screen.getByLabelText('MOQ'), '50');
    await user.click(screen.getByRole('button', { name: 'Save quote' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith(
        'SourcingService.SaveQuote',
        expect.objectContaining({
          supplierId: 'supplier-1',
          unitPrice: 3.5,
          currency: 'USD',
          minimumOrderQuantity: 50,
        }),
      ),
    );
    expect(await screen.findByText('The quote for this supplier was saved.')).toBeInTheDocument();
  });

  it('edits an existing quote from the table', async () => {
    const user = userEvent.setup();
    mockQueries();
    bindingInvokeMock.mockResolvedValue({ ...QUOTE, unitPrice: 3.75 });

    renderPage();

    await user.click(screen.getByRole('button', { name: 'Edit quote for supplier-1' }));
    expect(screen.getByLabelText('Unit price')).toHaveValue('4.25');
    await user.clear(screen.getByLabelText('Unit price'));
    await user.type(screen.getByLabelText('Unit price'), '3.75');
    await user.click(screen.getByRole('button', { name: 'Save quote' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith(
        'SourcingService.SaveQuote',
        expect.objectContaining({ id: 'quote-1', unitPrice: 3.75 }),
      ),
    );
  });

  it('confirms before deleting a quote and refetches the quotes', async () => {
    const user = userEvent.setup();
    const { quoteRefetch } = mockQueries();
    bindingInvokeMock.mockResolvedValue({ deleted: true });

    renderPage();

    await user.click(screen.getByRole('button', { name: 'Delete quote for supplier-1' }));
    expect(bindingInvokeMock).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Confirm delete' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('SourcingService.DeleteQuote', {
        id: 'quote-1',
      }),
    );
    expect(await screen.findByText('The quote was deleted.')).toBeInTheDocument();
    await waitFor(() => expect(quoteRefetch).toHaveBeenCalled());
  });

  it('reports an already-deleted quote without claiming success', async () => {
    const user = userEvent.setup();
    const { quoteRefetch } = mockQueries();
    bindingInvokeMock.mockResolvedValue({ deleted: false });

    renderPage();

    await user.click(screen.getByRole('button', { name: 'Delete quote for supplier-1' }));
    await user.click(screen.getByRole('button', { name: 'Confirm delete' }));

    expect(
      await screen.findByText('This quote was already deleted or no longer exists.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Quote not found')).toBeInTheDocument();
    expect(screen.queryByText('The quote was deleted.')).not.toBeInTheDocument();
    await waitFor(() => expect(quoteRefetch).toHaveBeenCalled());
  });

  it('renders quote table headers in both locales', () => {
    mockQueries();
    const { unmount } = renderPage('en');
    const enTable = screen.getByRole('table', { name: 'Supplier quotes' });
    expect(within(enTable).getByText('Unit price')).toBeInTheDocument();
    unmount();

    renderPage('zh-CN');
    const zhTable = screen.getByRole('table', { name: '供应商报价' });
    expect(within(zhTable).getByText('单价')).toBeInTheDocument();
    expect(within(zhTable).getByText('操作')).toBeInTheDocument();
  });
});
