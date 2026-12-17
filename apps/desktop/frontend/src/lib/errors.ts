import { parseIpcError } from '@openscout/contracts';
import type { AppErrorCode } from '@openscout/shared';

export interface BindingErrorOptions {
  code: AppErrorCode;
  message: string;
  retryable?: boolean;
  context?: Record<string, unknown>;
}

/**
 * Structured binding error used across the renderer. Go services encode
 * AppError fields into the Wails binding error string; this decodes them so
 * code/retryable/context reach hooks and UI unchanged.
 */
export class BindingError extends Error {
  readonly code: AppErrorCode;
  readonly retryable: boolean;
  readonly context: Record<string, unknown> | undefined;

  constructor(options: BindingErrorOptions) {
    super(options.message);
    this.name = 'BindingError';
    this.code = options.code;
    this.retryable = options.retryable ?? false;
    this.context = options.context;
  }
}

export function isBindingError(value: unknown): value is BindingError {
  return value instanceof BindingError;
}

/** Converts any rejected Wails binding call into a structured BindingError. */
export function normalizeBindingError(error: unknown): BindingError {
  if (error instanceof BindingError) {
    return error;
  }
  if (typeof error === 'object' && error !== null) {
    const message = (error as { message?: unknown }).message;
    if (error instanceof Error || typeof message === 'string') {
      return decodeBindingError(message);
    }
  }
  if (typeof error === 'string') {
    return decodeBindingError(error);
  }
  return decodeBindingError(undefined);
}

function decodeBindingError(message: unknown): BindingError {
  const payload = parseIpcError(message);
  if (payload !== undefined) {
    return new BindingError({
      code: payload.code as AppErrorCode,
      message: payload.message,
      retryable: payload.retryable,
      ...(payload.context === undefined ? {} : { context: payload.context }),
    });
  }

  const text =
    message instanceof Error
      ? message.message
      : typeof message === 'string'
        ? message
        : String(message ?? '');
  return new BindingError({
    code: 'INTERNAL_ERROR',
    message: text === '' ? 'Binding request failed' : text,
    retryable: false,
  });
}

/**
 * Converts generated Wails model instances (which may carry null for absent
 * optional Go pointers) into plain JSON-style objects: prototypes are stripped
 * and null/undefined optional fields are omitted.
 */
export function normalizeBindingOutput<T>(value: unknown): T {
  if (value === null || value === undefined) {
    return undefined as T;
  }
  if (Array.isArray(value)) {
    return value
      .filter((entry) => entry !== null && entry !== undefined)
      .map((entry) => normalizeBindingOutput(entry)) as T;
  }
  if (typeof value === 'object') {
    const normalized: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (entry === null || entry === undefined) {
        continue;
      }
      normalized[key] = normalizeBindingOutput(entry);
    }
    return normalized as T;
  }
  return value as T;
}
