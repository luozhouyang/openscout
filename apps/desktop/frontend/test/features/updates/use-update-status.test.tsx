import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useUpdateStatus } from '../../../src/features/updates/use-update-status';

const { invokeIpcMock, onMock, unsubscribeMock } = vi.hoisted(() => ({
  invokeIpcMock: vi.fn(),
  onMock: vi.fn(),
  unsubscribeMock: vi.fn(),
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

const IDLE = {
  state: 'idle',
  currentVersion: '0.1.0',
  installable: false,
  channel: 'stable',
} as const;

let listener: ((payload: unknown) => void) | undefined;

beforeEach(() => {
  invokeIpcMock.mockReset();
  onMock.mockReset();
  unsubscribeMock.mockReset();
  listener = undefined;
  onMock.mockImplementation((_event: string, next: (payload: unknown) => void) => {
    listener = next;
    return unsubscribeMock;
  });
  window.openscout = {
    on: onMock,
  } as unknown as Window['openscout'];
});

describe('useUpdateStatus', () => {
  it('loads the current status and applies pushed updates', async () => {
    invokeIpcMock.mockResolvedValue(IDLE);
    const { result } = renderHook(() => useUpdateStatus());

    await waitFor(() => expect(result.current.status).toEqual(IDLE));
    expect(invokeIpcMock).toHaveBeenCalledWith('update.getStatus', undefined);

    act(() => {
      listener?.({ ...IDLE, state: 'downloaded', availableVersion: '0.2.0', installable: true });
    });
    expect(result.current.status).toMatchObject({ state: 'downloaded', installable: true });
  });

  it('unsubscribes on unmount', () => {
    invokeIpcMock.mockResolvedValue(IDLE);
    const { unmount } = renderHook(() => useUpdateStatus());
    unmount();
    expect(unsubscribeMock).toHaveBeenCalledTimes(1);
  });

  it('runs a check and stores the returned snapshot', async () => {
    invokeIpcMock.mockResolvedValueOnce(IDLE);
    invokeIpcMock.mockResolvedValueOnce({ ...IDLE, state: 'checking' });
    const { result } = renderHook(() => useUpdateStatus());
    await waitFor(() => expect(result.current.status).toEqual(IDLE));

    await act(async () => {
      await result.current.check();
    });

    expect(invokeIpcMock).toHaveBeenLastCalledWith('update.check', undefined);
    expect(result.current.status).toMatchObject({ state: 'checking' });
    expect(result.current.pending).toBe(false);
  });
});
