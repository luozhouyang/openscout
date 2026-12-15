import type {
  TrendMarketView,
  TrendObservation,
  TrendSourceDescriptor,
} from '@product-scout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@product-scout/ui/components/alert';
import { Badge } from '@product-scout/ui/components/badge';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@product-scout/ui/components/card';
import { CircleAlert } from 'lucide-react';

import { EmptyState } from '../../components/empty-state';
import { LoadingState } from '../../components/loading-state';
import { useT } from '../../i18n';
import { TrendImportPanel } from './trend-import-panel';
import {
  TrendLineChart,
  buildTrendSeries,
  type MarketViewError,
  marketErrorTitle,
} from './market-charts';

export interface TrendAnalysisProps {
  view?: TrendMarketView | undefined;
  sources?: readonly TrendSourceDescriptor[] | undefined;
  isLoading?: boolean | undefined;
  error?: MarketViewError | null | undefined;
  onImported?: (() => void) | undefined;
}

function catalogBadges(sources?: readonly TrendSourceDescriptor[]) {
  if (sources === undefined || sources.length === 0) return null;
  return sources.map((source) => (
    <Badge key={`catalog:${source.id}`} variant="outline">
      {source.label} · {source.status}
    </Badge>
  ));
}

function TrendWarnings({ warnings }: { warnings: readonly string[] }) {
  const t = useT();
  if (warnings.length === 0) return null;
  return (
    <Alert>
      <CircleAlert />
      <AlertTitle>{t('market.warnings.dataQuality')}</AlertTitle>
      <AlertDescription>
        <ul className="flex list-disc flex-col gap-1 pl-4">
          {warnings.map((warning, index) => (
            <li key={`${index}:${warning}`}>{warning}</li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

export function TrendAnalysis({ view, sources, isLoading, error, onImported }: TrendAnalysisProps) {
  const t = useT();
  if (isLoading === true) return <LoadingState label={t('market.trend.loading')} rows={2} />;
  if (error !== undefined && error !== null) {
    return (
      <EmptyState
        title={marketErrorTitle(error, t('market.trend.subject'), t)}
        description={error.message}
      />
    );
  }
  if (view === undefined || view.series.length === 0) {
    return (
      <div className="flex flex-col gap-4">
        {view === undefined ? null : <TrendWarnings warnings={view.warnings} />}
        {sources === undefined || sources.length === 0 ? null : (
          <div className="flex flex-wrap gap-2">{catalogBadges(sources)}</div>
        )}
        <EmptyState
          title={t('market.trend.empty.title')}
          description={t('market.trend.empty.description')}
        />
        <TrendImportPanel onImported={onImported} />
      </div>
    );
  }
  const keywordLabels = new Map(view.series.map((row) => [row.keywordId, row.keyword]));
  return (
    <div className="flex flex-col gap-4">
      <TrendWarnings warnings={view.warnings} />
      <div className="flex flex-wrap gap-2">
        {view.sources.map((source) => (
          <Badge key={source.sourceId} variant="secondary">
            {source.sourceId} · {source.units.join('/')} · {source.pointCount}
          </Badge>
        ))}
        {catalogBadges(sources)}
      </div>
      {view.consensus.map((entry) => (
        <Card key={entry.keywordId} size="sm">
          <CardHeader>
            <CardTitle>{entry.keyword}</CardTitle>
            <CardDescription>
              {entry.agreement} · {entry.direction}
            </CardDescription>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            {entry.signals.map((signal) => (
              <p key={`${entry.keywordId}:${signal.sourceId}:${signal.unit}`}>
                {signal.sourceId} {signal.unit}: {signal.direction} ({signal.pointCount})
              </p>
            ))}
            {entry.warnings.join('; ')}
          </CardContent>
        </Card>
      ))}
      {(['searchVolume', 'trendIndex'] as const).map((unit) => {
        const rows = view.series.filter((row) => row.unit === unit);
        if (rows.length === 0) return null;
        const observations: TrendObservation[] = rows.flatMap((row) =>
          row.points.map((point) => ({
            id: `${row.keywordId}:${row.sourceId}:${point.at}`,
            keywordId: row.keywordId,
            periodStart: point.at,
            periodEnd: point.endAt ?? point.at,
            value: point.value,
            sourceId: row.sourceId,
            ...(point.evidenceId === undefined ? {} : { evidenceId: point.evidenceId }),
          })),
        );
        const series = buildTrendSeries(observations, (id) => keywordLabels.get(id) ?? id);
        return (
          <Card key={unit} size="sm">
            <CardHeader>
              <CardTitle>{t(`market.trend.unit.${unit}`)}</CardTitle>
            </CardHeader>
            <CardContent>
              <TrendLineChart series={series} />
            </CardContent>
          </Card>
        );
      })}
      <TrendImportPanel onImported={onImported} />
    </div>
  );
}
