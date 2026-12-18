import type {
  OpsAdMetric,
  OpsConnection,
} from '../../../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/models';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Button } from '@openscout/ui/components/button';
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
import { OpsAdsService, OpsStoresService } from '../../../lib/bindings';
import { formatMinor } from '../shared/format';

type Translator = ReturnType<typeof useT>;

interface ErrorInfo {
  code?: string;
  message: string;
}

interface CurrencyTotal {
  currency: string;
  minor: number;
}

function errorInfo(error: unknown, t: Translator, fallbackKey: string): ErrorInfo {
  const fallback = t(fallbackKey);
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === 'object' && error !== null && 'message' in error
        ? (error as { message?: unknown }).message
        : undefined;
  const redacted = typeof raw === 'string' ? redactFailureReason(raw) : undefined;
  const message = redacted !== undefined && redacted !== '' ? redacted : fallback;
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? (error as { code?: unknown }).code
      : undefined;
  return {
    ...(typeof code === 'string' && code.length > 0 ? { code } : {}),
    message,
  };
}

export function formatMinorAmount(
  minor: number | null | undefined,
  currency: string | null | undefined,
): string {
  return formatMinor(minor, currency);
}

function toCurrencyTotals(totals: Map<string, number>): CurrencyTotal[] {
  return [...totals.entries()]
    .map(([currency, minor]) => ({ currency, minor }))
    .sort((left, right) => left.currency.localeCompare(right.currency));
}

export function summarizeAdsMetrics(metrics: readonly OpsAdMetric[]): {
  impressions: number;
  clicks: number;
  ctrPercent: number;
  spend: CurrencyTotal[];
  revenue: CurrencyTotal[];
  currencies: string[];
} {
  let impressions = 0;
  let clicks = 0;
  const spend = new Map<string, number>();
  const revenue = new Map<string, number>();

  for (const metric of metrics) {
    impressions += metric.impressions ?? 0;
    clicks += metric.clicks ?? 0;
    const currency = (metric.currency ?? '').trim();
    spend.set(currency, (spend.get(currency) ?? 0) + (metric.spendMinor ?? 0));
    revenue.set(currency, (revenue.get(currency) ?? 0) + (metric.revenueMinor ?? 0));
  }

  return {
    impressions,
    clicks,
    ctrPercent: impressions > 0 ? (clicks / impressions) * 100 : 0,
    spend: toCurrencyTotals(spend),
    revenue: toCurrencyTotals(revenue),
    currencies: [
      ...new Set(metrics.map((metric) => (metric.currency ?? '').trim()).filter(Boolean)),
    ],
  };
}

