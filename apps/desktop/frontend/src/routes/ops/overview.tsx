import type { OpsConnection } from '../../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/models';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Badge } from '@openscout/ui/components/badge';
import { Button, buttonVariants } from '@openscout/ui/components/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@openscout/ui/components/card';
import { Skeleton } from '@openscout/ui/components/skeleton';
import { CircleAlert, Store } from 'lucide-react';

import { EmptyState } from '../../components/empty-state';
import { PageHeader } from '../../components/page-header';
import { PageShell } from '../../components/page-shell';
import { redactFailureReason } from '../../components/task-diagnostics';
import { useBindingQuery } from '../../hooks/use-binding-query';
import { useT, type TranslateFunction } from '../../i18n';
import { fetchAllConnections } from '../../features/ops/shared/connections';

const QUICK_LINKS = [
  { key: 'linkStores', href: '#/ops/stores' },
  { key: 'linkProducts', href: '#/ops/products' },
  { key: 'linkOrders', href: '#/ops/orders' },
  { key: 'linkLogistics', href: '#/ops/logistics' },
  { key: 'linkAds', href: '#/ops/ads' },
] as const;

function connectionName(connection: OpsConnection, fallback: string): string {
  const shopName = connection.shopName?.trim();
  if (shopName !== undefined && shopName !== '') {
    return shopName;
  }
  const externalId = connection.shopExternalId?.trim();
  if (externalId !== undefined && externalId !== '') {
    return externalId;
  }
  const id = connection.id?.trim() ?? '';
  return id === '' ? fallback : id;
}

function statusValue(connection: OpsConnection): string {
  return (connection.status ?? '').trim().toLowerCase();
}

function statusLabel(status: string, t: TranslateFunction): string {
  if (status === 'connected') {
    return t('ops.overview.statusConnected');
  }
  if (status === 'error') {
    return t('ops.overview.statusError');
  }
  if (status === 'needs_reauth') {
    return t('ops.overview.statusNeedsReauth');
  }
  return status;
}

function statusVariant(status: string): 'secondary' | 'destructive' | 'outline' {
  if (status === 'connected') {
    return 'secondary';
  }
  if (status === 'error') {
    return 'destructive';
  }
  return 'outline';
}

function connectionTimestamp(connection: OpsConnection): string {
  return (connection.updatedAt || connection.createdAt || '').trim();
}

/**
 * Ops overview route. It only reads stored store connections and never fans
 * out product/order queries to fabricate counts: operational data is read
 * live from official platform APIs on each module page instead.
 */
