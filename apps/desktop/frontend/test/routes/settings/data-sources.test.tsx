import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { DataSource } from '@openscout/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { DataSourcesSettingsPage } from '../../../src/routes/settings/data-sources';

const { useIpcQueryMock, invokeIpcMock } = vi.hoisted(() => ({
  useIpcQueryMock: vi.fn(),
  invokeIpcMock: vi.fn(),
}));

vi.mock('../../../src/hooks/use-api-query', () => ({
  useApiQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

vi.mock('../../../src/lib/ipc', () => ({
  invokeIpc: (...args: unknown[]) => invokeIpcMock(...args),
  isIpcClientError: (value: unknown) =>
    typeof value === 'object' && value !== null && 'code' in value,
}));
vi.mock('../../../src/lib/api-client', async () => {
  const ipc = await import('../../../src/lib/ipc');
  const invoke = (ipc as { invokeIpc?: (channel: string, ...args: unknown[]) => unknown })
    .invokeIpc;
  const createProxy = (path: string[] = []): unknown =>
    new Proxy(() => undefined, {
      get(_target, property) {
        if (typeof property !== 'string' || property === 'then') return undefined;
        return createProxy([...path, property]);
      },
      apply(_target, _thisArg, args: unknown[]) {
        return invoke?.(path.join('.'), ...args);
      },
    });
  return { apiClient: createProxy() };
});

const MARKETPLACE: DataSource = {
  id: 'source-1',
  name: 'Etsy collector',
  sourceType: 'marketplace',
  enabled: true,
  config: { endpoint: 'https://api.example.com' },
};

const SCHEDULE: DataSource = {
  id: 'source-2',
  name: 'Nightly crawl',
  sourceType: 'schedule',
  enabled: false,
  config: {},
};

function mockQuery(
  data: unknown,
  options: { error?: Error; isLoading?: boolean } = {},
): ReturnType<typeof vi.fn> {
  const refetch = vi.fn().mockResolvedValue(undefined);
  useIpcQueryMock.mockReturnValue({
    data,
    isLoading: options.isLoading ?? false,
    error: options.error ?? null,
    refetch,
  });
  return refetch;
}

function renderPage(locale: 'zh-CN' | 'en' = 'zh-CN') {
  return render(
    <I18nProvider initialLocale={locale}>
      <DataSourcesSettingsPage />
    </I18nProvider>,
  );
}

beforeEach(() => {
  useIpcQueryMock.mockReset();
  invokeIpcMock.mockReset();
  window.localStorage.clear();
});

describe('DataSourcesSettingsPage', () => {
  it('lists sources with type, enabled state and a config summary', () => {
    mockQuery([MARKETPLACE, SCHEDULE]);

    renderPage();

    expect(useIpcQueryMock).toHaveBeenCalledWith('dataSources.list');
    expect(
      screen.getByText('Etsy collector', { selector: '[data-slot="card-title"]' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Nightly crawl', { selector: '[data-slot="card-title"]' }),
    ).toBeInTheDocument();
    expect(screen.getByText('marketplace')).toBeInTheDocument();
    expect(screen.getByText('schedule')).toBeInTheDocument();
    expect(screen.getByText('已启用')).toBeInTheDocument();
    expect(screen.getByText('已禁用')).toBeInTheDocument();
    expect(screen.getByText('已启用 1/2')).toBeInTheDocument();
    expect(screen.getByText('{"endpoint":"https://api.example.com"}')).toBeInTheDocument();
    expect(screen.getByText('无配置')).toBeInTheDocument();
  });

  it('renders Chinese by default and English when selected', async () => {
    mockQuery([MARKETPLACE]);

    const zh = renderPage('zh-CN');

    expect(screen.getByRole('heading', { level: 1, name: '数据源' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '添加数据源' })).toBeInTheDocument();
    expect(screen.getByText('已启用')).toBeInTheDocument();

    zh.unmount();

    renderPage('en');

    expect(screen.getByRole('heading', { level: 1, name: 'Data Sources' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add source' })).toBeInTheDocument();
    expect(screen.getByText('Enabled')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Delete Etsy collector' }));

    expect(screen.getByText('Delete data source?')).toBeInTheDocument();
    expect(screen.getByText('Delete "Etsy collector"? This cannot be undone.')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Confirm delete Etsy collector' }),
    ).toBeInTheDocument();
  });

  it('shows a loading skeleton while sources load', () => {
    mockQuery(undefined, { isLoading: true });

    renderPage();

    expect(document.querySelector('[data-slot="skeleton"]')).not.toBeNull();
    expect(screen.getByRole('status', { name: '正在加载数据源…' })).toBeInTheDocument();
    expect(screen.queryByText('尚未配置数据源')).not.toBeInTheDocument();
  });

  it('shows an empty state when no source is configured', () => {
    mockQuery([]);

    renderPage();

    expect(screen.getByText('尚未配置数据源')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '添加第一个数据源' })).toBeInTheDocument();
  });

  it('shows the list error and retries', async () => {
    const refetch = mockQuery(undefined, {
      error: new Error('Unable to read data sources'),
    });

    renderPage();

    expect(await screen.findByText('数据源不可用')).toBeInTheDocument();
    expect(screen.getByText('Unable to read data sources')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('creates a source with a valid JSON config, refreshes and reports success', async () => {
    const refetch = mockQuery([]);
    invokeIpcMock.mockResolvedValue({ ...MARKETPLACE, name: 'My collector' });

    renderPage();

    await userEvent.click(screen.getByRole('button', { name: '添加数据源' }));
    await userEvent.type(screen.getByLabelText('名称'), 'My collector');
    await userEvent.type(screen.getByLabelText('来源类型'), 'marketplace');
    fireEvent.change(screen.getByLabelText('配置（JSON）'), {
      target: { value: '{"endpoint":"https://example.com","batchSize":10}' },
    });
    await userEvent.click(screen.getByRole('button', { name: '保存数据源' }));

    await waitFor(() =>
      expect(invokeIpcMock).toHaveBeenCalledWith('dataSources.save', {
        name: 'My collector',
        sourceType: 'marketplace',
        enabled: true,
        config: { endpoint: 'https://example.com', batchSize: 10 },
      }),
    );
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('My collector 已保存。')).toBeInTheDocument();
    expect(screen.queryByLabelText('名称')).not.toBeInTheDocument();
  });

  it('blocks saving when the config is not valid JSON', async () => {
    mockQuery([]);

    renderPage();

    await userEvent.click(screen.getByRole('button', { name: '添加数据源' }));
    await userEvent.type(screen.getByLabelText('名称'), 'My collector');
    await userEvent.type(screen.getByLabelText('来源类型'), 'marketplace');
    fireEvent.change(screen.getByLabelText('配置（JSON）'), { target: { value: '{invalid' } });
    await userEvent.click(screen.getByRole('button', { name: '保存数据源' }));

    expect(await screen.findByText('配置必须是有效的 JSON。')).toBeInTheDocument();
    expect(invokeIpcMock).not.toHaveBeenCalled();
  });

  it('edits a source, keeping the parsed config, and refreshes the list', async () => {
    const refetch = mockQuery([MARKETPLACE]);
    invokeIpcMock.mockResolvedValue({
      ...MARKETPLACE,
      name: 'Etsy collector renamed',
      enabled: false,
    });

    renderPage();

    await userEvent.click(screen.getByRole('button', { name: '编辑 Etsy collector' }));
    expect(screen.getByLabelText('名称')).toHaveValue('Etsy collector');
    expect(screen.getByLabelText('配置（JSON）')).toHaveValue(
      JSON.stringify(MARKETPLACE.config, null, 2),
    );

    const name = screen.getByLabelText('名称');
    await userEvent.clear(name);
    await userEvent.type(name, 'Etsy collector renamed');
    await userEvent.click(screen.getByLabelText('启用'));
    await userEvent.click(screen.getByRole('button', { name: '保存数据源' }));

    await waitFor(() =>
      expect(invokeIpcMock).toHaveBeenCalledWith('dataSources.save', {
        id: 'source-1',
        name: 'Etsy collector renamed',
        sourceType: 'marketplace',
        enabled: false,
        config: { endpoint: 'https://api.example.com' },
      }),
    );
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Etsy collector renamed 已保存。')).toBeInTheDocument();
  });

  it('asks for confirmation before deleting and does nothing until confirmed', async () => {
    mockQuery([MARKETPLACE]);

    renderPage();

    await userEvent.click(screen.getByRole('button', { name: '删除 Etsy collector' }));

    expect(screen.getByText('删除数据源？')).toBeInTheDocument();
    expect(screen.getByText('删除“Etsy collector”？此操作无法撤销。')).toBeInTheDocument();
    expect(invokeIpcMock).not.toHaveBeenCalled();
  });

  it('cancels a pending delete without calling IPC', async () => {
    mockQuery([MARKETPLACE]);

    renderPage();

    await userEvent.click(screen.getByRole('button', { name: '删除 Etsy collector' }));
    await userEvent.click(screen.getByRole('button', { name: '取消删除 Etsy collector' }));

    expect(screen.queryByText('删除数据源？')).not.toBeInTheDocument();
    expect(invokeIpcMock).not.toHaveBeenCalled();
  });

  it('deletes a confirmed source, refetches and reports success', async () => {
    const refetch = mockQuery([MARKETPLACE]);
    invokeIpcMock.mockResolvedValue({ deleted: true });

    renderPage();

    await userEvent.click(screen.getByRole('button', { name: '删除 Etsy collector' }));
    expect(invokeIpcMock).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: '确认删除 Etsy collector' }));

    await waitFor(() =>
      expect(invokeIpcMock).toHaveBeenCalledWith('dataSources.delete', { id: 'source-1' }),
    );
    expect(await screen.findByText('Etsy collector 已删除。')).toBeInTheDocument();
    expect(screen.getByText('数据源已删除')).toBeInTheDocument();
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('删除数据源？')).not.toBeInTheDocument();
  });

  it('reports an already-deleted source without claiming success', async () => {
    const refetch = mockQuery([MARKETPLACE]);
    invokeIpcMock.mockResolvedValue({ deleted: false });

    renderPage();

    await userEvent.click(screen.getByRole('button', { name: '删除 Etsy collector' }));
    await userEvent.click(screen.getByRole('button', { name: '确认删除 Etsy collector' }));

    await waitFor(() =>
      expect(invokeIpcMock).toHaveBeenCalledWith('dataSources.delete', { id: 'source-1' }),
    );
    expect(await screen.findByText('Etsy collector 已被删除或不存在。')).toBeInTheDocument();
    expect(screen.getByText('数据源已不存在')).toBeInTheDocument();
    expect(screen.queryByText('Etsy collector 已删除。')).not.toBeInTheDocument();
    expect(screen.queryByText('数据源已删除')).not.toBeInTheDocument();
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('删除数据源？')).not.toBeInTheDocument();
  });

  it('shows a delete error without removing the confirmation step', async () => {
    mockQuery([MARKETPLACE]);
    invokeIpcMock.mockRejectedValue({
      code: 'INTERNAL_ERROR',
      message: 'The data source could not be deleted',
    });

    renderPage();

    await userEvent.click(screen.getByRole('button', { name: '删除 Etsy collector' }));
    await userEvent.click(screen.getByRole('button', { name: '确认删除 Etsy collector' }));

    expect(await screen.findByText('The data source could not be deleted')).toBeInTheDocument();
    expect(screen.getByText('删除失败')).toBeInTheDocument();
    expect(screen.getByText('删除数据源？')).toBeInTheDocument();
  });
});
