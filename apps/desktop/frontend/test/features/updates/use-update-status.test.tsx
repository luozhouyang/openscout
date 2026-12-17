import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useUpdateStatus } from '../../../src/features/updates/use-update-status';

const { invokeBindingMock, unsubscribeMock } = vi.hoisted(() => ({
  invokeBindingMock: vi.fn(),
  unsubscribeMock: vi.fn(),
}));

let listener: ((payload: unknown) => void) | undefined;

vi.mock('../../../src/hooks/use-wails-event', () => ({
  subscribeWailsEvent: (_event: string, next: (payload: unknown) => void) => {
    listener = next;
    return unsubscribeMock;
  },
  useWailsEvent: vi.fn(),
}));

vi.mock('../../../src/lib/bindings', async () => {
  const { createBindingsMock } = await import('../../../src/test-support/bindings-mock');
  return createBindingsMock((path: string, ...args: unknown[]) => invokeBindingMock(path, ...args));
});

const IDLE = {
  state: 'idle',
  currentVersion: '0.1.0',
  installable: false,
  channel: 'stable',
} as const;

beforeEach(() => {
  invokeBindingMock.mockReset();
  unsubscribeMock.mockReset();
  listener = undefined;
});

describe('useUpdateStatus', () => {
  it('loads the current status and applies pushed updates', async () => {
    invokeBindingMock.mockResolvedValue(IDLE);
    const { result } = renderHook(() => useUpdateStatus());

    await waitFor(() => expect(result.current.status).toEqual(IDLE));
    expect(invokeBindingMock).toHaveBeenCalledWith('SystemService.GetUpdateStatus');

    act(() => {
      listener?.({ ...IDLE, state: 'downloaded', availableVersion: '0.2.0', installable: true });
    });
    expect(result.current.status).toMatchObject({ state: 'downloaded', installable: true });
  });

  it('unsubscribes on unmount', () => {
    invokeBindingMock.mockResolvedValue(IDLE);
    const { unmount } = renderHook(() => useUpdateStatus());
    unmount();
    expect(unsubscribeMock).toHaveBeenCalledTimes(1);
  });

  it('runs a check and stores the returned snapshot', async () => {
    invokeBindingMock.mockResolvedValueOnce(IDLE);
    invokeBindingMock.mockResolvedValueOnce({ ...IDLE, state: 'checking' });
    const { result } = renderHook(() => useUpdateStatus());
    await waitFor(() => expect(result.current.status).toEqual(IDLE));

    await act(async () => {
      await result.current.check();
    });

    expect(invokeBindingMock).toHaveBeenLastCalledWith('SystemService.CheckUpdate');
    expect(result.current.status).toMatchObject({ state: 'checking' });
    expect(result.current.pending).toBe(false);
  });
});
