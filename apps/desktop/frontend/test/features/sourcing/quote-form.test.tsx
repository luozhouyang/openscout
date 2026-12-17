import type { Supplier, SupplierQuote, SupplierQuoteUpsert } from '@openscout/contracts';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { chooseOption } from '../../../src/test-support/select';
import { QuoteForm } from '../../../src/features/sourcing/quote-form';

vi.mock('../../../src/lib/errors', () => ({
  isBindingError: (value: unknown) =>
    typeof value === 'object' && value !== null && 'code' in value,
}));

const SUPPLIERS: readonly Supplier[] = [
  {
    id: 'supplier-1',
    name: 'Shenzhen Example Co.',
    verificationStatus: 'verified',
    metadata: {},
  },
  {
    id: 'supplier-2',
    name: 'Old Quote Trading',
    verificationStatus: 'stale',
    metadata: {},
  },
];

const QUOTE: SupplierQuote = {
  id: 'quote-1',
  supplierId: 'supplier-1',
  productId: 'product-1',
  unitPrice: 4.25,
  currency: 'USD',
  minimumOrderQuantity: 100,
  leadTimeDays: 14,
  sourceUrl: 'https://example.com/quote-1',
  verifiedAt: '2026-12-01T00:00:00.000Z',
  evidenceId: 'evidence-1',
};

function renderForm(ui: ReactElement, locale: 'zh-CN' | 'en' = 'en'): ReturnType<typeof render> {
  return render(<I18nProvider initialLocale={locale}>{ui}</I18nProvider>);
}

describe('QuoteForm', () => {
  it('requires a supplier, unit price and MOQ before saving', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn<(input: SupplierQuoteUpsert) => Promise<void>>();
    renderForm(<QuoteForm suppliers={SUPPLIERS} onSave={onSave} />);

    await user.click(screen.getByRole('button', { name: 'Save quote' }));
    const alert = screen.getByText('Could not save quote').closest('[data-slot="alert"]');
    expect(alert).not.toBeNull();
    expect(within(alert as HTMLElement).getByText('Select a supplier.')).toBeInTheDocument();

    await chooseOption(user, screen.getByLabelText('Supplier'), 'Shenzhen Example Co.');
    await user.click(screen.getByRole('button', { name: 'Save quote' }));
    expect(screen.getByText('Unit price must be a number of 0 or more.')).toBeInTheDocument();

    await user.type(screen.getByLabelText('Unit price'), '4.25');
    await user.click(screen.getByRole('button', { name: 'Save quote' }));
    expect(screen.getByText('MOQ is required.')).toBeInTheDocument();

    await user.type(screen.getByLabelText('MOQ'), '0');
    await user.click(screen.getByRole('button', { name: 'Save quote' }));
    expect(screen.getByText('MOQ must be a whole number greater than 0.')).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('rejects a currency that is not a three-letter code and an invalid source URL', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn<(input: SupplierQuoteUpsert) => Promise<void>>();
    renderForm(<QuoteForm suppliers={SUPPLIERS} onSave={onSave} />);

    await chooseOption(user, screen.getByLabelText('Supplier'), 'Shenzhen Example Co.');
    await user.type(screen.getByLabelText('Unit price'), '4.25');
    await user.type(screen.getByLabelText('MOQ'), '100');
    await user.clear(screen.getByLabelText('Currency'));
    await user.type(screen.getByLabelText('Currency'), 'US');
    await user.click(screen.getByRole('button', { name: 'Save quote' }));
    expect(screen.getByText('Currency must be a 3-letter code.')).toBeInTheDocument();

    await user.clear(screen.getByLabelText('Currency'));
    await user.type(screen.getByLabelText('Currency'), 'usd');
    await user.type(screen.getByLabelText('Source URL'), 'not-a-url');
    await user.click(screen.getByRole('button', { name: 'Save quote' }));
    expect(screen.getByText('Enter a valid http(s) source URL.')).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('creates a quote with the selected supplier and normalised currency', async () => {
    const user = userEvent.setup();
    const onSave = vi
      .fn<(input: SupplierQuoteUpsert) => Promise<void>>()
      .mockResolvedValue(undefined);
    renderForm(<QuoteForm suppliers={SUPPLIERS} initialSupplierId="supplier-1" onSave={onSave} />);

    expect(screen.getByLabelText('Supplier')).toHaveTextContent('Shenzhen Example Co.');
    await user.type(screen.getByLabelText('Product ID'), 'product-9');
    await user.type(screen.getByLabelText('Unit price'), '3.5');
    await user.clear(screen.getByLabelText('Currency'));
    await user.type(screen.getByLabelText('Currency'), 'eur');
    await user.type(screen.getByLabelText('MOQ'), '250');
    await user.type(screen.getByLabelText('Lead time (days)'), '18');
    await user.type(screen.getByLabelText('Source URL'), 'https://example.com/quote-9');
    await user.type(screen.getByLabelText('Evidence ID'), 'evidence-9');
    await user.click(screen.getByRole('button', { name: 'Save quote' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith({
      supplierId: 'supplier-1',
      productId: 'product-9',
      unitPrice: 3.5,
      currency: 'EUR',
      minimumOrderQuantity: 250,
      leadTimeDays: 18,
      sourceUrl: 'https://example.com/quote-9',
      evidenceId: 'evidence-9',
    });
  });

  it('edits an existing quote and keeps its id', async () => {
    const user = userEvent.setup();
    const onSave = vi
      .fn<(input: SupplierQuoteUpsert) => Promise<void>>()
      .mockResolvedValue(undefined);
    renderForm(<QuoteForm suppliers={SUPPLIERS} quote={QUOTE} onSave={onSave} />);

    expect(screen.getByText('Edit quote')).toBeInTheDocument();
    expect(screen.getByLabelText('Supplier')).toHaveTextContent('Shenzhen Example Co.');
    expect(screen.getByLabelText('Unit price')).toHaveValue('4.25');
    expect(screen.getByLabelText('MOQ')).toHaveValue('100');
    expect(screen.getByLabelText('Evidence ID')).toHaveValue('evidence-1');

    await user.clear(screen.getByLabelText('Unit price'));
    await user.type(screen.getByLabelText('Unit price'), '3.75');
    await user.click(screen.getByRole('button', { name: 'Save quote' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith({
      id: 'quote-1',
      supplierId: 'supplier-1',
      productId: 'product-1',
      unitPrice: 3.75,
      currency: 'USD',
      minimumOrderQuantity: 100,
      leadTimeDays: 14,
      sourceUrl: 'https://example.com/quote-1',
      verifiedAt: '2026-12-01T00:00:00.000Z',
      evidenceId: 'evidence-1',
    });
  });

  it('renders Chinese labels through the i18n provider', () => {
    renderForm(<QuoteForm suppliers={SUPPLIERS} onSave={vi.fn()} />, 'zh-CN');

    expect(screen.getByText('添加报价')).toBeInTheDocument();
    expect(screen.getByLabelText('供应商')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存报价' })).toBeInTheDocument();
  });
});
