import type { SupplierQuote } from '@openscout/contracts';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import {
  QUOTE_STALE_AFTER_DAYS,
  SupplierQuoteTable,
  formatQuotePrice,
  formatQuoteVerifiedAt,
  isQuoteStale,
} from '../../../src/features/sourcing/supplier-quote-table';

const NOW = new Date('2026-12-08T00:00:00.000Z');

const CURRENT_QUOTE: SupplierQuote = {
  id: 'quote-1',
  supplierId: 'supplier-1',
  productId: 'product-1',
  unitPrice: 4.25,
  currency: 'USD',
  minimumOrderQuantity: 100,
  leadTimeDays: 14,
  sourceUrl: 'https://example.com/quote-1',
  verifiedAt: '2026-12-01T00:00:00.000Z',
};

const STALE_QUOTE: SupplierQuote = {
  id: 'quote-2',
  supplierId: 'supplier-2',
  unitPrice: 3.5,
  currency: 'EUR',
  minimumOrderQuantity: 250,
  sourceUrl: 'https://example.com/quote-2',
  verifiedAt: '2025-01-01T00:00:00.000Z',
};

const UNVERIFIED_QUOTE: SupplierQuote = {
  id: 'quote-3',
  supplierId: 'supplier-3',
  unitPrice: 2,
  currency: 'USD',
  minimumOrderQuantity: 50,
};

function renderTable(ui: ReactElement, locale: 'zh-CN' | 'en' = 'en'): ReturnType<typeof render> {
  return render(<I18nProvider initialLocale={locale}>{ui}</I18nProvider>);
}

describe('SupplierQuoteTable', () => {
  it('renders quote price, currency, MOQ, lead time, source and verification date', () => {
    renderTable(<SupplierQuoteTable quotes={[CURRENT_QUOTE]} now={NOW} />);

    const table = screen.getByRole('table', { name: 'Supplier quotes' });
    expect(within(table).getByText('USD 4.25')).toBeInTheDocument();
    expect(within(table).getByText('100')).toBeInTheDocument();
    expect(within(table).getByText('14 days')).toBeInTheDocument();
    expect(within(table).getByText('2026-12-01')).toBeInTheDocument();
    expect(
      within(table).getByRole('link', { name: 'https://example.com/quote-1' }),
    ).toHaveAttribute('href', 'https://example.com/quote-1');
    expect(within(table).getByText('Current')).toBeInTheDocument();
    expect(within(table).queryByText('Stale')).not.toBeInTheDocument();
  });

  it('renders translated headers and badges in Chinese', () => {
    renderTable(<SupplierQuoteTable quotes={[CURRENT_QUOTE, STALE_QUOTE]} now={NOW} />, 'zh-CN');

    const table = screen.getByRole('table', { name: '供应商报价' });
    expect(within(table).getByText('单价')).toBeInTheDocument();
    expect(within(table).getByText('交货周期')).toBeInTheDocument();
    expect(within(table).getByText('最新')).toBeInTheDocument();
    expect(within(table).getByText('已过期')).toBeInTheDocument();
  });

  it('flags stale and unverified quotes', () => {
    renderTable(<SupplierQuoteTable quotes={[STALE_QUOTE, UNVERIFIED_QUOTE]} now={NOW} />);

    const table = screen.getByRole('table', { name: 'Supplier quotes' });
    expect(within(table).getAllByText('Stale')).toHaveLength(2);
    expect(within(table).getAllByText('Not verified')).toHaveLength(1);
    expect(within(table).getByText('EUR 3.50')).toBeInTheDocument();
  });

  it('shows loading, empty and error states honestly', () => {
    const { rerender } = renderTable(<SupplierQuoteTable quotes={[]} isLoading />);
    expect(screen.getByText('Loading quotes…')).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="en">
        <SupplierQuoteTable quotes={[]} />
      </I18nProvider>,
    );
    expect(screen.getByText('No supplier quotes')).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="en">
        <SupplierQuoteTable quotes={[]} error="Quote service is offline." />
      </I18nProvider>,
    );
    expect(screen.getByText('Quotes unavailable')).toBeInTheDocument();
    expect(screen.getByText('Quote service is offline.')).toBeInTheDocument();
  });

  it('edits a quote and requires confirmation before deleting it', async () => {
    const user = userEvent.setup();
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    renderTable(
      <SupplierQuoteTable quotes={[CURRENT_QUOTE]} now={NOW} onEdit={onEdit} onDelete={onDelete} />,
    );

    await user.click(screen.getByRole('button', { name: 'Edit quote for supplier-1' }));
    expect(onEdit).toHaveBeenCalledWith(CURRENT_QUOTE);

    await user.click(screen.getByRole('button', { name: 'Delete quote for supplier-1' }));
    expect(onDelete).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Confirm delete' }));
    expect(onDelete).toHaveBeenCalledWith(CURRENT_QUOTE);
  });

  it('exposes deterministic staleness and formatting helpers', () => {
    expect(QUOTE_STALE_AFTER_DAYS).toBe(30);
    expect(isQuoteStale(CURRENT_QUOTE, NOW)).toBe(false);
    expect(isQuoteStale(STALE_QUOTE, NOW)).toBe(true);
    expect(isQuoteStale(UNVERIFIED_QUOTE, NOW)).toBe(true);
    expect(formatQuotePrice(CURRENT_QUOTE)).toBe('USD 4.25');
    expect(formatQuoteVerifiedAt(undefined)).toBeUndefined();
    expect(formatQuoteVerifiedAt('2026-12-01T00:00:00.000Z')).toBe('2026-12-01');
    expect(formatQuoteVerifiedAt('not-a-date')).toBe('not-a-date');
  });
});
