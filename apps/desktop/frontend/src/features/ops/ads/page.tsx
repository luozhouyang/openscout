import type {
  OpsAdMetric,
  OpsAdMetricsInput,
  OpsConnection,
} from '../../../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/models';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Button } from '@openscout/ui/components/button';
import { Input } from '@openscout/ui/components/input';
import { Label } from '@openscout/ui/components/label';
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from '@openscout/ui/components/table';
import { CircleAlert } from 'lucide-react';
import { useState } from 'react';

import { EmptyState } from '../../../components/empty-state';
import { LoadingState } from '../../../components/loading-state';
import { PageHeader } from '../../../components/page-header';
import { PageShell } from '../../../components/page-shell';
import { SelectField } from '../../../components/select-field';
import { redactFailureReason } from '../../../components/task-diagnostics';
import { useBindingQuery } from '../../../hooks/use-binding-query';
import { useT } from '../../../i18n';
import { OpsAdsService } from '../../../lib/bindings';
import { isBindingError } from '../../../lib/errors';
import { fetchAllConnections } from '../shared/connections';
import { formatMinor } from '../shared/format';

interface ErrorDisplay {
  code?: string;
  message: string;
  retryable: boolean;
}

export interface AdsCurrencyTotal {
  currency: string;
  minor: number;
}

export interface AdsMetricsSummary {
  impressions: number;
  clicks: number;
  ctrPercent: number | null;
  spend: AdsCurrencyTotal[];
  revenue: AdsCurrencyTotal[];
  roi: number | null;
}

function errorDetails(error: unknown, fallback: string): ErrorDisplay {
  let code: string | undefined;
  let rawMessage: string | undefined;
  let retryable = false;

  if (isBindingError(error)) {
    code = error.code;
    retryable = error.retryable;
    rawMessage = error.message;
  } else if (typeof error === 'object' && error !== null) {
    const record = error as {
      code?: unknown;
      message?: unknown;
      retryable?: unknown;
    };
    if (typeof record.code === 'string' && record.code.trim() !== '') {
      code = record.code.trim();
    }
    if (typeof record.retryable === 'boolean') {
      retryable = record.retryable;
    }
    if (error instanceof Error) {
      rawMessage = error.message;
    } else if (typeof record.message === 'string') {
      rawMessage = record.message;
    }
  } else if (typeof error === 'string') {
    rawMessage = error;
  }

  const redacted = rawMessage === undefined ? undefined : redactFailureReason(rawMessage);
  return {
    ...(code === undefined ? {} : { code }),
    message: redacted !== undefined && redacted.trim() !== '' ? redacted : fallback,
    retryable,
  };
}

export function formatMinorAmount(
  minor: number | null | undefined,
  currency: string | null | undefined,
): string {
  return formatMinor(minor, currency);
}

function toCurrencyTotals(totals: Map<string, number>): AdsCurrencyTotal[] {
  return [...totals.entries()]
    .map(([currency, minor]) => ({ currency, minor }))
    .sort((left, right) => left.currency.localeCompare(right.currency));
}

