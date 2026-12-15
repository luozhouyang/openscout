import type { KeywordMetricName, KeywordSerpResultType } from '@product-scout/contracts';

import type { TranslateFunction } from '../../i18n';
import { MISSING_VALUE } from '../products/format';

/** Format an optional timestamp; absent or invalid values stay an em dash. */
export function formatTime(value: string | undefined): string {
  if (value === undefined || value === '') {
    return MISSING_VALUE;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

export function formatPlatformLabel(t: TranslateFunction, platformId: string): string {
  if (platformId === 'amazon') return t('keywords.page.platform.amazon');
  if (platformId === 'etsy') return t('keywords.page.platform.etsy');
  if (platformId === 'temu') return t('keywords.page.platform.temu');
  return platformId;
}

export function formatMetricLabel(t: TranslateFunction, metric: KeywordMetricName): string {
  return t(`keywords.metric.${metric}`);
}

export function formatResultTypeLabel(t: TranslateFunction, type: KeywordSerpResultType): string {
  return t(`keywords.resultType.${type}`);
}

export function formatList(values: readonly string[]): string {
  return values.length === 0 ? MISSING_VALUE : values.join(', ');
}

/** A present metric value or the explicit unmeasured label; never zero-filled. */
export function formatUnmeasured(t: TranslateFunction, value: number | undefined): string {
  return value === undefined ? t('keywords.unmeasured') : String(value);
}

export function formatPeriod(start: string | undefined, end: string | undefined): string {
  if (start !== undefined && end !== undefined) {
    return `${start} – ${end}`;
  }
  return start ?? end ?? MISSING_VALUE;
}
