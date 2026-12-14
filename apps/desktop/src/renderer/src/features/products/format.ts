import type { ProductPriceRange } from '@product-scout/contracts';

/** Em dash used wherever a metric is genuinely absent; never zero. */
export const MISSING_VALUE = '—';

export interface PriceLabels {
  /** Shown when listings span more than one currency. */
  mixed: string;
  /** Shown when there is no priced listing at all. */
  missing: string;
}

/**
 * Render the price ranges of one product summary.
 *
 * A product can hold listings in several currencies; summing them would
 * invent a number, so the mixed-currency label is shown instead.
 */
export function formatPriceRanges(
  ranges: readonly ProductPriceRange[],
  labels: PriceLabels,
): string {
  if (ranges.length === 0) {
    return labels.missing;
  }
  if (ranges.length > 1) {
    return labels.mixed;
  }
  const [range] = ranges;
  if (range === undefined) {
    return labels.missing;
  }
  return `${range.currency} ${range.min.toFixed(2)} – ${range.max.toFixed(2)}`;
}

/** A stored confidence ratio (0.9) shown as whole percent; absent stays a dash. */
export function confidenceLabel(value: number | undefined): string {
  return value === undefined ? MISSING_VALUE : `${Math.round(value * 100)}%`;
}

/** Margin is stored as a ratio (0.31); the table shows whole percentages. */
export function formatMargin(margin: number | undefined, missing: string = MISSING_VALUE): string {
  return margin === undefined ? missing : `${Math.round(margin * 100)}%`;
}

export function formatPercent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

export function formatDate(value: string | undefined, missing: string = MISSING_VALUE): string {
  if (value === undefined) {
    return missing;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString();
}
