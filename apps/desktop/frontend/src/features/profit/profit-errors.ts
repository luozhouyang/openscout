import { redactFailureReason } from '../../components/task-diagnostics';
import { isIpcClientError } from '../../lib/ipc';

export interface ActionError {
  code?: string | undefined;
  message: string;
}

/**
 * Normalise an IPC failure into an already-redacted `{ code?, message }` pair.
 *
 * Every profit surface reports failures the same way: structured IPC errors
 * keep their code for the NOT_IMPLEMENTED copy, while the message is redacted
 * before it can reach the UI.
 */
export function describeActionError(error: unknown, fallback: string): ActionError {
  const rawMessage =
    isIpcClientError(error) || error instanceof Error
      ? error.message
      : typeof error === 'object' &&
          error !== null &&
          'message' in error &&
          typeof (error as { message?: unknown }).message === 'string'
        ? ((error as { message: string }).message ?? '')
        : '';
  const message = redactFailureReason(rawMessage === '' ? undefined : rawMessage) ?? fallback;

  if (isIpcClientError(error)) {
    return { code: error.code, message };
  }
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return {
    ...(typeof code === 'string' && code.length > 0 ? { code } : {}),
    message,
  };
}
