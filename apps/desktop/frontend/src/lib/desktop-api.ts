import { ApiError } from '@openscout/api-client';
import { serializeIpcError } from '@openscout/contracts';

import {
  bindingEventByChannel,
  subscribeBindingEvent,
  type BindingEventBridge,
  type BindingEventChannel,
} from './binding-events';
import { createBindingApi, type BindingApi, type BindingApiDeps } from './binding-api';
import { createBrowserApi, type BrowserApiOptions, type OpenScoutApi } from './browser-api';
import { isWailsDesktopRuntime } from './wails-runtime';

export interface DesktopApiOptions extends BrowserApiOptions {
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
    if (
      (typeof current !== 'object' && typeof current !== 'function') ||
      current === null
    ) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }
  if (
    (typeof current !== 'object' && typeof current !== 'function') ||
    current === null
  ) {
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
 * Builds the desktop API client: migrated resources route to generated Wails
 * bindings, while un-migrated resources continue to use the legacy browser
 * API client until their Go bindings land. All existing operation names and
 * return shapes remain available to business components.
 */
export function createDesktopApiClient(options: DesktopApiOptions = {}): OpenScoutApi {
  const legacy = createBrowserApi(options);
  const openWindow = options.bindingDeps?.openWindow ?? options.openWindow;
  const bindings =
    options.bindings ??
    createBindingApi({
      ...options.bindingDeps,
      ...(openWindow === undefined ? {} : { openWindow }),
    });

  const desktopApi = {
    ...legacy,
    app: bindings.app,
    autostart: bindings.autostart,
    dashboard: bindings.dashboard,
    dataSources: bindings.dataSources,
    discovery: bindings.discovery,
    evidence: bindings.evidence,
    update: { ...legacy.update, ...bindings.update },
    extension: { ...legacy.extension, ...bindings.extension },
    database: bindings.database,
    keywords: bindings.keywords,
    listings: bindings.listings,
    market: bindings.market,
    opportunities: bindings.opportunities,
    platforms: bindings.platforms,
    products: { ...legacy.products, ...bindings.products },
    profit: bindings.profit,
    reports: { ...legacy.reports, ...bindings.reports },
    research: { ...legacy.research, ...bindings.research },
    sellers: bindings.sellers,
    settings: bindings.settings,
    social: { ...legacy.social, ...bindings.social },
    sourcing: bindings.sourcing,
    tracking: bindings.tracking,
    trends: bindings.trends,
    async invoke(channel: string, input?: unknown): Promise<unknown> {
      const resolved = resolveOperation(desktopApi, channel);
      if (resolved === undefined) {
        throw new Error(`Unknown API operation: ${channel}`);
      }
      try {
        return await resolved.method(input);
      } catch (error) {
        if (error instanceof ApiError) {
          throw new Error(
            serializeIpcError({
              code: error.code,
              message: error.message,
              retryable: error.retryable,
              ...(error.context === undefined ? {} : { context: error.context }),
            }),
          );
        }
        throw error;
      }
    },
    on(event, listener) {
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
      return legacy.on(event, listener);
    },
  } satisfies OpenScoutApi;

  return desktopApi;
}
