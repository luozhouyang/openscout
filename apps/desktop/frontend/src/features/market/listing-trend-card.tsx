import type {
  TrendListingViewResult,
  TrendObservation,
  TrendSourceDescriptor,
} from '@openscout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Badge } from '@openscout/ui/components/badge';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@openscout/ui/components/card';

import { EmptyState } from '../../components/empty-state';
import { LoadingState } from '../../components/loading-state';
import { TrendsService } from '../../lib/bindings';
import { useBindingQuery } from '../../hooks/use-binding-query';
import { useT, type TranslateFunction } from '../../i18n';
import { TrendLineChart, buildTrendSeries } from './market-charts';

type ListingTrendView = TrendListingViewResult['listings'][number];
type ListingTrendSeries = ListingTrendView['series'][number];
type ListingTrendMetric = ListingTrendSeries['metric'];

const METRIC_LABEL_KEYS: Record<ListingTrendMetric, string> = {
  price: 'market.listingTrend.metric.price',
  rating: 'market.listingTrend.metric.rating',
  reviewCount: 'market.listingTrend.metric.reviewCount',
  rank: 'market.listingTrend.metric.rank',
};

function isListingTrendMetric(value: string): value is ListingTrendMetric {
  return value in METRIC_LABEL_KEYS;
}

function listingWarningText(warning: string, t: TranslateFunction): string {
  switch (warning) {
    case 'local_observations':
      return t('market.listingTrend.localSample');
    case 'listing_observation_proxy':
      return t('market.listingTrend.warning.observationProxy');
    case 'observations_without_evidence_excluded':
      return t('market.listingTrend.warning.withoutEvidence');
    case 'mixed_currencies':
      return t('market.listingTrend.warning.mixedCurrencies');
    case 'needs_at_least_two_observations':
      return t('market.listingTrend.warning.needsTwoPoints');
    default:
      break;
  }
  const marker = '_needs_two_points:';
  const markerIndex = warning.indexOf(marker);
  if (markerIndex > 0) {
    const metric = warning.slice(0, markerIndex);
    const sourceId = warning.slice(markerIndex + marker.length);
    if (isListingTrendMetric(metric)) {
      return t('market.listingTrend.warning.needsTwoPointsFor', {
        metric: t(METRIC_LABEL_KEYS[metric]),
        sourceId,
      });
    }
  }
  return warning;
}

