import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PairingApprovalDialog } from '../../../src/features/extension/pairing-approval-dialog';
import { I18nProvider, type Locale } from '../../../src/i18n';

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

const EXTENSION_ID = 'a'.repeat(32);

const REQUEST = {
  requestId: 'request-1',
  extensionId: EXTENSION_ID,
  extensionVersion: '0.1.0',
  requestedAt: '2026-12-08T00:00:00.000Z',
};

interface ExtensionStatusPayload {
  installed: boolean;
  connected: boolean;
  auth: 'paired' | 'unpaired' | 'pending' | 'unauthorized';
  pendingRequest?: typeof REQUEST;
}

let currentStatus: ExtensionStatusPayload;

beforeEach(() => {
  invokeBindingMock.mockReset();
  listeners.clear();
  currentStatus = { installed: false, connected: false, auth: 'unpaired' };
  invokeBindingMock.mockImplementation((method: string) => {
    if (method === 'ExtensionService.GetStatus') {
      return Promise.resolve(currentStatus);
    }
    return Promise.resolve({ ok: true });
  });
});

function emit(event: string, payload: unknown): void {
  act(() => {
    listeners.get(event)?.(payload);
  });
}

function pendingStatus(request = REQUEST): ExtensionStatusPayload {
  return {
    installed: false,
    connected: false,
    auth: 'pending',
    pendingRequest: request,
  };
}

function emitPairingRequest(request = REQUEST): void {
  currentStatus = pendingStatus(request);
  emit('extension.pairingRequest', request);
}

function statusChecks(): number {
  return invokeBindingMock.mock.calls.filter(
    ([method]) => method === 'ExtensionService.GetStatus',
  ).length;
}

function renderDialog(locale: Locale = 'en') {
  return render(
    <I18nProvider initialLocale={locale}>
      <PairingApprovalDialog />
    </I18nProvider>,
  );
}

describe('PairingApprovalDialog', () => {
  it('recovers a pending request when the window reopens', async () => {
    currentStatus = pendingStatus();

    renderDialog();

    // No pairingRequest event is emitted: the mount-time status read must be
    // enough to show the dialog after the renderer lost the original event.
    expect(await screen.findByText(EXTENSION_ID)).toBeInTheDocument();
  });

  it('approves the pairing request with its id', async () => {
    renderDialog();
    emitPairingRequest();

    expect(await screen.findByText(EXTENSION_ID)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Allow' }));

    await waitFor(() =>
      expect(invokeBindingMock).toHaveBeenCalledWith('ExtensionService.RespondPairing', {
        requestId: 'request-1',
        approve: true,
      }),
    );
    await waitFor(() => expect(screen.queryByText(EXTENSION_ID)).not.toBeInTheDocument());
  });

  it('denies the pairing request with its id', async () => {
    renderDialog();
    emitPairingRequest();

    await userEvent.click(await screen.findByRole('button', { name: 'Deny' }));

    await waitFor(() =>
      expect(invokeBindingMock).toHaveBeenCalledWith('ExtensionService.RespondPairing', {
        requestId: 'request-1',
        approve: false,
      }),
    );
  });

  it('ignores repeated Allow clicks while the request is in flight', async () => {
    let resolveRespond: ((value: unknown) => void) | undefined;
    invokeBindingMock.mockImplementation((method: string) => {
      if (method === 'ExtensionService.GetStatus') {
        return Promise.resolve(currentStatus);
      }
      return new Promise((resolve) => {
        resolveRespond = resolve;
      });
    });

    renderDialog();
    emitPairingRequest();
    expect(await screen.findByText(EXTENSION_ID)).toBeInTheDocument();

    const allow = screen.getByRole('button', { name: 'Allow' });
    fireEvent.click(allow);
    fireEvent.click(allow);

    await waitFor(() =>
      expect(
        invokeBindingMock.mock.calls.filter(
          ([method]) => method === 'ExtensionService.RespondPairing',
        ),
      ).toHaveLength(1),
    );

    await act(async () => {
      resolveRespond?.({ ok: true });
      await Promise.resolve();
    });
  });

  it('dismisses the dialog when the status is no longer pending', async () => {
    renderDialog();
    emitPairingRequest();
    expect(await screen.findByText(EXTENSION_ID)).toBeInTheDocument();

    currentStatus = { installed: false, connected: false, auth: 'unpaired' };
    emit('extension.statusChanged', currentStatus);

    await waitFor(() => expect(screen.queryByText(EXTENSION_ID)).not.toBeInTheDocument());
  });

  it('renders the dialog in Simplified Chinese', async () => {
    renderDialog('zh-CN');
    emitPairingRequest();

    expect(await screen.findByText(EXTENSION_ID)).toBeInTheDocument();
    expect(screen.getByText('允许浏览器扩展连接？')).toBeInTheDocument();
    expect(
      screen.getByText(
        '有浏览器扩展希望与此应用交换商品数据。仅当你加载的是 OpenScout 扩展时才允许。',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/扩展 ID/)).toBeInTheDocument();
    expect(screen.getByText('版本 0.1.0')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '拒绝' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '允许' })).toBeInTheDocument();
  });

  it('keeps the dialog while the status is still pending', async () => {
    renderDialog();
    emitPairingRequest();
    expect(await screen.findByText(EXTENSION_ID)).toBeInTheDocument();

    currentStatus = { installed: false, connected: true, auth: 'pending', pendingRequest: REQUEST };
    emit('extension.statusChanged', currentStatus);

    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(screen.getByText(EXTENSION_ID)).toBeInTheDocument();
  });

  it('debounces repeated pairingRequest events into one status check', async () => {
    renderDialog();
    await waitFor(() => expect(statusChecks()).toBe(1));

    emitPairingRequest();
    emit('extension.pairingRequest', REQUEST);
    emit('extension.pairingRequest', { ...REQUEST, requestId: 'request-2' });
    emit('extension.pairingRequest', REQUEST);

    await waitFor(() => expect(statusChecks()).toBe(2));
    expect(await screen.findByText(EXTENSION_ID)).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(statusChecks()).toBe(2);
  });

  it('does not open when the desktop is already paired', async () => {
    currentStatus = { installed: true, connected: true, auth: 'paired' };
    renderDialog();
    await waitFor(() => expect(statusChecks()).toBe(1));

    emit('extension.pairingRequest', REQUEST);

    await waitFor(() => expect(statusChecks()).toBe(2));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screen.queryByText(EXTENSION_ID)).not.toBeInTheDocument();
  });

  it('does not reopen after approval when a stale pairingRequest arrives', async () => {
    renderDialog();
    emitPairingRequest();
    expect(await screen.findByText(EXTENSION_ID)).toBeInTheDocument();
    const checksAfterOpen = statusChecks();

    await userEvent.click(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() =>
      expect(invokeBindingMock).toHaveBeenCalledWith('ExtensionService.RespondPairing', {
        requestId: 'request-1',
        approve: true,
      }),
    );
    await waitFor(() => expect(screen.queryByText(EXTENSION_ID)).not.toBeInTheDocument());

    currentStatus = { installed: true, connected: true, auth: 'paired' };
    emit('extension.pairingRequest', REQUEST);

    await waitFor(() => expect(statusChecks()).toBe(checksAfterOpen + 1));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screen.queryByText(EXTENSION_ID)).not.toBeInTheDocument();
  });
});
