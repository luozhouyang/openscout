import { ApiError } from '@openscout/api-client';
import type { UiEventChannel, UiEventPayload } from '@openscout/api-schema';
import { parseIpcError } from '@openscout/contracts';
import type { AppErrorCode } from '@openscout/shared';

import {
  bindingEventByChannel,
  subscribeBindingEvent,
  type BindingEventChannel,
} from './binding-events';
import type { OpenScoutApi } from './browser-api';
import { isWailsDesktopRuntime } from './wails-runtime';

export { IPC_ERROR_PREFIX } from '@openscout/contracts';

declare global {
  interface Window {
    openscout: OpenScoutApi;
  }
}

export interface IpcClientErrorOptions {
  code: AppErrorCode;
  message: string;
  retryable?: boolean;
  context?: Record<string, unknown>;
}

/**
 * Renderer-side structured IPC error. The main process encodes AppError fields
 * into the Electron error message; this is the single place that decodes them,
 * so `code`/`retryable`/`context` reach hooks and UI unchanged.
 */
export class IpcClientError extends Error {
  readonly code: AppErrorCode;
  readonly retryable: boolean;
  readonly context: Record<string, unknown> | undefined;

  constructor(options: IpcClientErrorOptions) {
    super(options.message);
    this.name = 'IpcClientError';
    this.code = options.code;
    this.retryable = options.retryable ?? false;
    this.context = options.context;
  }
}

export function isIpcClientError(value: unknown): value is IpcClientError {
  return value instanceof IpcClientError;
}

export function normalizeIpcError(error: unknown): IpcClientError {
  if (error instanceof IpcClientError) {
    return error;
  }
  if (error instanceof ApiError) {
    return new IpcClientError({
      code: error.code as AppErrorCode,
      message: error.message,
      retryable: error.retryable,
      ...(error.context === undefined ? {} : { context: error.context }),
    });
  }

  const payload = parseIpcError(error);
  if (payload !== undefined) {
    return new IpcClientError({
      // The main process only emits AppErrorCode values. Treat anything else
      // as an opaque internal failure rather than trusting an arbitrary string.
      code: payload.code as AppErrorCode,
      message: payload.message,
      retryable: payload.retryable,
      ...(payload.context === undefined ? {} : { context: payload.context }),
    });
  }

  const message = error instanceof Error ? error.message : String(error);
  return new IpcClientError({
    code: 'INTERNAL_ERROR',
    message: message === '' ? 'IPC request failed' : message,
    retryable: false,
  });
}

function requireApi(): OpenScoutApi {
  if (typeof window === 'undefined' || window.openscout === undefined) {
    throw new IpcClientError({
      code: 'INTERNAL_ERROR',
      message: 'The OpenScout web API is not available',
      retryable: false,
    });
  }
  return window.openscout;
}

export function subscribeIpcEvent<K extends UiEventChannel>(
  event: K,
  listener: (payload: UiEventPayload<K>) => void,
): () => void {
  if (
    isWailsDesktopRuntime() &&
    Object.prototype.hasOwnProperty.call(bindingEventByChannel, event)
  ) {
    return subscribeBindingEvent(
      event as BindingEventChannel,
      listener as (payload: unknown) => void,
    );
  }
  return requireApi().on(event, listener);
}
