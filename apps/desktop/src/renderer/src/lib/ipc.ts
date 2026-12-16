import {
  parseIpcError,
  type IpcChannel,
  type IpcEventChannel,
  type IpcEventPayload,
  type IpcInput,
  type IpcOutput,
} from '@openscout/contracts';
import type { AppErrorCode } from '@openscout/shared';

import type { OpenScoutApi } from '../../../preload/api';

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

function normalizeIpcError(error: unknown): IpcClientError {
  if (error instanceof IpcClientError) {
    return error;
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
      message: 'The desktop preload API is not available',
      retryable: false,
    });
  }
  return window.openscout;
}

export async function invokeIpc<K extends IpcChannel>(
  channel: K,
  input: IpcInput<K>,
): Promise<IpcOutput<K>> {
  try {
    return await requireApi().invoke(channel, input);
  } catch (error) {
    throw normalizeIpcError(error);
  }
}

export function subscribeIpcEvent<K extends IpcEventChannel>(
  event: K,
  listener: (payload: IpcEventPayload<K>) => void,
): () => void {
  return requireApi().on(event, listener);
}

export const ipc = {
  invoke: invokeIpc,
  on: subscribeIpcEvent,
};
