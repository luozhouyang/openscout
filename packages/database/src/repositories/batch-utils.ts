/**
 * Helpers shared by repositories that write or look up batches.
 */

/**
 * Deduplicate items by a caller-provided key, keeping the position of each
 * key's first occurrence. A later duplicate replaces the earlier value, so for
 * upserts the last input wins while the batch order stays deterministic.
 */
export function uniqueByKey<T>(items: readonly T[], key: (item: T) => string): T[] {
  const byKey = new Map<string, T>();
  for (const item of items) {
    byKey.set(key(item), item);
  }
  return [...byKey.values()];
}

/**
 * Drop empty strings and deduplicate the rest, keeping the caller's order so
 * lookups return rows in the order the caller asked for them.
 */
export function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values.filter((value) => value.length > 0))];
}
