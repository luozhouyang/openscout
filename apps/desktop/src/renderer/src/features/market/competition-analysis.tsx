import type { CompetitionAnalysis as CompetitionAnalysisData } from '@product-scout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@product-scout/ui/components/alert';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@product-scout/ui/components/card';
import { Progress } from '@product-scout/ui/components/progress';
import { Info } from 'lucide-react';

import { EmptyState } from '../../components/empty-state';
import { LoadingState } from '../../components/loading-state';
import { useT } from '../../i18n';
import {
  MarketMetricCard,
  MarketWarnings,
  PriceRangeChart,
  type MarketViewError,
  formatConfidence,
  formatCount,
  formatPrice,
  formatPriceRange,
  marketErrorTitle,
} from './market-charts';

export interface CompetitionAnalysisProps {
  analysis?: CompetitionAnalysisData | undefined;
  isLoading?: boolean | undefined;
  error?: MarketViewError | null | undefined;
  currency?: string | undefined;
}

/**
 * Competition analysis surface (§15.1/§15.5).
 *
 * `sellerConcentration` is a normalized concentration signal from the
 * competition payload. It is presented as review/listing concentration, never
 * as a sales-market share, because the payload contains no sales data.
 */
export function CompetitionAnalysis({
  analysis,
  isLoading,
  error,
  currency,
}: CompetitionAnalysisProps) {
  const t = useT();

  if (isLoading === true) {
    return <LoadingState label={t('market.competition.loading')} rows={2} />;
  }

  if (error !== undefined && error !== null) {
    return (
      <EmptyState
        title={marketErrorTitle(error, t('market.competition.subject'), t)}
        description={error.message}
      />
    );
  }

  if (analysis === undefined) {
    return (
      <EmptyState
        title={t('market.competition.empty.title')}
        description={t('market.competition.empty.description')}
      />
    );
  }

  const concentrationPercent = Math.round(analysis.sellerConcentration * 100);

  return (
    <div className="flex flex-col gap-4">
      <MarketWarnings warnings={analysis.warnings} />

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <MarketMetricCard
          label={t('market.competition.competitors.label')}
          value={formatCount(analysis.competitorCount)}
          detail={t('market.competition.competitors.detail')}
        />
        <MarketMetricCard
          label={t('market.metric.averagePrice')}
          value={
            analysis.averagePrice === undefined
              ? t('market.competition.averagePrice.unavailable')
              : formatPrice(analysis.averagePrice, currency)
          }
          unavailable={analysis.averagePrice === undefined}
          detail={
            analysis.averagePrice === undefined
              ? t('market.competition.averagePrice.unavailableDetail')
              : t('market.competition.averagePrice.detail')
          }
        />
        <MarketMetricCard
          label={t('market.competition.priceRange.label')}
          value={
            analysis.priceRange === undefined
              ? t('market.competition.priceRange.unavailable')
              : formatPriceRange(analysis.priceRange, currency)
          }
          unavailable={analysis.priceRange === undefined}
          detail={
            analysis.priceRange === undefined
              ? t('market.competition.priceRange.unavailableDetail')
              : t('market.competition.priceRange.detail')
          }
        />
        <MarketMetricCard
          label={t('market.competition.concentration.label')}
          value={formatConfidence(analysis.sellerConcentration)}
          detail={t('market.competition.concentration.detail')}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card size="sm">
          <CardHeader>
            <CardTitle role="heading" aria-level={2}>
              {t('market.competition.priceRange.label')}
            </CardTitle>
            <CardDescription>
              {analysis.priceRange === undefined
                ? t('market.competition.priceRange.noBand')
                : t('market.competition.priceRange.chartDescription')}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {analysis.priceRange === undefined ? (
              <p className="text-sm text-muted-foreground">
                {t('market.competition.priceRange.empty')}
              </p>
            ) : (
              <PriceRangeChart
                range={analysis.priceRange}
                average={analysis.averagePrice}
                currency={currency}
              />
            )}
          </CardContent>
        </Card>

        <Card size="sm">
          <CardHeader>
            <CardTitle role="heading" aria-level={2}>
              {t('market.competition.sellerConcentration.title')}
            </CardTitle>
            <CardDescription>
              {t('market.competition.sellerConcentration.description')}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            <Progress
              value={concentrationPercent}
              aria-label={t('market.competition.concentration.aria', {
                percent: concentrationPercent,
              })}
              className="w-full"
            />
            <p className="text-2xl font-semibold tabular-nums text-foreground">
              {formatConfidence(analysis.sellerConcentration)}
            </p>
            <p className="text-xs leading-5 text-muted-foreground">
              {t('market.competition.concentration.note', { percent: concentrationPercent })}
            </p>
          </CardContent>
        </Card>
      </div>

      <Alert>
        <Info />
        <AlertTitle>{t('market.competition.caveat.title')}</AlertTitle>
        <AlertDescription>{t('market.competition.caveat.description')}</AlertDescription>
      </Alert>
    </div>
  );
}
