import type { SocialHook } from './hook.ts';

/**
 * Main-world lifecycle channel for the social response hook.
 *
 * The isolated-world content script decides whether capture is enabled and
 * sends `install`/`dispose` through `window.postMessage`. The MAIN world can
 * only listen, so it posts `ready` once its listener is attached; a message
 * sent before that point is lost, and the isolated world retries on `ready`.
 *
 * Both worlds share one page origin, so the message checks here are a protocol
 * filter, not a security boundary: the page can observe and forge this traffic.
 */

export const SOCIAL_HOOK_CONTROL_CHANNEL = 'product-scout:social-hook';

export type SocialHookControlAction = 'install' | 'dispose' | 'ready';

export interface SocialHookControlMessage {
  channel: typeof SOCIAL_HOOK_CONTROL_CHANNEL;
  action: SocialHookControlAction;
}

/** The window surface the lifecycle channel needs. */
export interface SocialHookControlHost {
  readonly location: { readonly origin: string };
  addEventListener(
    type: 'message',
    listener: (event: MessageEvent) => void,
    options?: boolean | AddEventListenerOptions,
  ): void;
  removeEventListener(
    type: 'message',
    listener: (event: MessageEvent) => void,
    options?: boolean | EventListenerOptions,
  ): void;
  postMessage(message: unknown, targetOrigin: string): void;
}

/** The `MessageEvent` fields the lifecycle channel inspects. */
export interface SocialHookControlEvent {
  readonly source: unknown;
  readonly origin: string;
  readonly data: unknown;
}

export interface SocialHookControlOptions {
  /** Window shared by the MAIN and isolated worlds. Defaults to `window`. */
  window?: SocialHookControlHost;
  /** Creates the MAIN-world hook. Called only while no hook is installed. */
  create: () => SocialHook;
}

function isControlAction(value: unknown): value is SocialHookControlAction {
  return value === 'install' || value === 'dispose' || value === 'ready';
}

/**
 * Reads one lifecycle payload.
 *
 * @returns The action for a well-formed control message, or `undefined` for
 *   page noise, malformed payloads and unknown channels/actions.
 */
export function parseSocialHookControlMessage(data: unknown): SocialHookControlAction | undefined {
  try {
    if (typeof data !== 'object' || data === null || Array.isArray(data)) {
      return undefined;
    }
    const message = data as { channel?: unknown; action?: unknown };
    if (message.channel !== SOCIAL_HOOK_CONTROL_CHANNEL) {
      return undefined;
    }
    return isControlAction(message.action) ? message.action : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Validates the sender of one lifecycle event.
 *
 * Only this window and this page origin are accepted, then the payload must
 * carry the control channel and a known action. Never throws.
 */
export function parseSocialHookControlEvent(
  event: SocialHookControlEvent,
  win: SocialHookControlHost,
): SocialHookControlAction | undefined {
  try {
    if (event.source !== win || event.origin !== win.location.origin) {
      return undefined;
    }
    return parseSocialHookControlMessage(event.data);
  } catch {
    return undefined;
  }
}

/** Posts one lifecycle message to the other world. Never throws. */
export function postSocialHookControl(
  win: SocialHookControlHost,
  action: SocialHookControlAction,
): void {
  try {
    const message: SocialHookControlMessage = {
      channel: SOCIAL_HOOK_CONTROL_CHANNEL,
      action,
    };
    win.postMessage(message, win.location.origin);
  } catch {
    // A closed or detached window is a normal teardown race.
  }
}

/**
 * Listens for `install`/`dispose` and manages one hook instance.
 *
 * `install` is idempotent while a hook is active; `dispose` is idempotent and
 * allows a later `install` to create a fresh hook. `ready` is posted once when
 * the listener is attached so the isolated world can retry a lost install.
 *
 * @returns Cleanup that disposes the hook and removes the listener.
 */
export function installSocialHookControl(options: SocialHookControlOptions): () => void {
  const win: SocialHookControlHost = options.window ?? window;
  const create = options.create;
  let hook: SocialHook | undefined;
  let cleaned = false;

  const onMessage = (event: MessageEvent): void => {
    try {
      if (cleaned) {
        return;
      }
      const action = parseSocialHookControlEvent(event, win);
      if (action === 'install') {
        if (hook === undefined) {
          hook = create();
        }
      } else if (action === 'dispose') {
        const active = hook;
        hook = undefined;
        active?.dispose();
      }
    } catch {
      // A malformed message or a failing hook must not break the page loop.
    }
  };

  let listening = false;
  try {
    win.addEventListener('message', onMessage);
    listening = true;
  } catch {
    // Without a listener, `ready` would invite an install nobody can receive.
    // Posting nothing keeps the isolated world retrying deliberately.
  }
  if (listening) {
    postSocialHookControl(win, 'ready');
  }

  return (): void => {
    if (cleaned) {
      return;
    }
    cleaned = true;
    try {
      win.removeEventListener('message', onMessage);
    } catch {
      // Removing a listener from a closed window is best-effort.
    }
    const active = hook;
    hook = undefined;
    try {
      active?.dispose();
    } catch {
      // Never throw during teardown.
    }
  };
}
