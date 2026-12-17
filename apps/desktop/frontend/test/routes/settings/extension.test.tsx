import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ExtensionSettingsPage } from '../../../src/routes/settings/extension';

const { useIpcQueryMock, invokeBindingMock } = vi.hoisted(() => ({
  useIpcQueryMock: vi.fn(),
  invokeBindingMock: vi.fn(),
}));

vi.mock('../../../src/hooks/use-binding-query', () => ({
  useBindingQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

vi.mock('../../../src/hooks/use-wails-event', () => ({
  useWailsEvent: vi.fn(),
  subscribeWailsEvent: vi.fn(() => vi.fn()),
}));

vi.mock('../../../src/lib/bindings', async () => {
  const { createBindingsMock } = await import('../../../src/test-support/bindings-mock');
  return createBindingsMock((path: string, ...args: unknown[]) => invokeBindingMock(path, ...args));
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
  invokeBindingMock.mockReset();
});

describe('ExtensionSettingsPage', () => {
  it('shows the approval hint when unpaired', () => {
    mockStatus({ installed: false, connected: false, port: 47831, auth: 'unpaired' });

    render(<ExtensionSettingsPage />);

    expect(useIpcQueryMock).toHaveBeenCalledWith(['extension', 'getStatus'], expect.any(Function));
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
    invokeBindingMock.mockResolvedValue({ revoked: true });

    render(<ExtensionSettingsPage />);
    await userEvent.click(screen.getByRole('button', { name: 'Revoke authorization' }));

    await waitFor(() =>
      expect(invokeBindingMock).toHaveBeenCalledWith('ExtensionService.RevokePairing'),
    );
  });
});
