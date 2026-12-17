import type { Supplier } from '@openscout/contracts';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { I18nProvider, translate } from '../../../src/i18n';
import {
  SupplierList,
  supplierVerificationKey,
  supplierVerificationLabel,
} from '../../../src/features/sourcing/supplier-list';

const SUPPLIER: Supplier = {
  id: 'supplier-1',
  name: 'Shenzhen Example Co.',
  platform: 'Alibaba',
  url: 'https://example.com/supplier-1',
  country: 'CN',
  contact: 'sales@example.com',
  minimumOrderQuantity: 100,
  leadTimeDays: 21,
  verificationStatus: 'verified',
  verifiedAt: '2026-11-20T00:00:00.000Z',
  metadata: { note: 'Asked for a sample.' },
};

const STALE_SUPPLIER: Supplier = {
  id: 'supplier-2',
  name: 'Old Quote Trading',
  verificationStatus: 'stale',
  metadata: {},
};

function renderList(ui: ReactElement, locale: 'zh-CN' | 'en' = 'en'): ReturnType<typeof render> {
  return render(<I18nProvider initialLocale={locale}>{ui}</I18nProvider>);
}

describe('SupplierList', () => {
  it('renders supplier details and verification status', () => {
    renderList(<SupplierList suppliers={[SUPPLIER, STALE_SUPPLIER]} />);

    const list = screen.getByRole('list', { name: 'Suppliers' });
    expect(within(list).getByText('Shenzhen Example Co.')).toBeInTheDocument();
    expect(within(list).getByText('Alibaba')).toBeInTheDocument();
    expect(within(list).getByText('CN')).toBeInTheDocument();
    expect(within(list).getByText('sales@example.com')).toBeInTheDocument();
    expect(within(list).getByText('100')).toBeInTheDocument();
    expect(within(list).getByText('21 days')).toBeInTheDocument();
    expect(within(list).getByText('Asked for a sample.')).toBeInTheDocument();
    expect(within(list).getByText('Verified')).toBeInTheDocument();
    expect(within(list).getByText('Stale')).toBeInTheDocument();
    expect(
      within(list).getByRole('link', { name: 'https://example.com/supplier-1' }),
    ).toHaveAttribute('href', 'https://example.com/supplier-1');
  });

  it('marks missing optional fields instead of inventing values', () => {
    renderList(<SupplierList suppliers={[STALE_SUPPLIER]} />);

    // platform, country, contact, MOQ, lead time and URL are all missing.
    expect(screen.getAllByText('Not stated')).toHaveLength(6);
    expect(screen.queryByText('0')).not.toBeInTheDocument();
  });

  it('renders in Chinese by default choices when asked for zh-CN', () => {
    renderList(<SupplierList suppliers={[STALE_SUPPLIER]} />, 'zh-CN');

    expect(screen.getByRole('list', { name: '供应商列表' })).toBeInTheDocument();
    expect(screen.getByText('已过期')).toBeInTheDocument();
    expect(screen.getAllByText('未提供').length).toBeGreaterThan(0);
  });

  it('shows loading, empty and error states honestly', () => {
    const { rerender } = renderList(<SupplierList suppliers={[]} isLoading />);
    expect(screen.getByText('Loading suppliers…')).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="en">
        <SupplierList suppliers={[]} />
      </I18nProvider>,
    );
    expect(screen.getByText('No supplier data')).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="en">
        <SupplierList suppliers={[]} error="Supplier service is offline." />
      </I18nProvider>,
    );
    expect(screen.getByText('Suppliers unavailable')).toBeInTheDocument();
    expect(screen.getByText('Supplier service is offline.')).toBeInTheDocument();
  });

  it('edits a supplier through its accessible action', async () => {
    const user = userEvent.setup();
    const onEdit = vi.fn();
    renderList(<SupplierList suppliers={[SUPPLIER]} onEdit={onEdit} />);

    await user.click(screen.getByRole('button', { name: 'Edit Shenzhen Example Co.' }));

    expect(onEdit).toHaveBeenCalledWith(SUPPLIER);
  });

  it('requires confirmation before deleting a supplier', async () => {
    const user = userEvent.setup();
    const onDelete = vi.fn();
    renderList(<SupplierList suppliers={[SUPPLIER]} onDelete={onDelete} />);

    await user.click(screen.getByRole('button', { name: 'Delete Shenzhen Example Co.' }));
    expect(onDelete).not.toHaveBeenCalled();
    expect(
      screen.getByText('Delete supplier “Shenzhen Example Co.”? This cannot be undone.'),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onDelete).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Delete Shenzhen Example Co.' }));
    await user.click(screen.getByRole('button', { name: 'Confirm delete' }));

    expect(onDelete).toHaveBeenCalledWith(SUPPLIER);
  });

  it('labels every verification status', () => {
    expect(supplierVerificationKey('verified')).toBe('sourcing.supplier.verification.verified');
    expect(supplierVerificationLabel('verified', (key) => translate('en', key))).toBe('Verified');
    expect(supplierVerificationLabel('unverified', (key) => translate('en', key))).toBe(
      'Unverified',
    );
    expect(supplierVerificationLabel('stale', (key) => translate('zh-CN', key))).toBe('已过期');
  });
});
