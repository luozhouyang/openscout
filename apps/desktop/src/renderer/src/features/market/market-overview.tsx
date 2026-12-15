import type { MarketOverview as MarketOverviewData } from '@product-scout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@product-scout/ui/components/alert';
import { CircleAlert } from 'lucide-react';

import { EmptyState } from '../../components/empty-state';
import { LoadingState } from '../../components/loading-state';
import { useT } from '../../i18n';
import {
  MarketMetricCard,
  MarketWarnings,
  type MarketViewError,
  formatConfidence,
  formatCount,
  formatPrice,
  marketErrorTitle,
  marketName,
} from './market-charts';

export interface MarketOverviewProps {
  overview?: MarketOverviewData | undefined;
  isLoading?: boolean | undefined;
  error?: MarketViewError | null | undefined;
}

/**
 * Market overview surface (§15.1/§15.5).
 *
 * Every value is read from `market.getOverview`. The payload carries no sales
 * metrics, so that card explicitly says sales are unavailable instead of
 * rendering a zero. When `available` is false, counts are labelled
 * unavailable too, because the service could not confirm them.
 */
export function MarketOverview({ overview, isLoading, error }: MarketOverviewProps) {
  const t = useT();

  if (isLoading === true) {
    return <LoadingState label={t('market.overview.loading')} rows={2} />;
  }

  if (error !== undefined && error !== null) {
    return (
      <EmptyState
        title={marketErrorTitle(error, t('market.overview.subject'), t)}
        description={error.message}
      />
    );
  }

  if (overview === undefined) {
    return (
      <EmptyState
        title={t('market.overview.empty.title')}
        description={t('market.overview.empty.description')}
      />
    );
  }

  const available = overview.available;
  const currency = overview.market.currency;
  const warnings = overview.warnings;
  const unavailableValue = t('market.value.unavailable');

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <span className="font-medium text-foreground">
          {overview.market.name} ({overview.market.countryCode})
        </span>
        <span aria-hidden="true">·</span>
        <span>{overview.market.currency}</span>
        <span aria-hidden="true">·</span>
        <span>
          {available
            ? t('market.overview.status.collected')
            : t('market.overview.status.incomplete')}
        </span>
      </div>

      <MarketWarnings
        warnings={warnings}
        unavailable={!available}
        title={available ? t('market.warnings.dataQuality') : t('market.warnings.unavailable')}
      />

      {!available && warnings.length === 0 ? (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('market.overview.unavailable.title')}</AlertTitle>
          <AlertDescription>
            {t('market.overview.unavailable.description', {
              market: marketName(overview.market.countryCode),
            })}
          </AlertDescription>
        </Alert>
      ) : null}

      {!available ? (
        <p className="text-sm text-muted-foreground">{t('market.overview.noListingsHint')}</p>
      ) : null}

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <MarketMetricCard
          label={t('market.overview.metrics.listings.label')}
          value={available ? formatCount(overview.listingCount) : unavailableValue}
          unavailable={!available}
          detail={t('market.overview.metrics.listings.detail')}
        />
        <MarketMetricCard
          label={t('market.overview.metrics.sellers.label')}
          value={available ? formatCount(overview.sellerCount) : unavailableValue}
          unavailable={!available}
          detail={t('market.overview.metrics.sellers.detail')}
        />
        <MarketMetricCard
          label={t('market.metric.averagePrice')}
          value={
            available && overview.averagePrice !== undefined
              ? formatPrice(overview.averagePrice, currency)
              : t('market.value.priceUnavailable')
          }
          unavailable={!available || overview.averagePrice === undefined}
          detail={
            available && overview.averagePrice !== undefined
              ? t('market.overview.metrics.averagePrice.detail')
              : t('market.overview.metrics.averagePrice.unavailableDetail')
          }
        />
        <MarketMetricCard
          label={t('market.overview.metrics.keywords.label')}
          value={available ? formatCount(overview.keywordCount) : unavailableValue}
          unavailable={!available}
          detail={t('market.overview.metrics.keywords.detail')}
        />
        <MarketMetricCard
          label={t('market.metric.confidence')}
          value={available ? formatConfidence(overview.confidence) : unavailableValue}
          unavailable={!available}
          detail={t('market.overview.metrics.confidence.detail')}
        />
        <MarketMetricCard
          label={t('market.overview.metrics.sales.label')}
          value={t('market.overview.metrics.sales.value')}
          unavailable
          detail={t('market.overview.metrics.sales.detail')}
        />
      </div>

      <p className="text-xs leading-5 text-muted-foreground">
        {t('market.overview.source', {
          channel: 'market.getOverview',
          market: overview.market.name,
        })}
      </p>
    </div>
  );
}
