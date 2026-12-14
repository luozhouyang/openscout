import type { TrendObservation } from '@product-scout/contracts';
import { Badge } from '@product-scout/ui/components/badge';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@product-scout/ui/components/card';

import { EmptyState } from '../../components/empty-state';
import { LoadingState } from '../../components/loading-state';
import { useT } from '../../i18n';
import {
  TrendLineChart,
  buildTrendSeries,
  type MarketViewError,
  marketErrorTitle,
} from './market-charts';

export interface TrendAnalysisProps {
  observations?: readonly TrendObservation[] | undefined;
  isLoading?: boolean | undefined;
  error?: MarketViewError | null | undefined;
}

/**
 * Trend analysis surface (§15.1/§15.5).
 *
 * Points come straight from `market.getTrends`; the contract exposes no
 * time-range filter, so the page plots exactly the observations it receives.
 * An empty payload is shown as an empty state, never as a flat zero line.
 */
export function TrendAnalysis({ observations, isLoading, error }: TrendAnalysisProps) {
  const t = useT();

  if (isLoading === true) {
    return <LoadingState label={t('market.trend.loading')} rows={2} />;
  }

  if (error !== undefined && error !== null) {
    return (
      <EmptyState
        title={marketErrorTitle(error, t('market.trend.subject'), t)}
        description={error.message}
      />
    );
  }

  if (observations === undefined || observations.length === 0) {
    return (
      <EmptyState
        title={t('market.trend.empty.title')}
        description={t('market.trend.empty.description')}
      />
    );
  }

  const series = buildTrendSeries(observations, (id) => t('market.trend.keywordLabel', { id }));
  const observationsLabel = t(
    series.observationCount === 1
      ? 'market.trend.observations.one'
      : 'market.trend.observations.other',
    { count: series.observationCount },
  );
  const keywordsLabel = t(
    series.keywords.length === 1 ? 'market.trend.keywords.one' : 'market.trend.keywords.other',
    { count: series.keywords.length },
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="secondary">{observationsLabel}</Badge>
        <Badge variant="outline">{keywordsLabel}</Badge>
        <span className="text-xs text-muted-foreground">{t('market.trend.note')}</span>
      </div>

      <Card size="sm">
        <CardHeader>
          <CardTitle role="heading" aria-level={2}>
            {t('market.trend.card.title')}
          </CardTitle>
          <CardDescription>{t('market.trend.card.description')}</CardDescription>
        </CardHeader>
        <CardContent>
          <TrendLineChart series={series} />
        </CardContent>
      </Card>

      <p className="text-xs leading-5 text-muted-foreground">
        {t('market.trend.source', { channel: 'market.getTrends' })}
      </p>
    </div>
  );
}
