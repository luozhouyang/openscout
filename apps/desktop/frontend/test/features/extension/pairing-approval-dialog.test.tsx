import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PairingApprovalDialog } from '../../../src/features/extension/pairing-approval-dialog';

const { invokeBindingMock } = vi.hoisted(() => ({
  invokeBindingMock: vi.fn(),
}));

const listeners = new Map<string, (payload: unknown) => void>();

vi.mock('../../../src/hooks/use-wails-event', () => ({
  subscribeWailsEvent: (event: string, listener: (payload: unknown) => void) => {
    listeners.set(event, listener);
    return vi.fn();
  },
  useWailsEvent: vi.fn(),
}));

vi.mock('../../../src/lib/bindings', async () => {
  const { createBindingsMock } = await import('../../../src/test-support/bindings-mock');
  return createBindingsMock((path: string, ...args: unknown[]) => invokeBindingMock(path, ...args));
});

beforeEach(() => {
  invokeBindingMock.mockReset();
  listeners.clear();
  invokeBindingMock.mockResolvedValue({ ok: true });
});

const EXTENSION_ID = 'a'.repeat(32);

const REQUEST = {
  requestId: 'request-1',
  extensionId: EXTENSION_ID,
  extensionVersion: '0.1.0',
  requestedAt: '2026-12-08T00:00:00.000Z',
};

function emit(event: string, payload: unknown): void {
  act(() => {
    listeners.get(event)?.(payload);
  });
}

describe('PairingApprovalDialog', () => {
  it('recovers a pending request when the window reopens', async () => {
    invokeBindingMock.mockResolvedValue({
      installed: false,
      connected: false,
      auth: 'pending',
      pendingRequest: REQUEST,
    });

    render(<PairingApprovalDialog />);

    // No pairingRequest event is emitted: the mount-time status read must be
    // enough to show the dialog after the renderer lost the original event.
    expect(await screen.findByText(EXTENSION_ID)).toBeInTheDocument();
  });

  it('approves the pairing request with its id', async () => {
    render(<PairingApprovalDialog />);
    emit('extension.pairingRequest', REQUEST);

    expect(await screen.findByText(EXTENSION_ID)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Allow' }));

    await waitFor(() =>
      expect(invokeBindingMock).toHaveBeenCalledWith('ExtensionService.RespondPairing', {
        requestId: 'request-1',
        approve: true,
      }),
    );
  });

  it('denies the pairing request with its id', async () => {
    render(<PairingApprovalDialog />);
    emit('extension.pairingRequest', REQUEST);

    await userEvent.click(screen.getByRole('button', { name: 'Deny' }));

    await waitFor(() =>
      expect(invokeBindingMock).toHaveBeenCalledWith('ExtensionService.RespondPairing', {
        requestId: 'request-1',
        approve: false,
      }),
    );
  });

  it('dismisses the dialog when the status is no longer pending', async () => {
    render(<PairingApprovalDialog />);
    emit('extension.pairingRequest', REQUEST);
    expect(await screen.findByText(EXTENSION_ID)).toBeInTheDocument();

    invokeBindingMock.mockResolvedValue({ installed: false, connected: false, auth: 'unpaired' });
    emit('extension.statusChanged', { installed: false, connected: false, auth: 'unpaired' });

    await waitFor(() => expect(screen.queryByText(EXTENSION_ID)).not.toBeInTheDocument());
  });

  it('keeps the dialog while the status is still pending', async () => {
    render(<PairingApprovalDialog />);
    emit('extension.pairingRequest', REQUEST);
    expect(await screen.findByText(EXTENSION_ID)).toBeInTheDocument();

    invokeBindingMock.mockResolvedValue({ installed: false, connected: true, auth: 'pending' });
    emit('extension.statusChanged', { installed: false, connected: true, auth: 'pending' });

    await Promise.resolve();
    expect(screen.getByText(EXTENSION_ID)).toBeInTheDocument();
  });
});
