import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { DataSource, DataSourceUpsert } from '@openscout/contracts';
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { chooseOption } from '../../../src/test-support/select';
import { DataSourceForm } from '../../../src/features/settings/data-source-settings';

vi.mock('../../../src/lib/errors', () => ({
  isBindingError: (value: unknown) =>
    typeof value === 'object' && value !== null && 'code' in value,
}));

const SOURCE: DataSource = {
  id: 'source-1',
  name: 'Etsy collector',
  sourceType: 'marketplace',
  enabled: true,
  config: { endpoint: 'https://api.example.com', batchSize: 25 },
};

function renderForm(ui: ReactElement, locale: 'zh-CN' | 'en' = 'en') {
  return render(<I18nProvider initialLocale={locale}>{ui}</I18nProvider>);
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
});

describe('DataSourceForm', () => {
  it('renders Chinese and English copy', () => {
    const zh = renderForm(<DataSourceForm onSave={vi.fn()} />, 'zh-CN');

    expect(screen.getByText('添加数据源')).toBeInTheDocument();
    expect(screen.getByLabelText('名称')).toBeInTheDocument();
    expect(screen.getByLabelText('来源类型')).toBeInTheDocument();
    expect(screen.getByLabelText('配置（JSON）')).toBeInTheDocument();
    expect(screen.getByLabelText('启用')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存数据源' })).toBeInTheDocument();

    zh.unmount();

    renderForm(<DataSourceForm onSave={vi.fn()} />, 'en');

    expect(screen.getByText('Add a data source')).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toBeInTheDocument();
    expect(screen.getByLabelText('Source type')).toBeInTheDocument();
    expect(screen.getByLabelText('Config (JSON)')).toBeInTheDocument();
    expect(screen.getByLabelText('Enabled')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save source' })).toBeInTheDocument();
  });

  it('prefills the form when editing', () => {
    renderForm(<DataSourceForm source={SOURCE} onSave={vi.fn()} />);

    expect(screen.getByText('Edit Etsy collector')).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('Etsy collector');
    expect(screen.getByLabelText('Source type')).toHaveTextContent('Marketplace');
    expect(screen.getByLabelText('Config (JSON)')).toHaveValue(
      JSON.stringify(SOURCE.config, null, 2),
    );
    expect(screen.getByLabelText('Enabled')).toBeChecked();
  });

  it('preserves a legacy source type outside the canonical list', async () => {
    const onSave = vi.fn<(input: DataSourceUpsert) => Promise<void>>().mockResolvedValue(undefined);
    const legacy: DataSource = { ...SOURCE, sourceType: 'schedule' };

    renderForm(<DataSourceForm source={legacy} onSave={onSave} />);

    expect(screen.getByLabelText('Source type')).toHaveTextContent('schedule');
    await userEvent.click(screen.getByRole('button', { name: 'Save source' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ sourceType: 'schedule' }));
  });

  it('creates a source, trims text fields and parses the JSON config', async () => {
    const onSave = vi.fn<(input: DataSourceUpsert) => Promise<void>>().mockResolvedValue(undefined);

    renderForm(<DataSourceForm onSave={onSave} />);

    await userEvent.type(screen.getByLabelText('Name'), '  New collector  ');
    await chooseOption(userEvent, screen.getByLabelText('Source type'), 'Marketplace');
    fireEvent.change(screen.getByLabelText('Config (JSON)'), {
      target: { value: '{"endpoint":"https://example.com"}' },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Save source' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith({
      name: 'New collector',
      sourceType: 'marketplace',
      enabled: true,
      config: { endpoint: 'https://example.com' },
    });
  });

  it('treats a blank config as an empty object', async () => {
    const onSave = vi.fn<(input: DataSourceUpsert) => Promise<void>>().mockResolvedValue(undefined);

    renderForm(<DataSourceForm onSave={onSave} />);

    await userEvent.type(screen.getByLabelText('Name'), 'New collector');
    await chooseOption(userEvent, screen.getByLabelText('Source type'), 'Trend');
    await userEvent.click(screen.getByRole('button', { name: 'Save source' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0]?.[0]).toMatchObject({ config: {} });
  });

  it('validates required fields before invoking save', async () => {
    const onSave = vi.fn();

    renderForm(<DataSourceForm onSave={onSave} />);

    await userEvent.click(screen.getByRole('button', { name: 'Save source' }));

    expect(await screen.findByText('Name is required.')).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('translates required-field feedback', async () => {
    const onSave = vi.fn();

    renderForm(<DataSourceForm onSave={onSave} />, 'zh-CN');

    await userEvent.click(screen.getByRole('button', { name: '保存数据源' }));

    expect(await screen.findByText('名称为必填项。')).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('rejects invalid JSON config', async () => {
    const onSave = vi.fn();

    renderForm(<DataSourceForm onSave={onSave} />);

    await userEvent.type(screen.getByLabelText('Name'), 'Collector');
    await chooseOption(userEvent, screen.getByLabelText('Source type'), 'Marketplace');
    fireEvent.change(screen.getByLabelText('Config (JSON)'), { target: { value: '{not json' } });
    await userEvent.click(screen.getByRole('button', { name: 'Save source' }));

    expect(await screen.findByText('Config must be valid JSON.')).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('rejects JSON that is not an object', async () => {
    const onSave = vi.fn();

    renderForm(<DataSourceForm onSave={onSave} />);

    await userEvent.type(screen.getByLabelText('Name'), 'Collector');
    await chooseOption(userEvent, screen.getByLabelText('Source type'), 'Marketplace');
    fireEvent.change(screen.getByLabelText('Config (JSON)'), {
      target: { value: '["one", "two"]' },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Save source' }));

    expect(
      await screen.findByText('Config must be a JSON object, not an array or a value.'),
    ).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('keeps the form open and reports a save failure', async () => {
    const onSave = vi
      .fn<(input: DataSourceUpsert) => Promise<void>>()
      .mockRejectedValue({ code: 'INVALID_INPUT', message: 'Invalid data source' });

    renderForm(<DataSourceForm source={SOURCE} onSave={onSave} />);

    await userEvent.click(screen.getByRole('button', { name: 'Save source' }));

    expect(await screen.findByText('Invalid data source')).toBeInTheDocument();
    expect(screen.getByText('Could not save data source')).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('Etsy collector');
  });
});
