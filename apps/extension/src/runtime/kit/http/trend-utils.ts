/** Normalizes user keywords for matching and deterministic ids. */
export function normalizeKeyword(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Human-readable keyword preserving the caller's casing. */
export function displayKeyword(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

export function normalizeMarket(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === '' ? undefined : trimmed.toUpperCase();
}

/**
 * Stable key used for connector-facing keyword ids. It is intentionally not a
 * database UUID: connectors do not invent persisted entity ids.
 */
export function trendKeywordKey(keyword: string, market: string | undefined): string {
  const marketKey = market === undefined ? 'global' : market.toLowerCase();
  const slug = normalizeKeyword(keyword)
    // Keep Unicode letters/numbers so non-Latin keywords do not collapse to
    // the same "unknown" key and silently conflate their observations.
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  return `${marketKey}:${slug === '' ? 'unknown' : slug}`;
}

/**
 * Locale-independent string comparison. `localeCompare` depends on the host's
 * ICU data and can order ties differently across environments.
 */
export function compareCodeUnits(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}
