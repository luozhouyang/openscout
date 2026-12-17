import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  on: vi.fn(),
  unsubscribe: vi.fn(),
}));

vi.mock('@wailsio/runtime', () => ({
  Events: { On: mocks.on },
}));

import { subscribeWailsEvent, useWailsEvent } from '../../src/hooks/use-wails-event';

type Listener = (event: { data: unknown }) => void;

describe('useWailsEvent', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.on.mockReturnValue(mocks.unsubscribe);
  });

  it('subscribes through Wails Events.On and uses the latest handler', () => {
    const firstHandler = vi.fn();
    const { rerender, unmount } = renderHook(
      ({ handler }: { handler: (payload: unknown) => void }) =>
        useWailsEvent('research.task.progress', handler),
      { initialProps: { handler: firstHandler } },
    );

    expect(mocks.on).toHaveBeenCalledTimes(1);
    expect(mocks.on.mock.calls[0]?.[0]).toBe('research.task.progress');
    const listener = mocks.on.mock.calls[0]?.[1] as Listener;

    const payload = { taskId: 'task-1', status: 'running', progress: 0.4 };
    listener({ data: payload });
    expect(firstHandler).toHaveBeenCalledWith(payload);

    const secondHandler = vi.fn();
    rerender({ handler: secondHandler });
    expect(mocks.on).toHaveBeenCalledTimes(1);

    listener({ data: payload });
    expect(secondHandler).toHaveBeenCalledWith(payload);

    unmount();
    expect(mocks.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('subscribeWailsEvent returns the runtime unsubscribe function', () => {
    const listener = vi.fn();
    const off = subscribeWailsEvent('update.statusChanged', listener);

    expect(mocks.on).toHaveBeenCalledWith('update.statusChanged', expect.any(Function));
    off();
    expect(mocks.unsubscribe).toHaveBeenCalledTimes(1);
  });
});
