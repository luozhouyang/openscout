import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider, type Locale } from '../../../src/i18n';
import { DatabaseSettings, formatBytes } from '../../../src/features/settings/database-settings';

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

const DATABASE_PATH = '/Users/test/Library/Application Support/OpenScout/store.sqlite';
const SCHEMA_VERSION = 'd1f2a3b4c5e6f708';

const INFO = {
  path: DATABASE_PATH,
  sizeBytes: 204800,
  schemaVersion: SCHEMA_VERSION,
  walMode: true,
};

const BACKUP_RESULT = {
  filePath: '/Users/test/Library/Application Support/OpenScout/backups/backup-1.sqlite',
  sizeBytes: 5 * 1024 * 1024,
  createdAt: '2026-12-08T10:00:00.000Z',
};

function mockInfo(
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
      <DatabaseSettings />
    </I18nProvider>,
  );
}

beforeEach(() => {
  useIpcQueryMock.mockReset();
  invokeIpcMock.mockReset();
  window.localStorage.clear();
});

describe('formatBytes', () => {
  it('renders exact zeroes, small sizes and rounded large sizes', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(204800)).toBe('200 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5 MB');
  });
});

describe('DatabaseSettings', () => {
  it('renders the live database path, size, WAL mode and schema version', () => {
    mockInfo(INFO);

    renderSettings();

    expect(useIpcQueryMock).toHaveBeenCalledWith('database.getInfo');
    expect(screen.getByText(DATABASE_PATH)).toBeInTheDocument();
    expect(screen.getByText('200 KB')).toBeInTheDocument();
    expect(screen.getAllByText('已启用 WAL').length).toBeGreaterThan(0);
    expect(screen.getByText(SCHEMA_VERSION)).toBeInTheDocument();
    expect(screen.getByText('路径')).toBeInTheDocument();
    expect(screen.getByText('架构版本')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '立即备份' })).toBeInTheDocument();
  });

  it('renders English copy with the same diagnostics', () => {
    mockInfo(INFO);

    renderSettings('en');

    expect(screen.getByRole('heading', { name: 'Database' })).toBeInTheDocument();
    expect(screen.getByText('Path')).toBeInTheDocument();
    expect(screen.getByText('Schema version')).toBeInTheDocument();
    expect(screen.getAllByText('WAL enabled').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Backup now' })).toBeInTheDocument();
  });

  it('creates a backup through IPC and shows the resulting file', async () => {
    mockInfo(INFO);
    invokeIpcMock.mockResolvedValue(BACKUP_RESULT);

    renderSettings();
    await userEvent.click(screen.getByRole('button', { name: '立即备份' }));

    await waitFor(() => expect(invokeIpcMock).toHaveBeenCalledWith('database.backup', {}));
    expect(await screen.findByText('备份已创建')).toBeInTheDocument();
    expect(screen.getByText(BACKUP_RESULT.filePath)).toBeInTheDocument();
    expect(screen.getByText(/5 MB/)).toBeInTheDocument();
  });

  it('disables the button while the backup is running', async () => {
    mockInfo(INFO);
    let resolveBackup: ((value: unknown) => void) | undefined;
    invokeIpcMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveBackup = resolve;
        }),
    );

    renderSettings();
    await userEvent.click(screen.getByRole('button', { name: '立即备份' }));

    expect(screen.getByRole('button', { name: '正在备份…' })).toBeDisabled();

    await act(async () => {
      resolveBackup?.(BACKUP_RESULT);
    });

    expect(await screen.findByText('备份已创建')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '立即备份' })).not.toBeDisabled();
  });

  it('shows a backup error instead of a success state', async () => {
    mockInfo(INFO);
    invokeIpcMock.mockRejectedValue({
      code: 'DATABASE_ERROR',
      message: 'No space left on device',
    });

    renderSettings();
    await userEvent.click(screen.getByRole('button', { name: '立即备份' }));

    expect(await screen.findByText('DATABASE_ERROR')).toBeInTheDocument();
    expect(screen.getByText('No space left on device')).toBeInTheDocument();
    expect(screen.queryByText('备份已创建')).not.toBeInTheDocument();
  });

  it('shows a loading skeleton while diagnostics load', () => {
    mockInfo(undefined, { isLoading: true });

    const { container } = renderSettings();

    expect(container.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
  });

  it('surfaces diagnostics errors with a retry', async () => {
    const { refetch } = mockInfo(undefined, {
      error: new Error('Database diagnostics are not available yet'),
    });

    renderSettings();

    expect(screen.getByText('数据库诊断不可用')).toBeInTheDocument();
    expect(screen.getByText('Database diagnostics are not available yet')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(refetch).toHaveBeenCalled();
  });
});
