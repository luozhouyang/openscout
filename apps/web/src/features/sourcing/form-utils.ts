import { isIpcClientError } from '../../lib/ipc';
import { redactFailureReason } from '../../components/task-diagnostics';

/** True for a well-formed http(s) URL; other schemes are rejected client-side. */
export function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function pad(value: number): string {
  return value.toString().padStart(2, '0');
}

/**
 * Convert an ISO timestamp into the local `datetime-local` value, which has no
 * timezone suffix. Invalid or missing values render an empty input.
 */
export function toDateTimeInputValue(value: string | undefined): string {
  if (value === undefined || value.trim() === '') {
    return '';
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

/** Convert a `datetime-local` value into an ISO timestamp accepted by the contract. */
export function fromDateTimeInputValue(value: string): string | undefined {
  if (value.trim() === '') {
    return undefined;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/** Parse an optional integer field, returning `undefined` when blank. */
export function parseOptionalInteger(value: string): number | undefined | null {
  const trimmed = value.trim();
  if (trimmed === '') {
    return undefined;
  }
  const parsed = Number(trimmed);
  return Number.isInteger(parsed) ? parsed : null;
}

export function describeFormError(error: unknown, fallback: string): string {
  const raw = isIpcClientError(error) || error instanceof Error ? error.message : '';
  return redactFailureReason(raw) ?? fallback;
}
