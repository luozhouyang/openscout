import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider, type Locale } from '../../i18n';
import { GeneralSettings } from './general-settings';

const { useIpcQueryMock, invokeIpcMock } = vi.hoisted(() => ({
  useIpcQueryMock: vi.fn(),
  invokeIpcMock: vi.fn(),
}));

vi.mock('../../hooks/use-ipc-query', () => ({
  useIpcQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

vi.mock('../../lib/ipc', () => ({
  invokeIpc: (...args: unknown[]) => invokeIpcMock(...args),
  isIpcClientError: (value: unknown) =>
    typeof value === 'object' && value !== null && 'code' in value,
}));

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
  it('shows the stored close-to-tray preference', () => {
    mockSettings({ closeToTray: true });
    renderSettings();

    expect(screen.getByRole('switch', { name: '关闭时最小化到托盘' })).toBeChecked();
  });

  it('persists a toggle through settings.updateWindow', async () => {
    const { refetch } = mockSettings({ closeToTray: true });
    invokeIpcMock.mockResolvedValue({ closeToTray: false });
    renderSettings();

    await userEvent.click(screen.getByRole('switch', { name: '关闭时最小化到托盘' }));

    await waitFor(() => {
      expect(invokeIpcMock).toHaveBeenCalledWith('settings.updateWindow', { closeToTray: false });
    });
    expect(refetch).toHaveBeenCalled();
  });

  it('reports a failed update without leaving the switch pending', async () => {
    mockSettings({ closeToTray: true });
    invokeIpcMock.mockRejectedValue({ code: 'INTERNAL', message: 'boom' });
    renderSettings();

    await userEvent.click(screen.getByRole('switch', { name: '关闭时最小化到托盘' }));

    expect(await screen.findByText('boom')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: '关闭时最小化到托盘' })).toBeEnabled();
  });

  it('disables the switch and names the load failure when settings cannot be read', () => {
    mockSettings(undefined, { error: { code: 'INTERNAL', message: 'nope' } });
    renderSettings();

    expect(screen.getByText('设置加载失败')).toBeInTheDocument();
    // The ui switch marks its disabled state with `data-disabled`, not `disabled`.
    expect(screen.getByRole('switch', { name: '关闭时最小化到托盘' })).toHaveAttribute(
      'data-disabled',
    );
  });

  it('renders the English copy for the en locale', () => {
    mockSettings({ closeToTray: false });
    renderSettings('en');

    expect(screen.getByRole('switch', { name: 'Minimize to tray on close' })).not.toBeChecked();
  });
});
