/**
 * Model error helpers (spec §13.2).
 *
 * The runtime never reads API keys or calls a vendor SDK on its own; these
 * helpers only normalize failures raised by the injected AI SDK `LanguageModel`
 * into the shared `AppError` contract.
 */

import { AppError, isAppError } from '@openscout/shared';

export interface ModelErrorOptions {
  provider?: string;
  retryable?: boolean;
  cause?: unknown;
}

export function modelError(message: string, options: ModelErrorOptions = {}): AppError {
  return new AppError('MODEL_ERROR', message, {
    retryable: options.retryable ?? false,
    ...(options.provider === undefined ? {} : { context: { provider: options.provider } }),
    ...(options.cause === undefined ? {} : { cause: options.cause }),
  });
}

/** Normalizes an SDK/runtime failure into an `AppError` with code MODEL_ERROR. */
export function normalizeModelError(error: unknown, provider: string): AppError {
  if (isAppError(error)) {
    return error;
  }
  const message = error instanceof Error ? error.message : String(error);
  return modelError(`${provider} request failed: ${message}`, {
    provider,
    retryable: true,
    cause: error,
  });
}
