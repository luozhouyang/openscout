import type { ComparisonSummary } from '@openscout/contracts';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@openscout/ui/components/card';

import { useT } from '../../i18n';
import { MISSING_VALUE } from '../products/format';
import { dimensionLabel, formatComparisonInsight, warningCodeLabel } from './format';

export interface ComparisonSummaryProps {
  summary: ComparisonSummary;
}

/** Deterministic Phase 1 summary: verified differences, scope and data gaps. */
export function ComparisonSummary({ summary }: ComparisonSummaryProps) {
  const t = useT();
  const platforms =
    summary.scope.platforms.length === 0 ? MISSING_VALUE : summary.scope.platforms.join(', ');

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('comparison.summary.title')}</CardTitle>
        <CardDescription>{t('comparison.summary.description')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted-foreground">
          <span>
            {t('comparison.summary.scope', {
              products: summary.scope.productCount,
              listings: summary.scope.listingCount,
              evidence: summary.scope.evidenceCount,
            })}
          </span>
          <span>{t('comparison.summary.scopePlatforms', { platforms })}</span>
        </div>

        <section className="flex flex-col gap-1">
          <h3 className="text-sm font-medium">{t('comparison.summary.insights')}</h3>
          {summary.insights.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('comparison.summary.noInsights')}</p>
          ) : (
            <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
              {summary.insights.map((insight, index) => (
                <li key={`${insight.kind}-${insight.productId}-${insight.currency ?? ''}-${index}`}>
                  <a
                    className="underline-offset-3 hover:underline"
                    href={`#/products/${insight.productId}`}
                  >
                    {formatComparisonInsight(t, insight)}
                  </a>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="flex flex-col gap-1">
          <h3 className="text-sm font-medium">{t('comparison.summary.missing')}</h3>
          {summary.missingData.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('comparison.summary.noMissing')}</p>
          ) : (
            <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
              {summary.missingData.map((entry) => {
                const gaps = [
                  ...entry.fields.map((code) => warningCodeLabel(t, code)),
                  ...entry.missingDimensions.map((dimension) => dimensionLabel(t, dimension)),
                ];
                return (
                  <li key={entry.productId}>
                    <span className="font-medium">{entry.productName}</span>: {gaps.join(' · ')}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </CardContent>
    </Card>
  );
}
