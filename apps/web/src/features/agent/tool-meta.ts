/**
 * Pure presentation helpers for tool parts. Kept separate from the components
 * so `ApprovalCard` can reuse them without importing `tool-step`, which itself
 * imports `ApprovalCard` and would form an import cycle.
 */

/** Arguments worth surfacing in a one-line summary, in display priority. */
export const TOOL_ARG_KEYS = ['query', 'url', 'path', 'keyword', 'asin', 'listingId', 'q'] as const;

const MAX_ARG_LENGTH = 40;

/** Raw JSON payloads longer than this are previewed and can be expanded. */
export const MAX_PAYLOAD_LENGTH = 8_000;

export type ToolCategory = 'search' | 'web' | 'database' | 'file' | 'mcp' | 'tool';

export function humanizeToolName(name: string): string {
  const local = name.includes('__') ? (name.split('__').pop() ?? name) : name;
  return local.replaceAll('_', ' ');
}

export function toolArgSummary(input: unknown): string | undefined {
  if (input === null || typeof input !== 'object') {
    return undefined;
  }
  const record = input as Record<string, unknown>;
  for (const key of TOOL_ARG_KEYS) {
    const value = record[key];
    if (typeof value === 'string' && value.trim() !== '') {
      return value.length > MAX_ARG_LENGTH ? `${value.slice(0, MAX_ARG_LENGTH)}…` : value;
    }
    if (typeof value === 'number') {
      return String(value);
    }
  }
  return undefined;
}

/**
 * Known string/number arguments as ordered `[key, value]` pairs, for the
 * approval card's definition list. Unknown fields are ignored here; the full
 * input is always available behind the JSON disclosure.
 */
export function toolArgFields(input: unknown): Array<readonly [string, string]> {
  if (input === null || typeof input !== 'object') {
    return [];
  }
  const record = input as Record<string, unknown>;
  const fields: Array<readonly [string, string]> = [];
  for (const key of TOOL_ARG_KEYS) {
    const value = record[key];
    if (typeof value === 'string' && value.trim() !== '') {
      fields.push([key, value]);
    } else if (typeof value === 'number') {
      fields.push([key, String(value)]);
    }
  }
  return fields;
}

/**
 * Pretty-printed JSON for a tool payload, plus whether it exceeds
 * `MAX_PAYLOAD_LENGTH`. Callers slice to that length when collapsed.
 */
export function previewJson(value: unknown): { text: string; truncated: boolean } {
  let text: string;
  try {
    text = JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    text = String(value);
  }
  return { text, truncated: text.length > MAX_PAYLOAD_LENGTH };
}

export function toolCategory(name: string): ToolCategory {
  if (name.startsWith('mcp__')) return 'mcp';
  if (/search|find|keyword/i.test(name)) return 'search';
  if (/http|fetch|browse|url|crawl/i.test(name)) return 'web';
  if (/db|sql|query/i.test(name)) return 'database';
  if (/file|read|write|export|import/i.test(name)) return 'file';
  return 'tool';
}
