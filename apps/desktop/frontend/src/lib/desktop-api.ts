import type { UiEventChannel, UiEventPayload } from '@openscout/api-schema';

import {
  bindingEventByChannel,
  subscribeBindingEvent,
  type BindingEventBridge,
  type BindingEventChannel,
} from './binding-events';
import { createBindingApi, type BindingApi, type BindingApiDeps } from './binding-api';
import type { OpenScoutApi } from './open-scout-api';
import { isWailsDesktopRuntime } from './wails-runtime';

export interface DesktopApiOptions {
  /** Injectable binding adapter; defaults to createBindingApi(bindingDeps). */
  bindings?: BindingApi;
  /** Injectable generated-service mocks passed to createBindingApi. */
  bindingDeps?: BindingApiDeps;
  /** Injectable Wails event bridge (primarily for tests). */
  eventBridge?: BindingEventBridge;
}

function resolveOperation(
  target: unknown,
  channel: string,
): { receiver: unknown; method: (input?: unknown) => Promise<unknown> } | undefined {
  const parts = channel.split('.');
  let current = target;
  for (const part of parts.slice(0, -1)) {
    if ((typeof current !== 'object' && typeof current !== 'function') || current === null) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }
  if ((typeof current !== 'object' && typeof current !== 'function') || current === null) {
    return undefined;
  }
  const method = (current as Record<string, unknown>)[parts[parts.length - 1] ?? ''];
  if (typeof method !== 'function') {
    return undefined;
  }
  return {
    receiver: current,
    method: (method as (value?: unknown) => Promise<unknown>).bind(current),
  };
}

/**
 * Builds the desktop API client backed by Wails generated bindings and typed
 * runtime events. All retained operation names and return shapes remain
 * available to business components, hooks and window.openscout consumers.
 */
export function createDesktopApiClient(options: DesktopApiOptions = {}): OpenScoutApi {
  const bindings = options.bindings ?? createBindingApi(options.bindingDeps);

  const subscribe = <K extends UiEventChannel>(
    event: K,
    listener: (payload: UiEventPayload<K>) => void,
  ): (() => void) => {
    if (options.eventBridge !== undefined) {
      return options.eventBridge.subscribe(event, listener as (payload: unknown) => void);
    }
    if (
      isWailsDesktopRuntime() &&
      Object.prototype.hasOwnProperty.call(bindingEventByChannel, event)
    ) {
      return subscribeBindingEvent(
        event as BindingEventChannel,
        listener as (payload: unknown) => void,
      );
    }
    return () => {};
  };

  const desktopApi = {
    ...bindings,
    social: {
      ...bindings.social,
      onCaptureUpdated: (listener: (payload: UiEventPayload<'social.capture.updated'>) => void) =>
        subscribe('social.capture.updated', listener),
    },
    async invoke(channel: string, input?: unknown): Promise<unknown> {
      const resolved = resolveOperation(desktopApi, channel);
      if (resolved === undefined) {
        throw new Error(`Unknown API operation: ${channel}`);
      }
      return await resolved.method(input);
    },
    on<K extends UiEventChannel>(
      event: K,
      listener: (payload: UiEventPayload<K>) => void,
    ): () => void {
      return subscribe(event, listener);
    },
  } satisfies OpenScoutApi;

  return desktopApi;
}
