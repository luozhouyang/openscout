/* eslint-disable typescript/unbound-method -- test helpers expose function properties */
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  installSocialHookControl,
  parseSocialHookControlEvent,
  parseSocialHookControlMessage,
  postSocialHookControl,
  SOCIAL_HOOK_CONTROL_CHANNEL,
  type SocialHookControlAction,
  type SocialHookControlHost,
  type SocialHookControlMessage,
} from './hook-control.ts';
import type { SocialHook } from './hook.ts';

const ORIGIN = 'https://www.reddit.com';

interface PostedControlMessage {
  message: unknown;
  targetOrigin: string;
}

function controlMessage(action: SocialHookControlAction): SocialHookControlMessage {
  return { channel: SOCIAL_HOOK_CONTROL_CHANNEL, action };
}

function controlWindow(): {
  win: SocialHookControlHost;
  posted: PostedControlMessage[];
  dispatch(data: unknown, options?: { source?: unknown; origin?: string }): void;
  listenerCount(): number;
} {
  const listeners = new Set<(event: MessageEvent) => void>();
  const posted: PostedControlMessage[] = [];
  const win: SocialHookControlHost = {
    location: { origin: ORIGIN },
    addEventListener(type, listener) {
      if (type === 'message') {
        listeners.add(listener);
      }
    },
    removeEventListener(type, listener) {
      if (type === 'message') {
        listeners.delete(listener);
      }
    },
    postMessage(message, targetOrigin) {
      posted.push({ message, targetOrigin });
    },
  };

  return {
    win,
    posted,
    listenerCount: () => listeners.size,
    dispatch(data, options = {}) {
      const event = {
        data,
        source: options.source ?? win,
        origin: options.origin ?? ORIGIN,
      } as unknown as MessageEvent;
      for (const listener of listeners) {
        listener(event);
      }
    },
  };
}

