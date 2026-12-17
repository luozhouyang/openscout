import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { AboutSettingsPage } from '../../../src/routes/settings/about';

const { updateMock, useIpcQueryMock, invokeIpcMock } = vi.hoisted(() => ({
  updateMock: vi.fn(),
  useIpcQueryMock: vi.fn(),
  invokeIpcMock: vi.fn(),
}));

vi.mock('../../../src/features/updates/use-update-status', () => ({
  useUpdateStatus: () => updateMock(),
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

const STATUS = {
  state: 'up-to-date',
  currentVersion: '0.1.0',
  installable: false,
  channel: 'stable',
  checkedAt: '2026-12-09T00:00:00.000Z',
} as const;

function mockUpdate(overrides: Record<string, unknown> = {}) {
  updateMock.mockReturnValue({
    status: STATUS,
    error: undefined,
    pending: false,
    check: vi.fn(),
    install: vi.fn(),
    openReleasePage: vi.fn(),
    ...overrides,
  });
}

function renderPage() {
  return render(
    <I18nProvider initialLocale="en">
      <AboutSettingsPage />
    </I18nProvider>,
  );
}

beforeEach(() => {
  updateMock.mockReset();
  useIpcQueryMock.mockReset();
  invokeIpcMock.mockReset();
  useIpcQueryMock.mockReturnValue({ data: undefined, isLoading: false, error: null });
  invokeIpcMock.mockResolvedValue({ ok: true });
});

describe('AboutSettingsPage', () => {
  it('shows the current version and update state', () => {
    mockUpdate();
    renderPage();

    expect(screen.getByText(/Current version 0.1.0/)).toBeInTheDocument();
    expect(screen.getByText('Up to date')).toBeInTheDocument();
  });

  it('shows the update channel and last checked time', () => {
    mockUpdate();
    renderPage();

    expect(screen.getByText('Channel stable')).toBeInTheDocument();
    expect(screen.getByText(/Last checked:/)).toBeInTheDocument();
  });

  it('hides the last checked line when checkedAt is absent', () => {
    mockUpdate({ status: { ...STATUS, checkedAt: undefined } });
    renderPage();

    expect(screen.getByText('Channel stable')).toBeInTheDocument();
    expect(screen.queryByText(/Last checked:/)).not.toBeInTheDocument();
  });

  it('installs a downloaded update', async () => {
    const install = vi.fn();
    mockUpdate({
      status: {
        ...STATUS,
        state: 'downloaded',
        availableVersion: '0.2.0',
        installable: true,
      },
      install,
    });
    renderPage();

    await userEvent.click(screen.getByRole('button', { name: 'Restart and install' }));
    expect(install).toHaveBeenCalledTimes(1);
  });

  it('shows the store button when the extension is outdated', async () => {
    mockUpdate();
    useIpcQueryMock.mockReturnValue({
      data: {
        installed: true,
        connected: true,
        extensionVersion: '0.0.9',
        recommendedVersion: '0.1.0',
        updateRecommended: true,
      },
      isLoading: false,
      error: null,
    });
    renderPage();

    await userEvent.click(screen.getByRole('button', { name: 'Open store page' }));
    await waitFor(() =>
      expect(invokeIpcMock).toHaveBeenCalledWith('extension.openStorePage', undefined),
    );
  });

  it('renders the mapped update error', () => {
    mockUpdate({
      status: {
        ...STATUS,
        state: 'error',
        error: { kind: 'network', code: 'ENOTFOUND', message: 'offline', retryable: true },
      },
    });
    renderPage();

    expect(screen.getByText(/update server could not be reached/)).toBeInTheDocument();
  });
});
