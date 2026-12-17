import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const runtimeMock = vi.hoisted(() => {
  const handlers = new Map<string, Set<(event: unknown) => void>>();
  let unsubscribe = vi.fn();
  const On = vi.fn((eventName: string, callback: (event: unknown) => void) => {
    const listeners = handlers.get(eventName) ?? new Set();
    listeners.add(callback);
    handlers.set(eventName, listeners);
    const cancel = vi.fn(() => {
      listeners.delete(callback);
    });
    unsubscribe = cancel;
    return cancel;
  });
  return {
    On,
    get unsubscribe() {
      return unsubscribe;
    },
    emit(eventName: string, event: unknown) {
      for (const handler of handlers.get(eventName) ?? []) {
        handler(event);
      }
    },
    reset() {
      handlers.clear();
      On.mockClear();
      unsubscribe = vi.fn();
    },
  };
});

vi.mock('@wailsio/runtime', () => ({
  Events: { On: runtimeMock.On },
}));

import { subscribeIpcEvent } from '../../src/lib/ipc';

afterEach(() => {
  Reflect.deleteProperty(window, '_wails');
  Reflect.deleteProperty(window, 'wails');
  Reflect.deleteProperty(window, 'openscout');
});

beforeEach(() => {
  runtimeMock.reset();
});

describe('subscribeIpcEvent runtime selection', () => {
  it('uses Wails typed runtime events when running in the desktop app', async () => {
    Reflect.set(window, '_wails', {});
    const listener = vi.fn();

    const unsubscribe = subscribeIpcEvent('extension.statusChanged', listener);
    await vi.waitFor(() =>
      expect(runtimeMock.On).toHaveBeenCalledWith(
        'extension.statusChanged',
        expect.any(Function),
      ),
    );

    runtimeMock.emit('extension.statusChanged', {
      name: 'extension.statusChanged',
      data: { installed: true, connected: true },
    });
    expect(listener).toHaveBeenCalledWith({ installed: true, connected: true });

    unsubscribe();
    expect(runtimeMock.unsubscribe).toHaveBeenCalledTimes(1);
    runtimeMock.emit('extension.statusChanged', {
      name: 'extension.statusChanged',
      data: { installed: false },
    });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('falls back to window.openscout.on in browser/legacy tests', () => {
    const unsubscribe = vi.fn();
    const on = vi.fn(() => unsubscribe);
    window.openscout = { on } as unknown as Window['openscout'];
    const listener = vi.fn();

    const stop = subscribeIpcEvent('extension.statusChanged', listener);

    expect(on).toHaveBeenCalledWith('extension.statusChanged', listener);
    expect(runtimeMock.On).not.toHaveBeenCalled();
    stop();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('detects native Wails webview bridges without window._wails', () => {
    const webkit = {
      messageHandlers: { external: { postMessage: vi.fn() } },
    };
    Reflect.set(window, 'webkit', webkit);
    try {
      const on = vi.fn(() => vi.fn());
      window.openscout = { on } as unknown as Window['openscout'];
      const stop = subscribeIpcEvent('extension.statusChanged', vi.fn());
      expect(on).not.toHaveBeenCalled();
      stop();
    } finally {
      Reflect.deleteProperty(window, 'webkit');
    }
  });
});
