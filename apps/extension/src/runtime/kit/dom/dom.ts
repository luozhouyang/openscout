/**
 * Small DOM helpers shared by marketplace extractors.
 *
 * They are deliberately forgiving: captured pages can be incomplete, localized
 * or mid-render, so a missing node yields `undefined` instead of throwing. The
 * adapter above decides whether a missing field is a warning or fatal.
 */

/** Collapses runs of whitespace and returns the trimmed text content. */
export function text(element: Element | null | undefined): string {
  if (element === null || element === undefined) {
    return '';
  }
  return (element.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** Reads a trimmed attribute, or `undefined` when the node/value is absent. */
export function attr(element: Element | null | undefined, name: string): string | undefined {
  if (element === null || element === undefined) {
    return undefined;
  }
  const value = element.getAttribute(name);
  if (value === null) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Resolves a possibly relative URL. Returns `undefined` for empty input or
 * when a relative reference has no usable base.
 */
export function absoluteUrl(
  raw: string | null | undefined,
  base?: string | null,
): string | undefined {
  const value = raw?.trim();
  if (value === undefined || value.length === 0) {
    return undefined;
  }

  try {
    const url =
      base === undefined || base === null || base.length === 0
        ? new URL(value)
        : new URL(value, base);
    return url.toString();
  } catch {
    return undefined;
  }
}

/**
 * Splits a comma-separated selector list at top level. Commas inside
 * attribute values, `:is(...)`/`:not(...)` and quoted strings stay part of the
 * selector, so adapter maps can express ordered fallbacks.
 */
export function splitSelectorList(selector: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let depth = 0;
  let quote: '"' | "'" | null = null;

  for (let index = 0; index < selector.length; index += 1) {
    const char = selector.charAt(index);

    if (quote !== null) {
      if (char === '\\') {
        index += 1;
      } else if (char === quote) {
        quote = null;
      }
      continue;
    }

    if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '(' || char === '[') {
      depth += 1;
    } else if (char === ')' || char === ']') {
      depth = Math.max(0, depth - 1);
    } else if (char === ',' && depth === 0) {
      const part = selector.slice(start, index).trim();
      if (part.length > 0) {
        parts.push(part);
      }
      start = index + 1;
    }
  }

  const tail = selector.slice(start).trim();
  if (tail.length > 0) {
    parts.push(tail);
  }

  return parts;
}

/**
 * Resolves a selector list in declared priority order. The first alternative
 * that matches wins, so a precise selector cannot be beaten by a generic
 * fallback that happens to appear earlier in the DOM.
 */
export function queryFirst(root: ParentNode, selector: string): Element | null {
  for (const part of splitSelectorList(selector)) {
    const element = root.querySelector(part);
    if (element !== null) {
      return element;
    }
  }
  return null;
}

/**
 * Returns every match from every alternative, de-duplicated and in document
 * order within each alternative. Used for result-card and image lists where all
 * markup variants should be collected rather than only the first variant.
 */
export function queryAllPriority(root: ParentNode, selector: string): Element[] {
  const seen = new Set<Element>();
  const elements: Element[] = [];

  for (const part of splitSelectorList(selector)) {
    for (const element of root.querySelectorAll(part)) {
      if (!seen.has(element)) {
        seen.add(element);
        elements.push(element);
      }
    }
  }

  return elements;
}

/** Counts that are plain decimals are not counts; never inflate them. */
const COUNT_PATTERN = /(\d[\d.,\s]*)\s*([kmKM])?/;

/**
 * Parses a human count such as `1,284`, `(2,031)`, `1.2k` or `3M`.
 * Decimal-looking text (`19.99`, `4.9`) is rejected instead of being read as
 * `1999`/`49`, and missing digits yield `undefined` rather than `0`.
 */
export function parseCount(raw: string | null | undefined): number | undefined {
  const value = raw?.replace(/[\u00a0\u202f]/g, ' ').trim();
  if (value === undefined || value.length === 0 || /-\s*\d/.test(value)) {
    return undefined;
  }

  const match = COUNT_PATTERN.exec(value);
  if (match === null) {
    return undefined;
  }

  const digits = match[1]?.replace(/\s/g, '') ?? '';
  const suffix = match[2]?.toLowerCase();

  if (suffix === 'k' || suffix === 'm') {
    const numeric = Number(digits.replace(/,/g, ''));
    if (!Number.isFinite(numeric)) {
      return undefined;
    }
    const amount = numeric * (suffix === 'k' ? 1_000 : 1_000_000);
    const rounded = Math.round(amount);
    return Number.isFinite(rounded) && rounded >= 0 ? rounded : undefined;
  }

  if (!/^\d[\d.,]*$/.test(digits)) {
    return undefined;
  }

  const lastDot = digits.lastIndexOf('.');
  const lastComma = digits.lastIndexOf(',');
  const separatorIndex = Math.max(lastDot, lastComma);

  if (separatorIndex === -1) {
    const amount = Number(digits);
    return Number.isFinite(amount) ? amount : undefined;
  }

  const separator = digits.charAt(separatorIndex);
  const fraction = digits.slice(separatorIndex + 1);
  const groups = digits.split(separator);

  if (groups.length > 2) {
    if (groups.slice(1).every((group) => group.length === 3)) {
      const amount = Number(groups.join(''));
      return Number.isFinite(amount) ? amount : undefined;
    }
    return undefined;
  }

  // `1,284` / `1.284` are thousands grouping; `19.99` / `4.9` are decimals and
  // therefore not integer counts.
  if (fraction.length === 3) {
    const amount = Number(digits.replace(/[.,]/g, ''));
    return Number.isFinite(amount) ? amount : undefined;
  }

  return undefined;
}

const RATING_CONTEXT = /(?:out\s+of\s*5|stars?)/i;
const RATING_BEFORE_CONTEXT = /(\d{1,2}(?:[.,]\d+)?)\s*(?:out\s+of\s*5|stars?)/i;
const EXACT_RATING = /^([0-5](?:[.,]\d)?)$/;

/**
 * Parses a rating without accepting review counts or other nearby numbers.
 *
 * Rating context (`out of 5`, `stars`) is required unless the text is exactly
 * a rating-shaped number (`4.9`, `5`, `4,9`). Comma-thousands (`1,284`) are
 * rejected rather than becoming `1.3`.
 */
export function parseRating(raw: string | null | undefined): number | undefined {
  const value = raw?.replace(/[\u00a0\u202f]/g, ' ').trim();
  if (value === undefined || value.length === 0) {
    return undefined;
  }

  let candidate: string | undefined;

  if (RATING_CONTEXT.test(value)) {
    const contextual = RATING_BEFORE_CONTEXT.exec(value);
    candidate = contextual?.[1];
  }

  if (candidate === undefined) {
    candidate = EXACT_RATING.exec(value)?.[1];
  }

  if (candidate === undefined || /,\d{3}(?:\D|$)/.test(candidate)) {
    return undefined;
  }

  const rating = Number(candidate.replace(',', '.'));
  if (!Number.isFinite(rating) || rating < 0 || rating > 5) {
    return undefined;
  }

  return Math.round(rating * 10) / 10;
}