function formatCurrencyTotals(totals: readonly CurrencyTotal[], fallback: string): string {
  if (totals.length === 0) {
    return fallback;
  }
  return totals.map((entry) => formatMinorAmount(entry.minor, entry.currency)).join(' · ');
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
 * Ops ads page: read-only daily metrics for a selected connection. Metrics are
 * loaded only when the connection declares the adsRead capability; otherwise
 * the page explains the missing capability and never fabricates data.
 */
export function AdsPage() {
  const t = useT();
  const [selectedConnectionId, setSelectedConnectionId] = useState('');

  const connectionsQuery = useBindingQuery(['ops', 'ads', 'connections', { limit: 100 }], () =>
    OpsStoresService.ListConnections({ limit: 100 }),
  );
  const connections = connectionsQuery.data?.connections ?? [];
  const activeConnectionId =
    selectedConnectionId !== '' && connections.some((c) => c.id === selectedConnectionId)
      ? selectedConnectionId
      : (connections[0]?.id ?? '');
  const activeConnection = connections.find((connection) => connection.id === activeConnectionId);
  const adsSupported =
    activeConnection !== undefined && activeConnection.capabilities?.adsRead === true;
  const canLoadMetrics = activeConnectionId !== '' && adsSupported;

  const metricsInput = { connectionId: activeConnectionId, limit: 100 };
  const metricsQuery = useBindingQuery(
    ['ops', 'ads', 'metrics', metricsInput],
    () => OpsAdsService.ListMetrics(metricsInput),
    { enabled: canLoadMetrics },
  );
  const metrics = metricsQuery.data?.metrics ?? [];
  const summary = summarizeAdsMetrics(metrics);

  const connectionError = errorInfo(connectionsQuery.error, t, 'opsAds.connections.errorFallback');
  const metricsError = errorInfo(metricsQuery.error, t, 'opsAds.metrics.errorFallback');

  const noData = t('opsAds.summary.noData');
  const ctrText = `${summary.ctrPercent.toFixed(2)}%`;

  return (
    <PageShell>
      <PageHeader title={t('opsAds.title')} description={t('opsAds.description')} />
      <p className="text-sm text-muted-foreground">{t('opsAds.readOnlyNote')}</p>

      <section aria-labelledby="ops-ads-connections-heading" className="flex flex-col gap-3">
        <h2 id="ops-ads-connections-heading" className="text-lg font-semibold">
          {t('opsAds.connections.title')}
        </h2>

        {connectionsQuery.isLoading && connectionsQuery.data === undefined ? (
          <LoadingState label={t('opsAds.connections.loading')} rows={1} />
        ) : connectionsQuery.error !== null && connectionsQuery.error !== undefined ? (
          <Alert variant="destructive">
            <CircleAlert />
            <AlertTitle>{connectionError.code ?? t('opsAds.connections.errorTitle')}</AlertTitle>
            <AlertDescription>
              <p>{connectionError.message}</p>
              <Button
                variant="outline"
                size="sm"
                className="mt-3"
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

      {connections.length > 0 && !adsSupported ? (
        <Alert>
          <CircleAlert />
          <AlertTitle>{t('opsAds.unsupported.title')}</AlertTitle>
          <AlertDescription>{t('opsAds.unsupported.description')}</AlertDescription>
        </Alert>
      ) : null}

      {connections.length > 0 && adsSupported ? (
        <section aria-labelledby="ops-ads-metrics-heading" className="flex flex-col gap-3">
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
              disabled={metricsQuery.isLoading}
              onClick={() => void metricsQuery.refetch()}
            >
              {t('opsAds.metrics.refresh')}
            </Button>
          </div>

          {metricsQuery.isLoading && metricsQuery.data === undefined ? (
            <LoadingState label={t('opsAds.metrics.loading')} rows={3} />
          ) : metricsQuery.error !== null && metricsQuery.error !== undefined ? (
            <Alert variant="destructive">
              <CircleAlert />
              <AlertTitle>{metricsError.code ?? t('opsAds.metrics.errorTitle')}</AlertTitle>
              <AlertDescription>
                <p>{metricsError.message}</p>
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-3"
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
                className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5"
              >
                <div className="rounded-lg border border-border p-3">
                  <dt className="text-xs text-muted-foreground">
                    {t('opsAds.summary.impressions')}
                  </dt>
                  <dd className="text-lg font-semibold tabular-nums">
                    {summary.impressions.toLocaleString()}
                  </dd>
                </div>
                <div className="rounded-lg border border-border p-3">
                  <dt className="text-xs text-muted-foreground">{t('opsAds.summary.clicks')}</dt>
                  <dd className="text-lg font-semibold tabular-nums">
                    {summary.clicks.toLocaleString()}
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
              </dl>

              <Table aria-label={t('opsAds.metrics.title')}>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('opsAds.metrics.campaign')}</TableHead>
                    <TableHead>{t('opsAds.metrics.date')}</TableHead>
                    <TableHead>{t('opsAds.metrics.impressions')}</TableHead>
                    <TableHead>{t('opsAds.metrics.clicks')}</TableHead>
                    <TableHead>{t('opsAds.metrics.spend')}</TableHead>
                    <TableHead>{t('opsAds.metrics.revenue')}</TableHead>
                    <TableHead>{t('opsAds.metrics.currency')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {metrics.map((metric, index) => (
                    <TableRow key={metric.id || `${metric.campaignId}-${metric.date}-${index}`}>
                      <TableCell className="font-medium">{metric.campaignName || noData}</TableCell>
                      <TableCell>{metric.date || noData}</TableCell>
                      <TableCell className="tabular-nums">
                        {(metric.impressions ?? 0).toLocaleString()}
                      </TableCell>
                      <TableCell className="tabular-nums">
                        {(metric.clicks ?? 0).toLocaleString()}
                      </TableCell>
                      <TableCell className="tabular-nums">
                        {formatMinorAmount(metric.spendMinor, metric.currency)}
                      </TableCell>
                      <TableCell className="tabular-nums">
                        {formatMinorAmount(metric.revenueMinor, metric.currency)}
                      </TableCell>
                      <TableCell>{metric.currency || noData}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
                <TableFooter>
                  <TableRow>
                    <TableCell colSpan={2}>{t('opsAds.summary.label')}</TableCell>
                    <TableCell className="tabular-nums">
                      {summary.impressions.toLocaleString()}
                    </TableCell>
                    <TableCell className="tabular-nums">
                      {summary.clicks.toLocaleString()}
                    </TableCell>
                    <TableCell className="tabular-nums">
                      {formatCurrencyTotals(summary.spend, noData)}
                    </TableCell>
                    <TableCell className="tabular-nums">
                      {formatCurrencyTotals(summary.revenue, noData)}
                    </TableCell>
                    <TableCell>{summary.currencies.join(', ') || noData}</TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell colSpan={2}>{t('opsAds.summary.ctr')}</TableCell>
                    <TableCell colSpan={5} className="tabular-nums">
                      {ctrText}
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
