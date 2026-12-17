import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider, type Locale } from '../../../src/i18n';
import { PlatformSettings } from '../../../src/features/settings/platform-settings';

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

const PLATFORMS = [
  { id: 'etsy', name: 'etsy', displayName: 'Etsy', enabled: true },
  { id: 'temu', name: 'temu', displayName: 'Temu', enabled: false },
];

function mockPlatforms(
  data: unknown,
  options: { isLoading?: boolean; error?: unknown } = {},
): { refetch: ReturnType<typeof vi.fn> } {
  const refetch = vi.fn();
  useIpcQueryMock.mockReturnValue({
    data,
    isLoading: options.isLoading ?? false,
    error: options.error ?? null,
    refetch,
  });
  return { refetch };
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

function renderSettings(locale: Locale = 'zh-CN') {
  return render(
    <I18nProvider initialLocale={locale}>
      <PlatformSettings />
    </I18nProvider>,
  );
}

beforeEach(() => {
  useIpcQueryMock.mockReset();
  invokeIpcMock.mockReset();
  window.localStorage.clear();
});

describe('PlatformSettings', () => {
  it('lists platforms with their enabled status and the documented matrix', () => {
    mockPlatforms(PLATFORMS);

    const { container } = renderSettings();

    expect(useIpcQueryMock).toHaveBeenCalledWith('platforms.list');
    const status = screen.getByRole('region', { name: '平台状态' });
    expect(within(status).getByText('Etsy')).toBeInTheDocument();
    expect(within(status).getByText('Temu')).toBeInTheDocument();
    expect(within(status).getByText('已启用')).toBeInTheDocument();
    expect(within(status).getByText('已停用')).toBeInTheDocument();
    expect(screen.getByText('已启用 1/2')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '停用 Etsy' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '启用 Temu' })).toBeInTheDocument();
    expect(within(status).getByText(/已允许采集和研究运行请求该平台/)).toBeInTheDocument();
    expect(within(status).getByText(/采集和研究运行不会请求该平台/)).toBeInTheDocument();

    expect(screen.getByText('连接器能力矩阵')).toBeInTheDocument();
    expect(screen.getByText('卖家详情')).toBeInTheDocument();
    expect(
      screen.getByText('支持搜索、商品详情、卖家店铺详情与评价提取；不提供搜索指标或销售指标。'),
    ).toBeInTheDocument();
    expect(screen.getAllByText('不支持').length).toBeGreaterThan(0);
    expect(container.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(0);
  });

  it('renders English copy with the same platform data', () => {
    mockPlatforms(PLATFORMS);

    renderSettings('en');

    expect(screen.getByRole('heading', { name: 'Platforms' })).toBeInTheDocument();
    expect(screen.getByText('Enabled')).toBeInTheDocument();
    expect(screen.getByText('Disabled')).toBeInTheDocument();
    expect(screen.getByText('1 of 2 enabled')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Disable Etsy' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enable Temu' })).toBeInTheDocument();
    expect(screen.getByText('Connector capability matrix')).toBeInTheDocument();
    expect(screen.getByText('Seller detail')).toBeInTheDocument();
    expect(screen.getAllByText('Not supported').length).toBeGreaterThan(0);
  });

  it('documents Amazon as search, listing, seller and review extraction', () => {
    mockPlatforms(PLATFORMS);

    renderSettings('en');

    const row = screen.getByText('Amazon').closest('tr');
    expect(row).not.toBeNull();
    const cells = within(row as HTMLElement).getAllByRole('cell');
    expect(cells).toHaveLength(7);
    for (const cell of cells.slice(1, 5)) {
      expect(within(cell as HTMLElement).getByText('Supported')).toBeInTheDocument();
    }
    for (const cell of cells.slice(5)) {
      expect(within(cell as HTMLElement).getByText('Not supported')).toBeInTheDocument();
    }
    expect(
      screen.getByText(
        /Search, listing detail, seller storefront detail and review extraction; reviews require a signed-in Amazon session/,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Seller pages.*not extracted/i)).not.toBeInTheDocument();
  });

  it('enables a platform through IPC and refetches the catalogue', async () => {
    const { refetch } = mockPlatforms(PLATFORMS);
    invokeIpcMock.mockResolvedValue({ ...PLATFORMS[1], enabled: true });

    renderSettings();
    await userEvent.click(screen.getByRole('button', { name: '启用 Temu' }));

    await waitFor(() =>
      expect(invokeIpcMock).toHaveBeenCalledWith('platforms.setEnabled', {
        id: 'temu',
        enabled: true,
      }),
    );
    expect(refetch).toHaveBeenCalled();
  });

  it('disables an enabled platform through IPC', async () => {
    mockPlatforms(PLATFORMS);
    invokeIpcMock.mockResolvedValue({ ...PLATFORMS[0], enabled: false });

    renderSettings();
    await userEvent.click(screen.getByRole('button', { name: '停用 Etsy' }));

    await waitFor(() =>
      expect(invokeIpcMock).toHaveBeenCalledWith('platforms.setEnabled', {
        id: 'etsy',
        enabled: false,
      }),
    );
  });

  it('renames a platform through IPC and refetches the catalogue', async () => {
    const { refetch } = mockPlatforms(PLATFORMS);
    invokeIpcMock.mockResolvedValue({ ...PLATFORMS[0], displayName: 'Etsy US' });

    renderSettings();
    await userEvent.click(screen.getByRole('button', { name: '编辑 Etsy 的显示名称' }));
    const input = screen.getByRole('textbox', { name: '显示名称' });
    await userEvent.clear(input);
    await userEvent.type(input, 'Etsy US');
    await userEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() =>
      expect(invokeIpcMock).toHaveBeenCalledWith('platforms.update', {
        id: 'etsy',
        displayName: 'Etsy US',
      }),
    );
    expect(refetch).toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '编辑 Etsy 的显示名称' })).toBeInTheDocument(),
    );
  });

  it('rejects an empty display name without calling IPC', async () => {
    mockPlatforms(PLATFORMS);

    renderSettings();
    await userEvent.click(screen.getByRole('button', { name: '编辑 Etsy 的显示名称' }));
    const input = screen.getByRole('textbox', { name: '显示名称' });
    await userEvent.clear(input);
    await userEvent.type(input, '   ');
    await userEvent.click(screen.getByRole('button', { name: '保存' }));

    expect(screen.getByText('显示名称不能为空。')).toBeInTheDocument();
    expect(invokeIpcMock).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: '显示名称' })).toBeInTheDocument();
  });

  it('keeps the rename form open and surfaces a failed update', async () => {
    mockPlatforms(PLATFORMS);
    invokeIpcMock.mockRejectedValue({
      code: 'DATABASE_ERROR',
      message: 'Unable to rename the platform',
    });

    renderSettings();
    await userEvent.click(screen.getByRole('button', { name: '编辑 Etsy 的显示名称' }));
    const input = screen.getByRole('textbox', { name: '显示名称' });
    await userEvent.clear(input);
    await userEvent.type(input, 'Etsy US');
    await userEvent.click(screen.getByRole('button', { name: '保存' }));

    expect(await screen.findByText('DATABASE_ERROR')).toBeInTheDocument();
    expect(screen.getByText('Unable to rename the platform')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: '显示名称' })).toBeInTheDocument();
  });

  it('shows a loading skeleton while the catalogue is loading', () => {
    mockPlatforms(undefined, { isLoading: true });

    const { container } = renderSettings();

    expect(container.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
  });

  it('shows an honest empty state when no platforms are configured', () => {
    mockPlatforms([]);

    renderSettings();

    expect(screen.getByText('尚未配置平台')).toBeInTheDocument();
    expect(screen.getByText('已启用 0/0')).toBeInTheDocument();
  });

  it('surfaces catalogue query errors with a retry', async () => {
    const { refetch } = mockPlatforms(undefined, {
      error: new Error('Platform catalogue is not available yet'),
    });

    renderSettings();

    expect(screen.getByText('平台目录不可用')).toBeInTheDocument();
    expect(screen.getByText('Platform catalogue is not available yet')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(refetch).toHaveBeenCalled();
  });

  it('surfaces a toggle failure instead of claiming the platform changed', async () => {
    mockPlatforms(PLATFORMS);
    invokeIpcMock.mockRejectedValue({
      code: 'DATABASE_ERROR',
      message: 'Unable to update the platform',
    });

    renderSettings();
    await userEvent.click(screen.getByRole('button', { name: '启用 Temu' }));

    expect(await screen.findByText('DATABASE_ERROR')).toBeInTheDocument();
    expect(screen.getByText('Unable to update the platform')).toBeInTheDocument();
  });

  it('tracks pending state per platform while two toggles run concurrently', async () => {
    const { refetch } = mockPlatforms(PLATFORMS);
    const etsy = deferred<unknown>();
    const temu = deferred<unknown>();
    invokeIpcMock.mockImplementation((channel: string, payload: { id: string }) => {
      expect(channel).toBe('platforms.setEnabled');
      return payload.id === 'etsy' ? etsy.promise : temu.promise;
    });

    renderSettings();

    await userEvent.click(screen.getByRole('button', { name: '停用 Etsy' }));
    await userEvent.click(screen.getByRole('button', { name: '启用 Temu' }));

    // Both rows are pending independently, not just the last one clicked.
    let pendingButtons = screen.getAllByRole('button', { name: '正在更新…' });
    expect(pendingButtons).toHaveLength(2);
    expect(pendingButtons.every((button) => (button as HTMLButtonElement).disabled)).toBe(true);

    expect(invokeIpcMock).toHaveBeenCalledWith('platforms.setEnabled', {
      id: 'etsy',
      enabled: false,
    });
    expect(invokeIpcMock).toHaveBeenCalledWith('platforms.setEnabled', {
      id: 'temu',
      enabled: true,
    });

    // Finishing Etsy must not clear Temu's pending state.
    await act(async () => {
      etsy.resolve({});
    });
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: '正在更新…' })).toHaveLength(1),
    );
    expect(screen.getByRole('button', { name: '正在更新…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '停用 Etsy' })).toBeEnabled();
    expect(refetch).toHaveBeenCalledTimes(1);

    await act(async () => {
      temu.resolve({});
    });
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: '正在更新…' })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole('button', { name: '启用 Temu' })).toBeEnabled();
    expect(refetch).toHaveBeenCalledTimes(2);
  });

  it('clears a previous action error when a new toggle starts', async () => {
    mockPlatforms(PLATFORMS);
    invokeIpcMock.mockRejectedValueOnce({
      code: 'DATABASE_ERROR',
      message: 'Unable to update the platform',
    });

    renderSettings();
    await userEvent.click(screen.getByRole('button', { name: '启用 Temu' }));
    expect(await screen.findByText('DATABASE_ERROR')).toBeInTheDocument();

    const second = deferred<unknown>();
    invokeIpcMock.mockImplementationOnce(() => second.promise);

    await userEvent.click(screen.getByRole('button', { name: '停用 Etsy' }));

    expect(screen.queryByText('DATABASE_ERROR')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '正在更新…' })).toBeDisabled();

    await act(async () => {
      second.resolve({});
    });
  });
});
