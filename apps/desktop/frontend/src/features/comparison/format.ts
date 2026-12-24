import type {
  ComparisonInsight,
  ComparisonWarning,
  ComparisonWarningCode,
  OpportunityDimension,
} from '@openscout/contracts';

import { formatPercent } from '../products/format';

export type ComparisonTranslator = (
  key: string,
  params?: Record<string, string | number>,
) => string;

export function formatComparisonScore(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

export function warningCodeLabel(t: ComparisonTranslator, code: ComparisonWarningCode): string {
  const key = `comparison.warnings.${code}`;
  const label = t(key);
  return label === key ? code : label;
}

export function warningLabel(t: ComparisonTranslator, warning: ComparisonWarning): string {
  const key = `comparison.warnings.${warning.code}`;
  const label = t(key);
  return label === key ? warning.message : label;
}

export function dimensionLabel(
  t: ComparisonTranslator,
  dimension: OpportunityDimension | string,
): string {
  const key = `comparison.dimension.${dimension}`;
  const label = t(key);
  return label === key ? dimension : label;
}

export function formatComparisonInsight(
  t: ComparisonTranslator,
  insight: ComparisonInsight,
): string {
  const key = `comparison.summary.insight.${insight.kind}`;
  switch (insight.kind) {
    case 'highest_opportunity_score':
      return t(key, {
        product: insight.productName,
        value: formatComparisonScore(insight.value),
      });
    case 'highest_opportunity_coverage':
    case 'highest_net_margin':
      return t(key, {
        product: insight.productName,
        value: formatPercent(insight.value),
      });
    case 'most_evidence':
      return t(key, {
        product: insight.productName,
        value: Math.round(insight.value),
      });
    case 'lowest_price':
      return t(key, {
        product: insight.productName,
        currency: insight.currency ?? '',
        value: insight.value.toFixed(2),
      });
    default:
      return t(key, { product: insight.productName, value: insight.value });
  }
}
