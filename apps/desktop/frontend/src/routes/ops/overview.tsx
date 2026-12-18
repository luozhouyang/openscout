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
import { useT } from '../../i18n';
import { OpsOrdersService, OpsProductsService, OpsStoresService } from '../../lib/bindings';

const LIST_LIMIT = { limit: 100 };

const OPEN_ORDER_STATUSES = new Set([
  'paid',
  'pending',
  'processing',
  'open',
  'unshipped',
  'pending_shipment',
  'awaiting_shipment',
]);

interface ConnectionSummary {
  id: string;
  platform?: string;
  shopName?: string;
  shopExternalId?: string;
  status?: string;
  lastError?: string | null;
}

interface ProductSummary {
  id: string;
}

interface OrderSummary {
  id: string;
  status?: string;
}

function isSyncAbnormal(connection: ConnectionSummary): boolean {
  if (typeof connection.lastError === 'string' && connection.lastError.trim() !== '') {
    return true;
  }
  const status = (connection.status ?? '').toLowerCase();
  return status.includes('error') || status.includes('failed');
}

function connectionLabel(connection: ConnectionSummary, fallback: string): string {
  const name = connection.shopName?.trim();
  if (name !== undefined && name !== '') {
    return name;
  }
  const externalId = connection.shopExternalId?.trim();
  if (externalId !== undefined && externalId !== '') {
    return externalId;
  }
  return connection.id === '' ? fallback : connection.id;
}

/**
 * Ops overview route. It reads the first page of connections, products and
 * orders for a real summary, never invents metrics for failed queries, and
 * points the user at the stores page when there is nothing to show yet.
 */
export function OpsOverviewPage() {
  const t = useT();
  const connectionsQuery = useBindingQuery(['ops', 'overview', 'connections', LIST_LIMIT], () =>
    OpsStoresService.ListConnections(LIST_LIMIT),
  );
  const productsQuery = useBindingQuery(['ops', 'overview', 'products', LIST_LIMIT], () =>
    OpsProductsService.ListProducts(LIST_LIMIT),
  );
  const ordersQuery = useBindingQuery(['ops', 'overview', 'orders', LIST_LIMIT], () =>
    OpsOrdersService.ListOrders(LIST_LIMIT),
  );

  const connections = (connectionsQuery.data?.connections ?? []) as ConnectionSummary[];
  const products = (productsQuery.data?.products ?? []) as ProductSummary[];
  const orders = (ordersQuery.data?.orders ?? []) as OrderSummary[];

  const errors: Error[] = [];
  if (connectionsQuery.error !== null && connectionsQuery.error !== undefined) {
    errors.push(connectionsQuery.error);
  }
  if (productsQuery.error !== null && productsQuery.error !== undefined) {
    errors.push(productsQuery.error);
  }
  if (ordersQuery.error !== null && ordersQuery.error !== undefined) {
    errors.push(ordersQuery.error);
  }
  const errorMessages = Array.from(
    new Set(errors.map((error) => redactFailureReason(error.message) ?? t('ops.common.error'))),
  );

  const isLoading = connectionsQuery.isLoading || productsQuery.isLoading || ordersQuery.isLoading;
  const allFailed = connectionsQuery.isError && productsQuery.isError && ordersQuery.isError;
  const hasNoData =
    !connectionsQuery.isError &&
    !productsQuery.isError &&
    !ordersQuery.isError &&
    connections.length === 0 &&
    products.length === 0 &&
    orders.length === 0;
  const showEmptyState = !isLoading && (allFailed || hasNoData);

  const openOrders = orders.filter((order) =>
    OPEN_ORDER_STATUSES.has((order.status ?? '').toLowerCase()),
  ).length;
  const abnormalConnections = connections.filter(isSyncAbnormal);

  const handleRetry = (): void => {
    void Promise.allSettled([
      connectionsQuery.refetch(),
      productsQuery.refetch(),
      ordersQuery.refetch(),
    ]);
  };

  const stats = [
    {
      key: 'connections',
      label: t('ops.overview.connections'),
      value: connectionsQuery.isError ? undefined : connections.length,
    },
    {
      key: 'products',
      label: t('ops.overview.products'),
      value: productsQuery.isError ? undefined : products.length,
    },
    {
      key: 'orders',
      label: t('ops.overview.orders'),
      value: ordersQuery.isError ? undefined : orders.length,
    },
    {
      key: 'openOrders',
      label: t('ops.overview.openOrders'),
      value: ordersQuery.isError ? undefined : openOrders,
    },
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

      {errorMessages.length > 0 ? (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('ops.common.error')}</AlertTitle>
          <AlertDescription>
            <ul className="space-y-1">
              {errorMessages.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
            <Button variant="outline" size="sm" className="mt-3" onClick={handleRetry}>
              {t('ops.common.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {isLoading ? (
        <div role="status" aria-live="polite" className="flex flex-col gap-4">
          <p className="text-sm text-muted-foreground">{t('ops.common.loading')}</p>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {Array.from({ length: 4 }, (_, index) => (
              <Skeleton key={index} className="h-24 w-full rounded-xl" />
            ))}
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          {showEmptyState ? (
            <EmptyState
              icon={Store}
              title={t('ops.common.empty')}
              description={t('ops.common.emptyDescription')}
              action={
                <a
                  className={buttonVariants({ variant: 'outline', size: 'sm' })}
                  href="#/ops/stores"
                >
                  {t('ops.overview.viewStores')}
                </a>
              }
            />
          ) : (
            <>
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                {stats.map((stat) => (
                  <Card key={stat.key}>
                    <CardHeader>
                      <CardTitle>{stat.label}</CardTitle>
                    </CardHeader>
                    <CardContent>
                      <p className="text-2xl font-semibold tracking-tight text-foreground">
                        {stat.value === undefined ? t('ops.overview.unavailable') : stat.value}
                      </p>
                    </CardContent>
                  </Card>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">{t('ops.overview.statsScopeNote')}</p>

              <Card>
                <CardHeader>
                  <CardTitle>{t('ops.overview.abnormalConnections')}</CardTitle>
                  <CardDescription>
                    {t('ops.overview.abnormalConnectionsDescription')}
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  {connectionsQuery.isError ? (
                    <p className="text-sm text-muted-foreground">{t('ops.overview.unavailable')}</p>
                  ) : abnormalConnections.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      {t('ops.overview.noAbnormalConnections')}
                    </p>
                  ) : (
                    <ul className="flex flex-col gap-3">
                      {abnormalConnections.map((connection) => {
                        const reason =
                          typeof connection.lastError === 'string'
                            ? redactFailureReason(connection.lastError)
                            : undefined;
                        return (
                          <li
                            key={connection.id}
                            className="flex flex-col gap-1 rounded-lg border border-border px-3 py-2"
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-medium text-foreground">
                                {connectionLabel(connection, t('ops.overview.connectionFallback'))}
                              </span>
                              {connection.platform ? (
                                <Badge variant="outline">{connection.platform}</Badge>
                              ) : null}
                              {connection.status ? (
                                <Badge variant="secondary">{connection.status}</Badge>
                              ) : null}
                            </div>
                            {reason !== undefined && reason !== '' ? (
                              <p className="text-sm text-muted-foreground">
                                <span className="font-medium">
                                  {t('ops.overview.syncErrorLabel')}:
                                </span>{' '}
                                {reason}
                              </p>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </CardContent>
              </Card>
            </>
          )}
        </div>
      )}
    </PageShell>
  );
}
