import { redactFailureReason } from '../../components/task-diagnostics';

function errorCode(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null || !('code' in value)) {
    return undefined;
  }
  const code = (value as { code?: unknown }).code;
  return typeof code === 'string' && code !== '' ? code : undefined;
}

function errorMessage(value: unknown): string | undefined {
  if (value instanceof Error) {
    return value.message === '' ? undefined : value.message;
  }
  if (typeof value === 'object' && value !== null && 'message' in value) {
    const message = (value as { message?: unknown }).message;
    return typeof message === 'string' && message !== '' ? message : undefined;
  }
  return undefined;
}

/**
 * Format an IPC failure for the capture workspace. The backend message is kept
 * (after token redaction) because capture failures are actionable; the stable
 * code is prefixed when present so it can be matched against the design's
 * documented error codes.
 */
export function describeCaptureError(value: unknown, fallback: string): string {
  const code = errorCode(value);
  const message = redactFailureReason(errorMessage(value));
  if (code !== undefined && message !== undefined) {
    return `${code}: ${message}`;
  }
  return message ?? code ?? fallback;
}