/** Sum integer minor units safely; division-by-zero ratios are returned as null. */
export function summarizeAdsMetrics(metrics: readonly OpsAdMetric[]): AdsMetricsSummary {
  let impressions = 0;
  let clicks = 0;
  const spend = new Map<string, number>();
  const revenue = new Map<string, number>();

  for (const metric of metrics) {
    const metricImpressions = Number.isFinite(metric.impressions)
      ? Math.trunc(metric.impressions)
      : 0;
    const metricClicks = Number.isFinite(metric.clicks) ? Math.trunc(metric.clicks) : 0;
    impressions += metricImpressions;
    clicks += metricClicks;
    const currency = (metric.currency ?? '').trim();
    const spendMinor = Number.isFinite(metric.spendMinor) ? Math.trunc(metric.spendMinor) : 0;
    const revenueMinor = Number.isFinite(metric.revenueMinor) ? Math.trunc(metric.revenueMinor) : 0;
    spend.set(currency, (spend.get(currency) ?? 0) + spendMinor);
    revenue.set(currency, (revenue.get(currency) ?? 0) + revenueMinor);
  }

  const spendTotals = toCurrencyTotals(spend);
  const revenueTotals = toCurrencyTotals(revenue);
  const ctrPercent = impressions > 0 ? (clicks / impressions) * 100 : null;

  let roi: number | null = null;
  const spendEntry = spendTotals.length === 1 ? spendTotals[0] : undefined;
  const revenueEntry = revenueTotals.length === 1 ? revenueTotals[0] : undefined;
  if (
    spendEntry !== undefined &&
    spendEntry.minor > 0 &&
    revenueEntry !== undefined &&
    revenueEntry.currency === spendEntry.currency
  ) {
    roi = revenueEntry.minor / spendEntry.minor;
  }

  return {
    impressions,
    clicks,
    ctrPercent,
    spend: spendTotals,
    revenue: revenueTotals,
    roi,
  };
}

function formatCurrencyTotals(totals: readonly AdsCurrencyTotal[], fallback: string): string {
  if (totals.length === 0) {
    return fallback;
  }
  return totals.map((entry) => formatMinorAmount(entry.minor, entry.currency)).join(' · ');
}

function formatCount(value: number): string {
  return Number.isFinite(value) ? Math.trunc(value).toLocaleString('en-US') : '0';
}

function connectionLabel(connection: OpsConnection): string {
  const shopName = connection.shopName?.trim() ?? '';
  if (shopName !== '') {
    return shopName;
  }
  const shopExternalId = connection.shopExternalId?.trim() ?? '';
  if (shopExternalId !== '') {
    return shopExternalId;
  }
  return connection.id;
}

/**
 * Ops ads page: read-only live metrics for a selected connection and date
 * window. Metrics load only when the connection strictly declares
 * capabilities.adsRead === true; otherwise the page explains why and never
 * fabricates data or persists local history.
 */
