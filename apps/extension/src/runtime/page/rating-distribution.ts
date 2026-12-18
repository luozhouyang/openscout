import type { RatingDistributionBucket } from '@openscout/contracts';

function parseRatio(value: string | null): number | undefined {
  if (value === null) {
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  if (/<\s*1\s*%/i.test(trimmed)) {
    return 0.01;
  }
  const match = /^(\d+(?:\.\d+)?)\s*%?$/.exec(trimmed);
  if (match?.[1] === undefined) {
    return undefined;
  }
  const parsed = Number(match[1]);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return undefined;
  }
  const ratio = trimmed.endsWith('%') || parsed > 1 ? parsed / 100 : parsed;
  return Math.max(0, Math.min(1, ratio));
}

function parseStyleRatio(element: Element): number | undefined {
  const style = element.getAttribute('style') ?? '';
  const match = /(?:^|;)\s*width\s*:\s*([\d.]+)\s*%/i.exec(style);
  if (match?.[1] === undefined) {
    return undefined;
  }
  const value = Number(match[1]);
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value / 100)) : undefined;
}

function parseCount(value: string | null): number | undefined {
  if (value === null) {
    return undefined;
  }
  const normalized = value.replace(/,/g, '').trim();
  if (!/^\d+$/.test(normalized)) {
    return undefined;
  }
  const count = Number(normalized);
  return Number.isSafeInteger(count) && count >= 0 ? count : undefined;
}

function parseRating(row: Element): number | undefined {
  const attr =
    row.getAttribute('data-rating-value') ??
    row.getAttribute('data-rating') ??
    row.querySelector('[data-rating-value]')?.getAttribute('data-rating-value') ??
    row.querySelector('[data-rating]')?.getAttribute('data-rating');
  const attrMatch =
    attr === null || attr === undefined ? null : /^([1-5])(?:\.0+)?$/.exec(attr.trim());
  if (attrMatch?.[1] !== undefined) {
    return Number(attrMatch[1]);
  }
  const text = row.textContent ?? '';
  const textMatch = /([1-5])\s*(?:star|stars|星)/i.exec(text);
  if (textMatch?.[1] !== undefined) {
    return Number(textMatch[1]);
  }
  return undefined;
}

function parseRow(row: Element): RatingDistributionBucket | undefined {
  const rating = parseRating(row);
  if (rating === undefined) {
    return undefined;
  }
  const attrRatio =
    parseRatio(row.getAttribute('data-ratio')) ?? parseRatio(row.getAttribute('data-percentage'));
  let ratio = attrRatio;
  if (ratio === undefined) {
    for (const element of Array.from(row.querySelectorAll('[style*="width"]'))) {
      ratio = parseStyleRatio(element);
      if (ratio !== undefined) {
        break;
      }
    }
  }
  if (ratio === undefined) {
    const textRatio = /(\d+(?:\.\d+)?)\s*%/.exec(row.textContent ?? '');
    ratio =
      textRatio?.[1] === undefined
        ? undefined
        : Math.max(0, Math.min(1, Number(textRatio[1]) / 100));
  }
  if (ratio === undefined) {
    const text = row.textContent ?? '';
    if (/<\s*1\s*%/i.test(text)) {
      ratio = 0.01;
    }
  }
  const count =
    parseCount(row.getAttribute('data-count')) ??
    parseCount(row.getAttribute('data-review-count')) ??
    parseCount(row.querySelector('[data-count]')?.getAttribute('data-count') ?? null) ??
    parseCount(row.querySelector('[data-review-count]')?.getAttribute('data-review-count') ?? null);
  if (ratio === undefined && count === undefined) {
    return undefined;
  }
  return {
    rating,
    ...(ratio === undefined ? {} : { ratio }),
    ...(count === undefined ? {} : { count }),
  };
}

/**
 * Reads a 1–5 star histogram from row elements matched by the first selector
 * that yields at least one valid bucket. Callers are responsible for scoping
 * selectors to a product-level histogram; shop-level histograms must never be
 * passed here.
 */
export function extractRatingDistribution(
  document: Document,
  rowSelectors: readonly (string | readonly string[])[],
): RatingDistributionBucket[] | undefined {
  for (const group of rowSelectors) {
    const selectors = typeof group === 'string' ? [group] : group;
    for (const selector of selectors) {
      const buckets = new Map<number, RatingDistributionBucket>();
      for (const row of Array.from(document.querySelectorAll(selector))) {
        const bucket = parseRow(row);
        if (bucket !== undefined) {
          buckets.set(bucket.rating, bucket);
        }
      }
      if (buckets.size > 0) {
        return Array.from(buckets.values()).sort((left, right) => right.rating - left.rating);
      }
    }
  }
  return undefined;
}