function fakeHook(): { hook: SocialHook; dispose: ReturnType<typeof vi.fn> } {
  const dispose = vi.fn();
  return { hook: { dispose, observedCount: () => 0 }, dispose };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('social hook control messages', () => {
  it('posts ready once when the listener is attached', () => {
    const { win, posted, listenerCount } = controlWindow();
    const create = vi.fn(() => fakeHook().hook);

    const cleanup = installSocialHookControl({ window: win, create });

    expect(posted).toEqual([{ message: controlMessage('ready'), targetOrigin: ORIGIN }]);
    expect(listenerCount()).toBe(1);
    expect(create).not.toHaveBeenCalled();
    cleanup();
    expect(listenerCount()).toBe(0);
  });

  it('posts no ready message when the listener cannot attach', () => {
    const posted: unknown[] = [];
    const win: SocialHookControlHost = {
      location: { origin: ORIGIN },
      addEventListener: () => {
        throw new Error('detached window');
      },
      removeEventListener: vi.fn(),
      postMessage: (message) => {
        posted.push(message);
      },
    };
    const create = vi.fn(() => fakeHook().hook);

    const cleanup = installSocialHookControl({ window: win, create });

    expect(posted).toEqual([]);
    expect(create).not.toHaveBeenCalled();
    cleanup();
    expect(posted).toEqual([]);
  });

  it('installs at most once until disposed', () => {
    const { win, dispatch } = controlWindow();
    const { hook, dispose } = fakeHook();
    const create = vi.fn(() => hook);

    const cleanup = installSocialHookControl({ window: win, create });
    dispatch(controlMessage('install'));
    dispatch(controlMessage('install'));
    dispatch(controlMessage('ready'));

    expect(create).toHaveBeenCalledTimes(1);
    expect(dispose).not.toHaveBeenCalled();

    cleanup();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('disposes idempotently and allows a later install', () => {
    const { win, dispatch } = controlWindow();
    const { hook, dispose } = fakeHook();
    const create = vi.fn(() => hook);

    const cleanup = installSocialHookControl({ window: win, create });
    dispatch(controlMessage('dispose'));
    dispatch(controlMessage('install'));
    dispatch(controlMessage('dispose'));
    dispatch(controlMessage('dispose'));

    expect(create).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalledTimes(1);

    dispatch(controlMessage('install'));
    dispatch(controlMessage('install'));
    expect(create).toHaveBeenCalledTimes(2);
    cleanup();
    expect(dispose).toHaveBeenCalledTimes(2);
  });

  it('rejects a wrong source, origin, channel or action', () => {
    const { win, dispatch } = controlWindow();
    const { hook, dispose } = fakeHook();
    const create = vi.fn(() => hook);

    const cleanup = installSocialHookControl({ window: win, create });

    dispatch(controlMessage('install'), { source: {} });
    dispatch(controlMessage('install'), { origin: 'https://evil.test' });
    dispatch({ channel: 'product-scout.social.v1', action: 'install' });
    dispatch({ channel: SOCIAL_HOOK_CONTROL_CHANNEL, action: 'restart' });
    dispatch({ channel: SOCIAL_HOOK_CONTROL_CHANNEL });
    dispatch(null);
    dispatch([]);
    dispatch('install');
    dispatch({
      get channel(): never {
        throw new Error('hostile getter');
      },
    });

    expect(create).not.toHaveBeenCalled();
    expect(dispose).not.toHaveBeenCalled();
    cleanup();
  });

  it('removes the listener and disposes once on cleanup', () => {
    const { win, dispatch, listenerCount } = controlWindow();
    const { hook, dispose } = fakeHook();
    const create = vi.fn(() => hook);

    const cleanup = installSocialHookControl({ window: win, create });
    dispatch(controlMessage('install'));
    expect(create).toHaveBeenCalledTimes(1);

    cleanup();
    cleanup();

    expect(listenerCount()).toBe(0);
    expect(dispose).toHaveBeenCalledTimes(1);
    dispatch(controlMessage('install'));
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('never throws for a malformed message', () => {
    const { win, dispatch } = controlWindow();
    installSocialHookControl({ window: win, create: () => fakeHook().hook });

    expect(() => {
      dispatch({ channel: SOCIAL_HOOK_CONTROL_CHANNEL, action: 'install', extra: true });
      dispatch(Symbol('noise'));
      dispatch(undefined);
    }).not.toThrow();
  });
});

describe('social hook control helpers', () => {
  it('posts the exact message shape to the page origin', () => {
    const { win, posted } = controlWindow();

    postSocialHookControl(win, 'install');

    expect(posted).toEqual([{ message: controlMessage('install'), targetOrigin: ORIGIN }]);
  });

  it('parses known actions only', () => {
    expect(parseSocialHookControlMessage(controlMessage('install'))).toBe('install');
    expect(parseSocialHookControlMessage(controlMessage('dispose'))).toBe('dispose');
    expect(parseSocialHookControlMessage(controlMessage('ready'))).toBe('ready');
    expect(
      parseSocialHookControlMessage({ channel: SOCIAL_HOOK_CONTROL_CHANNEL, action: 'reset' }),
    ).toBeUndefined();
    expect(parseSocialHookControlMessage({ channel: 'other', action: 'install' })).toBeUndefined();
    expect(parseSocialHookControlMessage('install')).toBeUndefined();
    expect(parseSocialHookControlMessage(null)).toBeUndefined();
  });

  it('requires this window and this origin for events', () => {
    const { win } = controlWindow();
    const data = controlMessage('install');

    expect(parseSocialHookControlEvent({ data, source: win, origin: ORIGIN }, win)).toBe('install');
    expect(parseSocialHookControlEvent({ data, source: {}, origin: ORIGIN }, win)).toBeUndefined();
    expect(
      parseSocialHookControlEvent({ data, source: win, origin: 'https://evil.test' }, win),
    ).toBeUndefined();
    expect(
      parseSocialHookControlEvent(
        {
          data,
          source: win,
          get origin(): never {
            throw new Error('hostile getter');
          },
        },
        win,
      ),
    ).toBeUndefined();
  });
});
