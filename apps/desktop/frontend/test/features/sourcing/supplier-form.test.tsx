import type { Supplier, SupplierUpsert } from '@openscout/contracts';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { chooseOption } from '../../../src/test-support/select';
import { SupplierForm } from '../../../src/features/sourcing/supplier-form';

vi.mock('../../../src/lib/errors', () => ({
  isBindingError: (value: unknown) =>
    typeof value === 'object' && value !== null && 'code' in value,
}));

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
  verifiedAt: '2026-11-20T08:30:00.000Z',
  metadata: { note: 'Existing note', source: 'research' },
};

function renderForm(ui: ReactElement, locale: 'zh-CN' | 'en' = 'en'): ReturnType<typeof render> {
  return render(<I18nProvider initialLocale={locale}>{ui}</I18nProvider>);
}

describe('SupplierForm', () => {
  it('requires a name before saving', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn<(input: SupplierUpsert) => Promise<void>>();
    renderForm(<SupplierForm onSave={onSave} />);

    await user.click(screen.getByRole('button', { name: 'Save supplier' }));

    expect(screen.getByText('Could not save supplier')).toBeInTheDocument();
    expect(screen.getByText('Name is required.')).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('rejects an invalid URL and invalid numbers client-side', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn<(input: SupplierUpsert) => Promise<void>>();
    renderForm(<SupplierForm onSave={onSave} />);

    await user.type(screen.getByLabelText('Name'), 'Example');
    await user.type(screen.getByLabelText('URL'), 'not-a-url');
    await user.click(screen.getByRole('button', { name: 'Save supplier' }));
    expect(screen.getByText('Enter a valid http(s) URL.')).toBeInTheDocument();

    await user.clear(screen.getByLabelText('URL'));
    await user.type(screen.getByLabelText('URL'), 'https://example.com/supplier');
    await user.type(screen.getByLabelText('MOQ'), '0');
    await user.click(screen.getByRole('button', { name: 'Save supplier' }));
    expect(screen.getByText('MOQ must be a whole number greater than 0.')).toBeInTheDocument();

    await user.clear(screen.getByLabelText('MOQ'));
    await user.type(screen.getByLabelText('Lead time (days)'), '-1');
    await user.click(screen.getByRole('button', { name: 'Save supplier' }));
    expect(screen.getByText('Lead time must be a whole number of 0 or more.')).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('creates a supplier with only the provided optional fields', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn<(input: SupplierUpsert) => Promise<void>>().mockResolvedValue(undefined);
    renderForm(<SupplierForm onSave={onSave} />);

    await user.type(screen.getByLabelText('Name'), '  Shenzhen Example Co.  ');
    await chooseOption(user, screen.getByLabelText('Platform'), 'Alibaba');
    await user.type(screen.getByLabelText('URL'), 'https://example.com/supplier');
    await user.type(screen.getByLabelText('Country'), 'CN');
    await user.type(screen.getByLabelText('Contact'), 'sales@example.com');
    await user.type(screen.getByLabelText('MOQ'), '100');
    await user.type(screen.getByLabelText('Lead time (days)'), '21');
    await chooseOption(user, screen.getByLabelText('Verification status'), 'Verified');
    await user.type(screen.getByLabelText('Metadata note'), 'Requested a sample.');
    await user.click(screen.getByRole('button', { name: 'Save supplier' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith({
      name: 'Shenzhen Example Co.',
      platform: 'alibaba',
      url: 'https://example.com/supplier',
      country: 'CN',
      contact: 'sales@example.com',
      minimumOrderQuantity: 100,
      leadTimeDays: 21,
      verificationStatus: 'verified',
      metadata: { note: 'Requested a sample.' },
    });
  });

  it('edits an existing supplier while preserving other metadata keys', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn<(input: SupplierUpsert) => Promise<void>>().mockResolvedValue(undefined);
    renderForm(<SupplierForm supplier={SUPPLIER} onSave={onSave} />);

    expect(screen.getByText('Edit Shenzhen Example Co.')).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('Shenzhen Example Co.');
    expect(screen.getByLabelText('Platform')).toHaveTextContent('Alibaba');
    expect(screen.getByLabelText('URL')).toHaveValue('https://example.com/supplier-1');
    expect(screen.getByLabelText('Verification status')).toHaveTextContent('Verified');
    expect(screen.getByLabelText('Metadata note')).toHaveValue('Existing note');

    await user.clear(screen.getByLabelText('Name'));
    await user.type(screen.getByLabelText('Name'), 'Shenzhen Updated Co.');
    await user.clear(screen.getByLabelText('Metadata note'));
    await user.type(screen.getByLabelText('Metadata note'), 'Renewed.');
    await user.click(screen.getByRole('button', { name: 'Save supplier' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const input = onSave.mock.calls[0]?.[0];
    expect(input).toMatchObject({
      id: 'supplier-1',
      name: 'Shenzhen Updated Co.',
      verificationStatus: 'verified',
      minimumOrderQuantity: 100,
      leadTimeDays: 21,
      metadata: { note: 'Renewed.', source: 'research' },
    });
    expect(input?.verifiedAt).toBe('2026-11-20T08:30:00.000Z');
  });

  it('surfaces a redacted backend error instead of hiding it', async () => {
    const user = userEvent.setup();
    const onSave = vi
      .fn<(input: SupplierUpsert) => Promise<void>>()
      .mockRejectedValue(new Error('Bearer super-secret-token was rejected'));
    renderForm(<SupplierForm onSave={onSave} />);

    await user.type(screen.getByLabelText('Name'), 'Example');
    await user.click(screen.getByRole('button', { name: 'Save supplier' }));

    expect(await screen.findByText('Bearer [REDACTED] was rejected')).toBeInTheDocument();
    expect(screen.queryByText(/super-secret-token/)).not.toBeInTheDocument();
  });

  it('renders Chinese labels through the i18n provider', () => {
    renderForm(<SupplierForm onSave={vi.fn()} />, 'zh-CN');

    expect(screen.getByText('添加供应商')).toBeInTheDocument();
    expect(screen.getByLabelText('名称')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存供应商' })).toBeInTheDocument();
  });
});
