import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useIpcEvent } from '../../src/hooks/use-ipc-event';

const mocks = vi.hoisted(() => ({
  subscribeIpcEvent: vi.fn(),
  unsubscribe: vi.fn(),
}));

vi.mock('../../src/lib/ipc', () => ({
  invokeIpc: vi.fn(),
  subscribeIpcEvent: mocks.subscribeIpcEvent,
}));
vi.mock('../../src/lib/api-client', async () => {
  const ipc = await import('../../src/lib/ipc');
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

type Listener = (payload: unknown) => void;

describe('useIpcEvent', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.subscribeIpcEvent.mockReturnValue(mocks.unsubscribe);
  });

  it('uses the latest handler without re-subscribing and cleans up on unmount', () => {
    const firstHandler = vi.fn();
    const { rerender, unmount } = renderHook(
      ({ handler }: { handler: (payload: unknown) => void }) =>
        useIpcEvent('research.task.progress', handler),
      { initialProps: { handler: firstHandler } },
    );

    expect(mocks.subscribeIpcEvent).toHaveBeenCalledTimes(1);
    const [event, listener] = mocks.subscribeIpcEvent.mock.calls[0] as [string, Listener];
    expect(event).toBe('research.task.progress');

    const payload = { taskId: 'task-1', status: 'running', progress: 0.4 };
    listener(payload);
    expect(firstHandler).toHaveBeenCalledWith(payload);

    const secondHandler = vi.fn();
    rerender({ handler: secondHandler });
    expect(mocks.subscribeIpcEvent).toHaveBeenCalledTimes(1);

    listener(payload);
    expect(secondHandler).toHaveBeenCalledWith(payload);

    unmount();
    expect(mocks.unsubscribe).toHaveBeenCalledTimes(1);
  });
});
