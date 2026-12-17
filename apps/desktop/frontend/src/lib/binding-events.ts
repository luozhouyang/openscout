import type { UiEventChannel } from '@openscout/api-schema';

/** UI event channels retained after removing the agent stream. */
export type BindingEventChannel = Exclude<UiEventChannel, 'agent.stream'>;

/**
 * Event names emitted by Go through Wails RegisterEvent.
 * Kept in sync with apps/desktop/frontend/bindings/events/index.ts; the
 * binding-events test verifies both tables match.
 */
export const bindingEventByChannel = {
  'research.task.updated': 'research.task.updated',
  'research.task.progress': 'research.task.progress',
  'products.reviewAnalysis.updated': 'products.reviewAnalysis.updated',
  'research.run.updated': 'research.run.updated',
  'social.capture.updated': 'social.capture.updated',
  'extension.pairingRequest': 'extension.pairingRequest',
  'extension.statusChanged': 'extension.statusChanged',
  'update.statusChanged': 'update.statusChanged',
} as const satisfies Record<BindingEventChannel, string>;

export type BindingEventName =
  (typeof bindingEventByChannel)[BindingEventChannel];

export type BindingEventMap = Readonly<Record<string, string>>;

/** Minimal shape of a Wails runtime event passed to Events.On callbacks. */
export interface WailsEventLike<T = unknown> {
  name?: string;
  data: T;
}

/** Injection seam for @wailsio/runtime Events. */
export interface BindingEventsRuntime {
  On(
    eventName: string,
    callback: (event: WailsEventLike | unknown) => void,
  ): (() => void) | void;
  on?(
    eventName: string,
    callback: (event: WailsEventLike | unknown) => void,
  ): (() => void) | void;
}

export interface BindingEventBridge {
  subscribe(channel: string, listener: (payload: unknown) => void): () => void;
}

/** Wails v3 runtime callbacks receive an event envelope with payload in .data. */
export function extractBindingEventData(event: unknown): unknown {
  if (typeof event === 'object' && event !== null && 'data' in event) {
    return (event as { data: unknown }).data;
  }
  return event;
}

function resolveOn(
  runtime: BindingEventsRuntime,
): NonNullable<BindingEventsRuntime['On'] | BindingEventsRuntime['on']> {
  const on = runtime.On ?? runtime.on;
  if (typeof on !== 'function') {
    throw new Error('Wails Events runtime does not expose Events.On');
  }
  return on;
}

/**
 * Creates a UI event channel bridge over a Wails Events runtime. Channel names
 * are mapped once through the generated-event table; runtime callbacks unwrap
 * event.data before invoking the typed listener.
 */
export function createEventBridge(
  runtime: BindingEventsRuntime,
  map: BindingEventMap = bindingEventByChannel,
): BindingEventBridge {
  return {
    subscribe(channel: string, listener: (payload: unknown) => void): () => void {
      const eventName = map[channel];
      if (eventName === undefined) {
        return () => {};
      }
      const on = resolveOn(runtime);
      const unsubscribe = on.call(runtime, eventName, (event) => {
        listener(extractBindingEventData(event));
      });
      let active = true;
      return () => {
        if (!active) {
          return;
        }
        active = false;
        if (typeof unsubscribe === 'function') {
          unsubscribe();
        }
      };
    },
  };
}

interface WailsRuntimeModule {
  Events?: BindingEventsRuntime;
}

let wailsRuntimePromise: Promise<BindingEventsRuntime> | undefined;

function loadWailsEventsRuntime(): Promise<BindingEventsRuntime> {
  if (wailsRuntimePromise !== undefined) {
    return wailsRuntimePromise;
  }
  // Lazy, bundler-ignored import keeps this module importable before the
  // @wailsio/runtime dependency is wired into the frontend package.
  const specifier = '@wailsio/runtime';
  wailsRuntimePromise = import(/* @vite-ignore */ specifier)
    .then((module) => {
      const Events = (module as WailsRuntimeModule).Events;
      if (Events === undefined || typeof Events.On !== 'function') {
        throw new Error('@wailsio/runtime does not export Events.On');
      }
      return Events;
    })
    .catch((error: unknown) => {
      wailsRuntimePromise = undefined;
      throw error;
    });
  return wailsRuntimePromise;
}

function createLazyWailsRuntime(): BindingEventsRuntime {
  return {
    On(eventName, callback) {
      let active = true;
      let unsubscribe: (() => void) | undefined;
      void loadWailsEventsRuntime()
        .then((Events) => {
          if (!active) {
            return;
          }
          const cancel = Events.On(eventName, callback);
          if (typeof cancel === 'function') {
            unsubscribe = cancel;
          }
        })
        .catch((error: unknown) => {
          if (active) {
            console.error('Failed to subscribe to Wails event runtime', error);
          }
        });
      return () => {
        active = false;
        if (unsubscribe !== undefined) {
          const current = unsubscribe;
          unsubscribe = undefined;
          current();
        }
      };
    },
  };
}

/** Bridge using @wailsio/runtime Events.On, loaded lazily on first subscribe. */
export const defaultEventBridge: BindingEventBridge = createEventBridge(createLazyWailsRuntime());

/** Convenience subscription helper for wiring subscribeIpcEvent later. */
export function subscribeBindingEvent(
  channel: BindingEventChannel,
  listener: (payload: unknown) => void,
  bridge: BindingEventBridge = defaultEventBridge,
): () => void {
  return bridge.subscribe(channel, listener);
}