export function AdsPage() {
  const t = useT();
  const [selectedConnectionId, setSelectedConnectionId] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  const connectionsQuery = useBindingQuery(['ops', 'ads', 'connections'], () =>
    fetchAllConnections(),
  );
  const connections = connectionsQuery.data ?? [];
  const activeConnectionId =
    selectedConnectionId !== '' && connections.some((c) => c.id === selectedConnectionId)
      ? selectedConnectionId
      : (connections[0]?.id ?? '');
  const activeConnection = connections.find((connection) => connection.id === activeConnectionId);
  const adsSupported =
    activeConnection !== undefined && activeConnection.capabilities?.adsRead === true;
  const connectionsLoaded = connectionsQuery.data !== undefined;
  const canLoadMetrics = connectionsLoaded && activeConnection !== undefined && adsSupported;

  const metricsInput: OpsAdMetricsInput = {
    connectionId: activeConnectionId,
    from: fromDate,
    to: toDate,
    limit: 100,
  };
  const metricsQuery = useBindingQuery(
    ['ops', 'ads', 'metrics', metricsInput],
    () => OpsAdsService.GetAdMetrics(metricsInput),
    { enabled: canLoadMetrics },
  );
  const metrics = metricsQuery.data?.metrics ?? [];
  const summary = summarizeAdsMetrics(metrics);

  const connectionsError = connectionsQuery.isError
    ? errorDetails(connectionsQuery.error, t('opsAds.connections.errorFallback'))
    : null;
  const metricsError = metricsQuery.isError
    ? errorDetails(metricsQuery.error, t('opsAds.metrics.errorFallback'))
    : null;

  const noData = t('opsAds.summary.noData');
  const ctrText = summary.ctrPercent === null ? noData : `${summary.ctrPercent.toFixed(2)}%`;
  const roiText = summary.roi === null ? noData : summary.roi.toFixed(2);

  return (
    <PageShell>
      <PageHeader title={t('opsAds.title')} description={t('opsAds.description')} />
      <p className="text-sm text-muted-foreground">{t('opsAds.readOnlyNote')}</p>
      <p className="text-sm text-muted-foreground">{t('opsAds.liveWindowNote')}</p>

      <section aria-labelledby="ops-ads-connections-heading" className="flex flex-col gap-3">
        <h2 id="ops-ads-connections-heading" className="text-lg font-semibold">
          {t('opsAds.connections.title')}
        </h2>

        {connectionsQuery.isLoading && connectionsQuery.data === undefined ? (
          <LoadingState label={t('opsAds.connections.loading')} rows={1} />
        ) : connectionsError !== null ? (
          <Alert variant="destructive">
            <CircleAlert />
            <AlertTitle>{connectionsError.code ?? t('opsAds.connections.errorTitle')}</AlertTitle>
            <AlertDescription>
              <p>{connectionsError.message}</p>
              <Button
                variant="outline"
                size="sm"
                className="mt-3"
                disabled={connectionsQuery.isFetching}
                onClick={() => void connectionsQuery.refetch()}
              >
                {t('opsAds.retry')}
              </Button>
            </AlertDescription>
          </Alert>
        ) : connections.length === 0 ? (
          <EmptyState
            title={t('opsAds.connections.emptyTitle')}
            description={t('opsAds.connections.emptyDescription')}
            action={
              <a href="#/ops/stores" className="text-sm font-medium underline underline-offset-4">
                {t('opsAds.connections.goToStores')}
              </a>
            }
          />
        ) : (
          <SelectField
            id="ops-ads-connection"
            label={t('opsAds.connections.label')}
            className="max-w-md"
            value={activeConnectionId}
            options={connections.map((connection) => ({
              value: connection.id,
              label: connectionLabel(connection),
            }))}
            onValueChange={setSelectedConnectionId}
          />
        )}
      </section>

      {connectionsLoaded && connections.length > 0 && !adsSupported ? (
        <Alert>
          <CircleAlert />
          <AlertTitle>{t('opsAds.unsupported.title')}</AlertTitle>
          <AlertDescription>{t('opsAds.unsupported.description')}</AlertDescription>
        </Alert>
      ) : null}

      {connectionsLoaded && connections.length > 0 && adsSupported ? (
        <section aria-labelledby="ops-ads-metrics-heading" className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-col gap-1">
              <h2 id="ops-ads-metrics-heading" className="text-lg font-semibold">
                {t('opsAds.metrics.title')}
              </h2>
              <p className="text-sm text-muted-foreground">{t('opsAds.metrics.description')}</p>
            </div>
            <Button
              variant="outline"
              size="sm"
              disabled={metricsQuery.isFetching}
              onClick={() => void metricsQuery.refetch()}
            >
              {t('opsAds.metrics.refresh')}
            </Button>
          </div>

          <div className="flex flex-col gap-3 rounded-lg border border-border p-4">
            <div className="flex flex-col gap-1">
              <h3 className="text-sm font-semibold">{t('opsAds.filters.title')}</h3>
              <p className="text-xs text-muted-foreground">{t('opsAds.filters.description')}</p>
            </div>
            <div className="grid max-w-xl gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="ops-ads-from">{t('opsAds.filters.from')}</Label>
                <Input
                  id="ops-ads-from"
                  type="date"
                  value={fromDate}
                  onChange={(event) => setFromDate(event.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="ops-ads-to">{t('opsAds.filters.to')}</Label>
                <Input
                  id="ops-ads-to"
                  type="date"
                  value={toDate}
                  onChange={(event) => setToDate(event.target.value)}
                />
              </div>
            </div>
          </div>

          {metricsQuery.isLoading && metricsQuery.data === undefined ? (
            <LoadingState label={t('opsAds.metrics.loading')} rows={3} />
          ) : metricsError !== null ? (
            <Alert variant="destructive">
              <CircleAlert />
              <AlertTitle>{metricsError.code ?? t('opsAds.metrics.errorTitle')}</AlertTitle>
              <AlertDescription>
                <p>{metricsError.message}</p>
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-3"
                  disabled={metricsQuery.isFetching}
                  onClick={() => void metricsQuery.refetch()}
                >
                  {t('opsAds.metrics.retry')}
                </Button>
              </AlertDescription>
            </Alert>
          ) : metrics.length === 0 ? (
            <EmptyState
              title={t('opsAds.metrics.emptyTitle')}
              description={t('opsAds.metrics.emptyDescription')}
            />
          ) : (
            <>
              <dl
                aria-label={t('opsAds.summary.title')}
                className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6"
              >
                <div className="rounded-lg border border-border p-3">
                  <dt className="text-xs text-muted-foreground">
                    {t('opsAds.summary.impressions')}
                  </dt>
                  <dd className="text-lg font-semibold tabular-nums">
                    {formatCount(summary.impressions)}
                  </dd>
                </div>
                <div className="rounded-lg border border-border p-3">
                  <dt className="text-xs text-muted-foreground">{t('opsAds.summary.clicks')}</dt>
                  <dd className="text-lg font-semibold tabular-nums">
                    {formatCount(summary.clicks)}
                  </dd>
                </div>
                <div className="rounded-lg border border-border p-3">
                  <dt className="text-xs text-muted-foreground">{t('opsAds.summary.ctr')}</dt>
                  <dd className="text-lg font-semibold tabular-nums">{ctrText}</dd>
                </div>
                <div className="rounded-lg border border-border p-3">
                  <dt className="text-xs text-muted-foreground">{t('opsAds.summary.spend')}</dt>
                  <dd className="text-lg font-semibold tabular-nums">
                    {formatCurrencyTotals(summary.spend, noData)}
                  </dd>
                </div>
                <div className="rounded-lg border border-border p-3">
                  <dt className="text-xs text-muted-foreground">{t('opsAds.summary.revenue')}</dt>
                  <dd className="text-lg font-semibold tabular-nums">
                    {formatCurrencyTotals(summary.revenue, noData)}
                  </dd>
                </div>
                <div className="rounded-lg border border-border p-3">
                  <dt className="text-xs text-muted-foreground">{t('opsAds.summary.roi')}</dt>
                  <dd className="text-lg font-semibold tabular-nums">{roiText}</dd>
                </div>
              </dl>

              <Table aria-label={t('opsAds.metrics.title')}>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('opsAds.metrics.campaign')}</TableHead>
                    <TableHead>{t('opsAds.metrics.date')}</TableHead>
                    <TableHead className="text-right">{t('opsAds.metrics.impressions')}</TableHead>
                    <TableHead className="text-right">{t('opsAds.metrics.clicks')}</TableHead>
                    <TableHead className="text-right">{t('opsAds.metrics.spend')}</TableHead>
                    <TableHead className="text-right">{t('opsAds.metrics.revenue')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {metrics.map((metric, index) => (
                    <TableRow key={`${metric.campaignId}-${metric.date}-${index}`}>
                      <TableCell>{metric.campaignName}</TableCell>
                      <TableCell>{metric.date}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {formatCount(metric.impressions)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {formatCount(metric.clicks)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {formatMinor(metric.spendMinor, metric.currency)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {formatMinor(metric.revenueMinor, metric.currency)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
                <TableFooter>
                  <TableRow>
                    <TableCell colSpan={2}>{t('opsAds.summary.label')}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatCount(summary.impressions)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatCount(summary.clicks)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatCurrencyTotals(summary.spend, noData)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatCurrencyTotals(summary.revenue, noData)}
                    </TableCell>
                  </TableRow>
                </TableFooter>
              </Table>
            </>
          )}
        </section>
      ) : null}
    </PageShell>
  );
}
