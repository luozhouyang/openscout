import type { ProductDemandAnalysis } from '@openscout/contracts';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@openscout/ui/components/card';
import type { ReactNode } from 'react';

import { EmptyState } from '../../../components/empty-state';
import { LoadingState } from '../../../components/loading-state';
import { redactFailureReason } from '../../../components/task-diagnostics';
import { useBindingQuery } from '../../../hooks/use-binding-query';
import { ProductsService } from '../../../lib/bindings';
import { useI18n, useT } from '../../../i18n';
import { ListingTrendCard } from '../../market/listing-trend-card';
import {
  AnalysisEvidence,
  AnalysisMetricCard,
  AnalysisScopeNote,
  AnalysisWarnings,
  DEMAND_WARNING_CODES,
  PriceDistribution,
  SeasonalitySummary,
  formatCount,
  formatMetricValue,
  formatPeriodDate,
  metricConfidence,
} from './analysis-ui';

export interface DemandTabProps {
  productId: string;
  marketId: string;
  period: { start: string; end: string };
}

/**
 * Demand and trend analysis (§15.3) backed by `products.getDemandAnalysis`.
 *
 * Only metrics present in the payload are rendered. `insufficient_data` is a
 * real empty state, not a zero-filled dashboard, and the evidence list only
 * contains persisted ids returned by the service.
 */
export function DemandTab({ productId, marketId, period }: DemandTabProps) {
  const t = useT();
  const { locale } = useI18n();
  const query = useBindingQuery(
    ['products', 'getDemandAnalysis', { productId, marketId, period }],
    () => ProductsService.GetDemandAnalysis({ productId, marketId, period }),
  );
  const data: ProductDemandAnalysis | undefined = query.data as unknown as
    | ProductDemandAnalysis
    | undefined;

  const body = (): ReactNode => {
    if (query.isLoading && data === undefined) {
      return <LoadingState label={t('products.detail.analysis.loading')} rows={2} />;
    }
    if (query.error !== null && query.error !== undefined) {
      return (
        <EmptyState
          title={t('products.detail.analysis.loadError')}
          description={
            redactFailureReason(query.error.message) ??
            t('products.detail.analysis.loadErrorFallback')
          }
        />
      );
    }
    if (data === undefined) {
      return (
        <EmptyState
          title={t('products.detail.analysis.insufficient.title')}
          description={t('products.detail.analysis.insufficient.description')}
        />
      );
    }

    const metrics: { key: string; label: string; value: string; confidence: string }[] = [];
    const addMetric = (
      key: string,
      label: string,
      metric: ProductDemandAnalysis['searchDemand'],
    ): void => {
      if (metric === undefined) {
        return;
      }
      metrics.push({
        key,
        label,
        value: formatMetricValue(metric),
        confidence: metricConfidence(metric),
      });
    };
    addMetric('searchDemand', t('products.detail.analysis.demand.searchDemand'), data.searchDemand);
    addMetric('listingCount', t('products.detail.analysis.demand.listingCount'), data.listingCount);
    addMetric('reviewCount', t('products.detail.analysis.demand.reviewCount'), data.reviewCount);
    addMetric('growthRate', t('products.detail.analysis.demand.growthRate'), data.growthRate);
    addMetric('medianPrice', t('products.detail.analysis.demand.medianPrice'), data.medianPrice);

    return (
      <>
        <AnalysisWarnings warnings={data.warnings} relevantCodes={DEMAND_WARNING_CODES} />
        {data.status === 'insufficient_data' ? (
          <EmptyState
            title={t('products.detail.analysis.insufficient.title')}
            description={t('products.detail.analysis.insufficient.description')}
          />
        ) : (
          <div className="flex flex-col gap-4">
            {metrics.length === 0 ? null : (
              <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
                {metrics.map((metric) => (
                  <AnalysisMetricCard
                    key={metric.key}
                    label={metric.label}
                    value={metric.value}
                    detail={t('products.detail.analysis.metric.confidence', {
                      percent: metric.confidence,
                    })}
                  />
                ))}
              </div>
            )}

            {data.observedTrend === undefined ? null : (
              <Card size="sm">
                <CardHeader>
                  <CardTitle role="heading" aria-level={2}>
                    {t('products.detail.analysis.observedTrend.title')}
                  </CardTitle>
                  <CardDescription>
                    {t('products.detail.analysis.observedTrend.description')}
                  </CardDescription>
                </CardHeader>
                <CardContent className="flex flex-col gap-2 text-sm">
                  <p>
                    {t('products.detail.analysis.observedTrend.points', {
                      count: data.observedTrend.observationPoints,
                    })}
                  </p>
                  {data.observedTrend.reviewVelocity === undefined ? null : (
                    <p>
                      {t('products.detail.analysis.observedTrend.velocity', {
                        value: formatMetricValue(data.observedTrend.reviewVelocity),
                      })}
                    </p>
                  )}
                  {data.observedTrend.reviewGrowthRate === undefined ? null : (
                    <p>
                      {t('products.detail.analysis.observedTrend.growth', {
                        value: formatMetricValue(data.observedTrend.reviewGrowthRate),
                      })}
                    </p>
                  )}
                  {data.observedTrend.warnings.length === 0 ? null : (
                    <ul className="list-disc pl-4 text-muted-foreground">
                      {data.observedTrend.warnings.map((warning, index) => (
                        <li key={`${index}:${warning}`}>{warning}</li>
                      ))}
                    </ul>
                  )}
                </CardContent>
              </Card>
            )}

            <ListingTrendCard productId={productId} />

            {data.priceDistribution === undefined ? null : (
              <Card size="sm">
                <CardHeader>
                  <CardTitle role="heading" aria-level={2}>
                    {t('products.detail.analysis.price.title')}
                  </CardTitle>
                  <CardDescription>
                    {t('products.detail.analysis.price.description', {
                      currency: data.priceDistribution.currency,
                    })}
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <PriceDistribution distribution={data.priceDistribution} />
                </CardContent>
              </Card>
            )}

            {data.seasonality === undefined ? null : (
              <Card size="sm">
                <CardHeader>
                  <CardTitle role="heading" aria-level={2}>
                    {t('products.detail.analysis.seasonality.title')}
                  </CardTitle>
                  <CardDescription>
                    {t('products.detail.analysis.seasonality.description')}
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <SeasonalitySummary seasonality={data.seasonality} />
                </CardContent>
              </Card>
            )}

            <Card size="sm">
              <CardHeader>
                <CardTitle role="heading" aria-level={2}>
                  {t('products.detail.analysis.trend.title')}
                </CardTitle>
                <CardDescription>{t('products.detail.analysis.trend.description')}</CardDescription>
              </CardHeader>
              <CardContent>
                {data.trendPoints.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    {t('products.detail.analysis.trend.empty')}
                  </p>
                ) : (
                  <ul className="flex flex-col gap-1 text-sm">
                    {data.trendPoints.map((point, index) => (
                      <li
                        key={`${index}:${point.keywordId}:${point.periodStart}`}
                        className="flex flex-wrap justify-between gap-2 border-b border-border pb-1 last:border-0 last:pb-0"
                      >
                        <span className="text-muted-foreground">
                          {formatPeriodDate(point.periodStart, locale)} –{' '}
                          {formatPeriodDate(point.periodEnd, locale)}
                        </span>
                        <span className="tabular-nums">{formatCount(point.value)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          </div>
        )}
        <AnalysisEvidence evidenceIds={data.evidenceIds} />
      </>
    );
  };

  return (
    <div className="flex flex-col gap-4">
      <AnalysisScopeNote />
      {body()}
    </div>
  );
}