export function OpsOverviewPage() {
  const t = useT();
  const connectionsQuery = useBindingQuery(['ops', 'overview', 'connections'], () =>
    fetchAllConnections(),
  );

  const connections: OpsConnection[] = connectionsQuery.data ?? [];
  const queryError =
    connectionsQuery.error === null || connectionsQuery.error === undefined
      ? undefined
      : (redactFailureReason(connectionsQuery.error.message) ?? t('ops.common.error'));

  const connectedCount = connections.filter(
    (connection) => statusValue(connection) === 'connected',
  ).length;
  const errorCount = connections.filter((connection) => statusValue(connection) === 'error').length;
  const needsReauthCount = connections.filter(
    (connection) => statusValue(connection) === 'needs_reauth',
  ).length;

  const recentConnections = [...connections]
    .sort((left, right) => connectionTimestamp(right).localeCompare(connectionTimestamp(left)))
    .slice(0, 5);

  const stats = [
    { key: 'total', label: t('ops.overview.connections'), value: connections.length },
    { key: 'connected', label: t('ops.overview.connected'), value: connectedCount },
    { key: 'error', label: t('ops.overview.errorConnections'), value: errorCount },
    { key: 'needsReauth', label: t('ops.overview.needsReauth'), value: needsReauthCount },
  ];

  return (
    <PageShell>
      <PageHeader
        title={t('ops.overview.title')}
        description={t('ops.overview.description')}
        actions={
          <a className={buttonVariants({ variant: 'outline', size: 'sm' })} href="#/ops/stores">
            {t('ops.overview.manageStores')}
          </a>
        }
      />

      <p className="text-sm text-muted-foreground">{t('ops.overview.liveApiNote')}</p>

      {connectionsQuery.isLoading ? (
        <div role="status" aria-live="polite" className="flex flex-col gap-4">
          <p className="text-sm text-muted-foreground">{t('ops.common.loading')}</p>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {Array.from({ length: 4 }, (_, index) => (
              <Skeleton key={index} className="h-24 w-full rounded-xl" />
            ))}
          </div>
        </div>
      ) : queryError !== undefined ? (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('ops.common.error')}</AlertTitle>
          <AlertDescription>
            <p>{queryError}</p>
            <Button
              variant="outline"
              size="sm"
              className="mt-2"
              onClick={() => void connectionsQuery.refetch()}
            >
              {t('ops.common.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : connections.length === 0 ? (
        <EmptyState
          icon={Store}
          title={t('ops.overview.emptyTitle')}
          description={t('ops.overview.emptyDescription')}
          action={
            <a className={buttonVariants({ variant: 'outline', size: 'sm' })} href="#/ops/stores">
              {t('ops.overview.viewStores')}
            </a>
          }
        />
      ) : (
        <div className="flex flex-col gap-4">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {stats.map((stat) => (
              <Card key={stat.key}>
                <CardHeader>
                  <CardTitle>{stat.label}</CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-2xl font-semibold tracking-tight text-foreground">
                    {stat.value}
                  </p>
                </CardContent>
              </Card>
            ))}
          </div>

          <Card>
            <CardHeader>
              <CardTitle>{t('ops.overview.recentConnections')}</CardTitle>
              <CardDescription>{t('ops.overview.recentConnectionsDescription')}</CardDescription>
            </CardHeader>
            <CardContent>
              {recentConnections.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {t('ops.overview.noRecentConnections')}
                </p>
              ) : (
                <ul className="flex flex-col gap-3">
                  {recentConnections.map((connection) => {
                    const name = connectionName(connection, t('ops.overview.connectionFallback'));
                    const status = statusValue(connection);
                    const lastError =
                      typeof connection.lastError === 'string'
                        ? redactFailureReason(connection.lastError)
                        : undefined;
                    const lastVerified = (connection.lastVerifiedAt ?? '').trim();
                    return (
                      <li
                        key={connection.id}
                        className="flex flex-col gap-1 rounded-lg border border-border px-3 py-2"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-medium text-foreground">{name}</span>
                          {(connection.platform ?? '').trim() !== '' ? (
                            <Badge variant="outline">{connection.platform}</Badge>
                          ) : null}
                          {status !== '' ? (
                            <Badge variant={statusVariant(status)}>{statusLabel(status, t)}</Badge>
                          ) : null}
                          {(connection.authMethod ?? '').trim() !== '' ? (
                            <span className="text-xs text-muted-foreground">
                              {connection.authMethod}
                            </span>
                          ) : null}
                        </div>
                        {lastVerified !== '' ? (
                          <p className="text-xs text-muted-foreground">
                            {t('ops.overview.lastVerifiedLabel')}: {lastVerified}
                          </p>
                        ) : null}
                        {lastError !== undefined && lastError !== '' ? (
                          <p className="text-sm text-muted-foreground">
                            <span className="font-medium">{t('ops.overview.lastErrorLabel')}:</span>{' '}
                            {lastError}
                          </p>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle>{t('ops.overview.quickLinks')}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap gap-2">
            {QUICK_LINKS.map((link) => (
              <a
                key={link.key}
                href={link.href}
                className={buttonVariants({ variant: 'outline', size: 'sm' })}
              >
                {t(`ops.overview.${link.key}`)}
              </a>
            ))}
          </div>
        </CardContent>
      </Card>
    </PageShell>
  );
}
