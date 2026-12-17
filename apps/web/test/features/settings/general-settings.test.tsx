import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider, type Locale } from '../../../src/i18n';
import { GeneralSettings } from '../../../src/features/settings/general-settings';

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

function mockSettings(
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

function renderSettings(locale: Locale = 'zh-CN') {
  return render(
    <I18nProvider initialLocale={locale}>
      <GeneralSettings />
    </I18nProvider>,
  );
}

beforeEach(() => {
  useIpcQueryMock.mockReset();
  invokeIpcMock.mockReset();
});

describe('GeneralSettings', () => {
  it('shows the stored autostart preference', () => {
    mockSettings({ enabled: true, supported: true });
    renderSettings();

    expect(screen.getByRole('switch', { name: '开机自动启动 OpenScout' })).toBeChecked();
  });

  it('persists a toggle through autostart.set', async () => {
    const { refetch } = mockSettings({ enabled: true, supported: true });
    invokeIpcMock.mockResolvedValue({ enabled: false, supported: true });
    renderSettings();

    await userEvent.click(screen.getByRole('switch', { name: '开机自动启动 OpenScout' }));

    await waitFor(() => {
      expect(invokeIpcMock).toHaveBeenCalledWith('autostart.set', { enabled: false });
    });
    expect(refetch).toHaveBeenCalled();
  });

  it('reports a failed update without leaving the switch pending', async () => {
    mockSettings({ enabled: true, supported: true });
    invokeIpcMock.mockRejectedValue({ code: 'INTERNAL', message: 'boom' });
    renderSettings();

    await userEvent.click(screen.getByRole('switch', { name: '开机自动启动 OpenScout' }));

    expect(await screen.findByText('boom')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: '开机自动启动 OpenScout' })).toBeEnabled();
  });

  it('disables the switch and names the load failure when settings cannot be read', () => {
    mockSettings(undefined, { error: { code: 'INTERNAL', message: 'nope' } });
    renderSettings();

    expect(screen.getByText('设置加载失败')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: '开机自动启动 OpenScout' })).toHaveAttribute(
      'data-disabled',
    );
  });

  it('disables the switch when the platform does not support autostart', () => {
    mockSettings({ enabled: false, supported: false });
    renderSettings();

    expect(screen.getByRole('switch', { name: '开机自动启动 OpenScout' })).toHaveAttribute(
      'data-disabled',
    );
    expect(screen.getByText('当前平台不支持开机启动。')).toBeInTheDocument();
  });

  it('renders the English copy for the en locale', () => {
    mockSettings({ enabled: false, supported: true });
    renderSettings('en');

    expect(
      screen.getByRole('switch', { name: 'Start OpenScout automatically at login' }),
    ).not.toBeChecked();
  });
});
