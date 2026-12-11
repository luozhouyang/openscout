import type { JsonValue } from '@product-scout/contracts';

/** Contract cap for social post/comment text. */
export const SOCIAL_TEXT_MAX_CHARS = 20_000;

/** Contract cap for a social post title. */
export const SOCIAL_TITLE_MAX_CHARS = 500;

/** Contract cap for a single hashtag or mention term. */
export const SOCIAL_TERM_MAX_CHARS = 100;

/** Contract cap for the number of hashtags or mentions on a record. */
export const SOCIAL_TERMS_MAX_ENTRIES = 100;

// eslint-disable-next-line no-control-regex -- control characters must be stripped from untrusted text
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const WHITESPACE_RUN = /\s+/gu;
const HASHTAG_PATTERN = /(?:^|[^\p{L}\p{N}_])#([\p{L}\p{N}_]{1,100})/gu;
const MENTION_PATTERN =
  /(?:^|[^\p{L}\p{N}_.])@([A-Za-z0-9_](?:[A-Za-z0-9_.]{0,98}[A-Za-z0-9_])?)/gu;
const NUMERIC_STRING = /^\d+$/;
const MIN_TIMESTAMP_MS = Date.UTC(1970, 0, 1);
const MAX_TIMESTAMP_MS = Date.UTC(2100, 0, 1);
const AUTO_MILLISECONDS_THRESHOLD = 1_000_000_000_000;

export interface NormalizeSocialTextOptions {
  /** Maximum code-unit length; defaults to the contract text cap. */
  maxChars?: number;
  /** Collapse runs of whitespace (including newlines) into single spaces. */
  collapseWhitespace?: boolean;
}

export interface BoundedSocialText {
  text?: string;
  truncated: boolean;
}

function sanitizeText(value: string): string {
  return value.replace(/\r\n?/g, '\n').replace(CONTROL_CHARS, '').trim();
}

/**
 * Cleans untrusted social text: normalizes line endings, strips control
 * characters, trims and applies an optional length cap. Returns `undefined`
 * for non-strings and empty results so callers never store invented strings.
 */
export function normalizeSocialText(
  value: unknown,
  options: NormalizeSocialTextOptions = {},
): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }

  const maxChars = options.maxChars ?? SOCIAL_TEXT_MAX_CHARS;
  let text = sanitizeText(value);
  if (text.length === 0) {
    return undefined;
  }

  if (options.collapseWhitespace === true) {
    text = text.replace(WHITESPACE_RUN, ' ').trim();
  }

  return Number.isFinite(maxChars) && maxChars >= 0 ? text.slice(0, maxChars) : text;
}

/**
 * Normalizes text and reports whether truncation happened, so an importer can
 * emit a warning instead of silently dropping content.
 */
export function boundSocialText(
  value: unknown,
  options: NormalizeSocialTextOptions = {},
): BoundedSocialText {
  const maxChars = options.maxChars ?? SOCIAL_TEXT_MAX_CHARS;
  const full = normalizeSocialText(value, { ...options, maxChars: Number.MAX_SAFE_INTEGER });
  if (full === undefined) {
    return { truncated: false };
  }
  if (!Number.isFinite(maxChars) || full.length <= maxChars) {
    return { text: full, truncated: false };
  }
  return { text: full.slice(0, maxChars), truncated: true };
}

function collectTerms(text: string, pattern: RegExp): string[] {
  const seen = new Set<string>();
  const terms: string[] = [];

  for (const match of text.matchAll(pattern)) {
    const term = match[1];
    if (term === undefined) {
      continue;
    }
    const normalized = term.slice(0, SOCIAL_TERM_MAX_CHARS);
    const key = normalized.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    terms.push(normalized);
    if (terms.length >= SOCIAL_TERMS_MAX_ENTRIES) {
      break;
    }
  }

  return terms;
}

/** Extracts hashtags (without the leading `#`) from a caption or description. */
export function extractHashtags(value: unknown): string[] {
  return typeof value === 'string' ? collectTerms(value, HASHTAG_PATTERN) : [];
}

/** Extracts mentions (without the leading `@`) from a caption or description. */
export function extractMentions(value: unknown): string[] {
  return typeof value === 'string' ? collectTerms(value, MENTION_PATTERN) : [];
}

export interface ParseSocialTimestampOptions {
  /** How to interpret numeric input. Defaults to `auto` (seconds or ms by magnitude). */
  unit?: 'auto' | 'seconds' | 'milliseconds';
  /**
   * Accept a digit-only string as a timestamp. Off by default because the
   * clean-room spec forbids silently coercing `timestamp_collected` strings.
   */
  allowNumericString?: boolean;
}

function millisecondsToIso(milliseconds: number): string | undefined {
  if (
    !Number.isFinite(milliseconds) ||
    milliseconds < MIN_TIMESTAMP_MS ||
    milliseconds >= MAX_TIMESTAMP_MS
  ) {
    return undefined;
  }
  return new Date(milliseconds).toISOString();
}

/**
 * Parses a platform publish timestamp into an ISO-8601 UTC string.
 *
 * Numeric input is treated as Unix epoch seconds unless it is clearly in
 * milliseconds (>= 1e12) or `unit` is supplied. ISO-8601 and RFC 2822 strings
 * are parsed by `Date.parse`. Invalid or out-of-range values return
 * `undefined`; this helper never guesses a plausible time.
 */
export function parseSocialTimestamp(
  value: unknown,
  options: ParseSocialTimestampOptions = {},
): string | undefined {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) {
      return undefined;
    }
    const unit = options.unit ?? 'auto';
    let milliseconds: number;
    if (unit === 'milliseconds') {
      milliseconds = value;
    } else if (unit === 'seconds') {
      milliseconds = value * 1000;
    } else {
      milliseconds = value >= AUTO_MILLISECONDS_THRESHOLD ? value : value * 1000;
    }
    return millisecondsToIso(Math.round(milliseconds));
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      return undefined;
    }
    if (NUMERIC_STRING.test(trimmed)) {
      return options.allowNumericString === true
        ? parseSocialTimestamp(Number(trimmed), options)
        : undefined;
    }
    const milliseconds = Date.parse(trimmed);
    return Number.isNaN(milliseconds) ? undefined : millisecondsToIso(milliseconds);
  }

  return undefined;
}

/**
 * Parses the importer's `timestamp_collected` (strict Unix epoch seconds) into
 * an ISO string. Fractional, out-of-range and string values are rejected.
 */
export function parseEpochSeconds(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    return undefined;
  }
  return millisecondsToIso(value * 1000);
}

/** True when a value can be stored as a JSON scalar/object/array. */
export function isJsonValue(value: unknown): value is JsonValue {
  if (value === null) {
    return true;
  }
  switch (typeof value) {
    case 'string':
    case 'number':
    case 'boolean':
      return true;
    case 'object': {
      if (Array.isArray(value)) {
        return value.every((entry) => isJsonValue(entry));
      }
      return Object.values(value as Record<string, unknown>).every((entry) => isJsonValue(entry));
    }
    default:
      return false;
  }
}
