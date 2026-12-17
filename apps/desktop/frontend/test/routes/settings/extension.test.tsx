import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ExtensionSettingsPage } from '../../../src/routes/settings/extension';

const { useIpcQueryMock, invokeIpcMock, onMock } = vi.hoisted(() => ({
  useIpcQueryMock: vi.fn(),
  invokeIpcMock: vi.fn(),
  onMock: vi.fn(),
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

const EXTENSION_ID = 'a'.repeat(32);

function mockStatus(status: unknown, options: { error?: unknown } = {}) {
  useIpcQueryMock.mockReturnValue({
    data: status,
    isLoading: false,
    error: options.error ?? null,
    refetch: vi.fn(),
  });
}

beforeEach(() => {
  useIpcQueryMock.mockReset();
  invokeIpcMock.mockReset();
  onMock.mockReset();
  onMock.mockReturnValue(vi.fn());
  window.openscout = {
    on: onMock,
    invoke: vi.fn(),
  } as unknown as Window['openscout'];
});

describe('ExtensionSettingsPage', () => {
  it('shows the approval hint when unpaired', () => {
    mockStatus({ installed: false, connected: false, port: 47831, auth: 'unpaired' });

    render(<ExtensionSettingsPage />);

    expect(useIpcQueryMock).toHaveBeenCalledWith('extension.getStatus');
    expect(screen.getByText(/Open the OpenScout extension in your browser/)).toBeInTheDocument();
    expect(screen.queryByText('Revoke authorization')).not.toBeInTheDocument();
  });

  it('shows the paired extension id and revoke button', () => {
    mockStatus({
      installed: true,
      connected: true,
      port: 47831,
      auth: 'paired',
      extensionId: EXTENSION_ID,
      extensionVersion: '0.1.0',
      lastSeenAt: '2026-12-08T00:00:00.000Z',
    });

    render(<ExtensionSettingsPage />);

    expect(screen.getByText(EXTENSION_ID)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Revoke authorization' })).toBeInTheDocument();
  });

  it('revokes pairing when the revoke button is clicked', async () => {
    mockStatus({
      installed: true,
      connected: true,
      port: 47831,
      auth: 'paired',
      extensionId: EXTENSION_ID,
      extensionVersion: '0.1.0',
    });
    invokeIpcMock.mockResolvedValue({ revoked: true });

    render(<ExtensionSettingsPage />);
    await userEvent.click(screen.getByRole('button', { name: 'Revoke authorization' }));

    await waitFor(() =>
      expect(invokeIpcMock).toHaveBeenCalledWith('extension.revokePairing', undefined),
    );
  });
});
