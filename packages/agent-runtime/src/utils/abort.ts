/**
 * Abort and timeout plumbing shared by the planner and executor.
 *
 * Every outbound call (model request or tool call) gets its own
 * `AbortController` that is linked to the caller's run signal. On timeout the
 * controller is aborted *before* the promise settles, so the in-flight call
 * actually stops instead of being abandoned while it keeps running.
 */

import { AppError } from '@openscout/shared';

export function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

export function cancellationError(message = 'operation cancelled'): AppError {
  return new AppError('TASK_CANCELLED', message);
}

export interface AbortScope {
  readonly signal: AbortSignal;
  abort(): void;
  dispose(): void;
}

/** Creates a child signal that mirrors `outer` and can be aborted locally. */
export function createAbortScope(outer?: AbortSignal, reason = 'operation cancelled'): AbortScope {
  const controller = new AbortController();
  const forward = (): void => controller.abort(reason);
  if (isAborted(outer)) {
    controller.abort(reason);
  } else {
    outer?.addEventListener('abort', forward, { once: true });
  }
  return {
    signal: controller.signal,
    abort: () => controller.abort(reason),
    dispose: () => outer?.removeEventListener('abort', forward),
  };
}

/**
 * Races `promise` against a timeout and local/outer cancellation. The supplied
 * scope is aborted as soon as the timeout fires, so listeners inside the call
 * observe the cancellation before the returned promise rejects.
 */
export function settleWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  scope: AbortScope,
  timeoutFailure: AppError,
  cancelFailure: AppError,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (action: () => void): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      scope.signal.removeEventListener('abort', onAbort);
      action();
    };
    const onAbort = (): void => {
      finish(() => reject(cancelFailure));
    };
    const timer = setTimeout(() => {
      finish(() => reject(timeoutFailure));
      scope.abort();
    }, timeoutMs);

    if (isAborted(scope.signal)) {
      onAbort();
      return;
    }
    scope.signal.addEventListener('abort', onAbort, { once: true });

    promise.then(
      (value) => finish(() => resolve(value)),
      (error: unknown) => finish(() => reject(error)),
    );
  });
}

/** Abort-aware sleep used between retries. */
export function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (isAborted(signal)) {
      reject(cancellationError('sleep cancelled'));
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(cancellationError('sleep cancelled'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
