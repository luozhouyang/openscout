import { NonNegativeNumberSchema, ScoreSchema, type JsonValue } from '@product-scout/contracts';

/**
 * Response-shape helpers. Connectors package does not depend on `zod`
 * directly, so raw payloads are first validated with the contract's
 * `JsonValueSchema` (see `parseJsonValue`) and then narrowed with these
 * explicit guards. Numeric fields are validated with the contract primitives.
 */

export function asRecord(value: JsonValue | undefined): Record<string, JsonValue> | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  return value;
}

export function asArray(value: JsonValue | undefined): JsonValue[] | undefined {
  return Array.isArray(value) ? value : undefined;
}

export function readString(record: Record<string, JsonValue>, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' ? value : undefined;
}

export function readNonEmptyString(
  record: Record<string, JsonValue>,
  key: string,
): string | undefined {
  const value = readString(record, key)?.trim();
  return value === undefined || value === '' ? undefined : value;
}

export function readFiniteNumber(
  record: Record<string, JsonValue>,
  key: string,
): number | undefined {
  const value = record[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function readNonNegativeNumber(
  record: Record<string, JsonValue>,
  key: string,
): number | undefined {
  const parsed = NonNegativeNumberSchema.safeParse(record[key]);
  return parsed.success ? parsed.data : undefined;
}

export function readNonNegativeInteger(
  record: Record<string, JsonValue>,
  key: string,
): number | undefined {
  const value = readNonNegativeNumber(record, key);
  return value !== undefined && Number.isInteger(value) ? value : undefined;
}

/**
 * Reads a relative trend index. Google Trends and Pinterest Trends both
 * document interest as a 0–100 scale, so values outside that range indicate a
 * broken or malicious provider response.
 */
export function readTrendIndex(record: Record<string, JsonValue>, key: string): number | undefined {
  const parsed = ScoreSchema.safeParse(record[key]);
  return parsed.success ? parsed.data : undefined;
}

export interface DayInfo {
  /** Normalized `YYYY-MM-DD` day. */
  day: string;
  /** Inclusive start of the day as an ISO-8601 timestamp. */
  start: string;
  /** Inclusive end of the day as an ISO-8601 timestamp. */
  end: string;
}

/** Parses a calendar day and converts it to UTC day boundaries. */
export function parseDay(value: string): DayInfo | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (match === null) {
    return undefined;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const timestamp = Date.UTC(year, month - 1, day);
  const date = new Date(timestamp);

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return undefined;
  }

  const normalized = date.toISOString().slice(0, 10);
  return {
    day: normalized,
    start: `${normalized}T00:00:00.000Z`,
    end: `${normalized}T23:59:59.999Z`,
  };
}

/** Adds whole days to a `YYYY-MM-DD` day, returning a normalized day string. */
export function addDaysToDay(day: string, offsetDays: number): string | undefined {
  const parsed = parseDay(day);
  if (parsed === undefined) {
    return undefined;
  }
  const timestamp = Date.parse(parsed.start) + offsetDays * 86_400_000;
  return new Date(timestamp).toISOString().slice(0, 10);
}