function ListingTrendWarnings({ warnings }: { warnings: readonly string[] }) {
  const t = useT();
  if (warnings.length === 0) return null;
  return (
    <Alert>
      <AlertTitle>{t('market.warnings.dataQuality')}</AlertTitle>
      <AlertDescription>
        <ul className="flex list-disc flex-col gap-1 pl-4">
          {warnings.map((warning, index) => (
            <li key={`${index}:${warning}`}>{listingWarningText(warning, t)}</li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

function ListingTrendSeriesSection({ series }: { series: ListingTrendSeries }) {
  const t = useT();
  const metricLabel = t(METRIC_LABEL_KEYS[series.metric]);
  const pointCurrency = series.points.find((point) => point.currency !== undefined)?.currency;
  const observations: TrendObservation[] = series.points.map((point, index) => ({
    id: `${series.metric}:${series.sourceId}:${series.unit}:${series.rankKind ?? ''}:${index}:${point.at}`,
    keywordId: series.metric,
    periodStart: point.at,
    periodEnd: point.at,
    value: point.value,
    sourceId: series.sourceId,
    ...(point.evidenceId === undefined ? {} : { evidenceId: point.evidenceId }),
  }));
  const chartSeries = buildTrendSeries(observations, () => metricLabel);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-medium text-foreground">{metricLabel}</h3>
        <Badge variant="secondary">{series.sourceId}</Badge>
        {series.rankKind === undefined ? null : <Badge variant="outline">{series.rankKind}</Badge>}
        <Badge variant="outline">{series.unit}</Badge>
        {pointCurrency !== undefined && pointCurrency !== series.unit ? (
          <Badge variant="outline">{pointCurrency}</Badge>
        ) : null}
      </div>
      <TrendLineChart series={chartSeries} />
    </div>
  );
}

function ListingTrendViewCard({ view }: { view: ListingTrendView }) {
  const t = useT();
  const chartableSeries = view.series.filter((series) => series.points.length >= 2);
  const needsMore = view.status === 'insufficient_data' || chartableSeries.length === 0;
  const observationCount = t(
    view.coverage.observationCount === 1
      ? 'market.trend.observations.one'
      : 'market.trend.observations.other',
    { count: view.coverage.observationCount },
  );

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle role="heading" aria-level={2}>
          {view.listing.title ?? view.listing.externalId}
        </CardTitle>
        <CardDescription>
          {view.listing.platformId} · {view.listing.externalId}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {needsMore ? (
          <div className="flex flex-col gap-2">
            <EmptyState
              title={t('market.listingTrend.needsMore')}
              description={t('market.listingTrend.needsMore.description')}
            />
            <p className="text-center text-xs text-muted-foreground">{observationCount}</p>
          </div>
        ) : (
          chartableSeries.map((series, index) => (
            <ListingTrendSeriesSection
              key={`${series.metric}:${series.sourceId}:${series.unit}:${series.rankKind ?? ''}:${index}`}
              series={series}
            />
          ))
        )}
      </CardContent>
    </Card>
  );
}

function ListingTrendCardQuery({
  productId,
  listingId,
}: {
  productId: string | undefined;
  listingId: string | undefined;
}) {
  const t = useT();
  const input = productId ? { productId } : { listingId: listingId ?? '' };
  const query = useBindingQuery(['trends', 'getListingView', input], () =>
    TrendsService.GetListingView(input),
  );
  const data = query.data as unknown as TrendListingViewResult | undefined;

  if (query.isLoading && data === undefined) {
    return <LoadingState label={t('market.listingTrend.loading')} rows={2} />;
  }
  if (query.error !== null && query.error !== undefined) {
    return <EmptyState title={t('market.listingTrend.error')} description={query.error.message} />;
  }
  if (data === undefined) {
    return (
      <EmptyState
        title={t('market.listingTrend.needsMore')}
        description={t('market.listingTrend.empty.description')}
      />
    );
  }
  if (!Array.isArray(data.listings)) {
    return null;
  }

  const warnings = [
    ...new Set([...data.warnings, ...data.listings.flatMap((listing) => listing.warnings)]),
  ];

  return (
    <section aria-label={t('market.listingTrend.title')} className="flex flex-col gap-4">
      <ListingTrendWarnings warnings={warnings} />
      {data.listings.length === 0 ? (
        <EmptyState
          title={t('market.listingTrend.needsMore')}
          description={t('market.listingTrend.empty.description')}
        />
      ) : null}
      {data.listings.map((view) => (
        <ListingTrendViewCard key={view.listing.id} view={view} />
      ))}
    </section>
  );
}

export interface ListingTrendCardProps {
  productId?: string | undefined;
  listingId?: string | undefined;
}

/**
 * Observation-backed listing trend card. Draws only persisted, evidence-backed
 * listing observations; insufficient data stays an explicit empty state and is
 * never padded with zero points. Rendering nothing without a subject keeps the
 * demand tab safe when no product id is available.
 */
export function ListingTrendCard({ productId, listingId }: ListingTrendCardProps) {
  if (productId !== undefined) {
    return <ListingTrendCardQuery productId={productId} listingId={undefined} />;
  }
  if (listingId !== undefined) {
    return <ListingTrendCardQuery productId={undefined} listingId={listingId} />;
  }
  return null;
}

export interface ListingTrendSourcesCardProps {
  sources?: readonly TrendSourceDescriptor[] | undefined;
  isLoading?: boolean | undefined;
  error?: string | undefined;
}

function sourceStatusLabel(source: TrendSourceDescriptor, t: TranslateFunction): string {
  switch (source.status) {
    case 'waiting_for_browser':
      return t('market.listingTrend.waitingForBrowser');
    case 'available':
      return t('market.listingTrend.available');
    default:
      return source.status;
  }
}

/**
 * Market trend page entry point for browser-captured listing observations.
 * It lists only the source catalog statuses supplied by trends.listSources and
 * links to Tracking instead of querying arbitrary listings.
 */
export function ListingTrendSourcesCard({
  sources,
  isLoading,
  error,
}: ListingTrendSourcesCardProps) {
  const t = useT();
  const browserSources = (sources ?? []).filter((source) => source.kind === 'browser_capture');

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle role="heading" aria-level={2}>
          {t('market.listingTrend.title')}
        </CardTitle>
        <CardDescription>{t('market.listingTrend.catalogTitle')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm">
        {isLoading === true && sources === undefined ? (
          <LoadingState label={t('market.listingTrend.loading')} rows={1} />
        ) : error !== undefined ? (
          <p className="text-muted-foreground">{error}</p>
        ) : browserSources.length === 0 ? (
          <p className="text-muted-foreground">{t('market.listingTrend.catalogEmpty')}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {browserSources.map((source) => (
              <li key={source.id} className="flex flex-wrap items-center justify-between gap-2">
                <span>{source.label}</span>
                <Badge variant="outline">{sourceStatusLabel(source, t)}</Badge>
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs leading-5 text-muted-foreground">
          {t('market.listingTrend.catalogNote')}
        </p>
        <a href="#/tracking" className="text-sm underline underline-offset-3">
          {t('market.listingTrend.trackingLink')}
        </a>
      </CardContent>
    </Card>
  );
}
