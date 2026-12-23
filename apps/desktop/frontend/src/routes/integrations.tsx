import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Badge } from '@openscout/ui/components/badge';
import { Button } from '@openscout/ui/components/button';
import { Input } from '@openscout/ui/components/input';
import { Label } from '@openscout/ui/components/label';
import { Skeleton } from '@openscout/ui/components/skeleton';
import type {
  IntegrationCatalog,
  IntegrationConnection,
  IntegrationProvider,
} from '@openscout/contracts';
import { Plug } from 'lucide-react';
import { useState } from 'react';

import { EmptyState } from '../components/empty-state';
import { PageHeader } from '../components/page-header';
import { PageShell } from '../components/page-shell';
import { ConnectionCard } from '../features/integrations/connection-card';
import { ConnectionFormDialog } from '../features/integrations/connection-form-dialog';
import {
  EMPTY_CATALOG_FILTERS,
  filterProviders,
  hasActiveFilters,
  providerConnectionCount,
  toggleFilterValue,
  type IntegrationFilters,
} from '../features/integrations/integration-filters';
import { ProviderCard } from '../features/integrations/provider-card';
import { useBindingQuery } from '../hooks/use-binding-query';
import { useT } from '../i18n';
import { IntegrationsService } from '../lib/bindings';
import { isBindingError } from '../lib/errors';

type Tab = 'installed' | 'catalog';
type DialogState = { provider: IntegrationProvider; connection?: IntegrationConnection };

function describeError(error: unknown, fallback: string): string {
  if (isBindingError(error)) return error.message === '' ? error.code : error.message;
  if (error instanceof Error && error.message !== '') return error.message;
  return fallback;
}

function Notice({ title, message }: { title: string; message: string }) {
  return (
    <Alert>
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  );
}

export function IntegrationsPage() {
  const t = useT();
  const [tab, setTab] = useState<Tab>('installed');
  const [filters, setFilters] = useState<IntegrationFilters>(EMPTY_CATALOG_FILTERS);
  const [dialog, setDialog] = useState<DialogState | undefined>(undefined);
  const [notice, setNotice] = useState<
    { kind: 'saved' | 'deleted' | 'error'; title: string; message: string } | undefined
  >(undefined);

  const catalogQuery = useBindingQuery(['integrations', 'catalog'], () =>
    IntegrationsService.ListIntegrationCatalog(),
  );
  const connectionsQuery = useBindingQuery(['integrations', 'connections'], () =>
    IntegrationsService.ListIntegrationConnections(),
  );
  const catalog = catalogQuery.data as IntegrationCatalog | undefined;
  const connections = (connectionsQuery.data ?? []) as IntegrationConnection[];
  const providers = catalog?.providers ?? [];
  const categories = catalog?.categories ?? [];
  const filteredProviders = filterProviders(providers, connections, filters);

  const refresh = async (): Promise<void> => {
    await Promise.all([catalogQuery.refetch(), connectionsQuery.refetch()]);
  };

  const providerFor = (providerId: string): IntegrationProvider | undefined =>
    providers.find((provider) => provider.id === providerId);

  const enabledCount = connections.filter((connection) => connection.enabled).length;

  if (catalogQuery.isLoading || connectionsQuery.isLoading) {
    return (
      <PageShell>
        <PageHeader title={t('integrations.title')} description={t('integrations.description')} />
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-32 w-full" />
      </PageShell>
    );
  }

  if (catalogQuery.error != null || connectionsQuery.error != null) {
    return (
      <PageShell>
        <PageHeader title={t('integrations.title')} description={t('integrations.description')} />
        <Alert variant="destructive">
          <AlertTitle>{t('integrations.error.title')}</AlertTitle>
          <AlertDescription>
            {describeError(
              catalogQuery.error ?? connectionsQuery.error,
              t('integrations.error.fallback'),
            )}
          </AlertDescription>
          <div className="mt-2">
            <Button type="button" size="sm" variant="outline" onClick={() => void refresh()}>
              {t('integrations.error.retry')}
            </Button>
          </div>
        </Alert>
      </PageShell>
    );
  }

  return (
    <PageShell>
      <PageHeader title={t('integrations.title')} description={t('integrations.description')} />
      <div className="flex flex-wrap gap-2 text-sm text-muted-foreground">
        <Badge variant="outline">
          {t('integrations.stats.connections', { count: connections.length })}
        </Badge>
        <Badge variant="outline">
          {t('integrations.stats.providers', { count: providers.length })}
        </Badge>
        <Badge variant="outline">{t('integrations.stats.enabled', { count: enabledCount })}</Badge>
      </div>
      {notice === undefined ? null : <Notice title={notice.title} message={notice.message} />}
      <div role="tablist" aria-label={t('integrations.title')} className="flex gap-2">
        <Button
          type="button"
          role="tab"
          aria-selected={tab === 'installed'}
          variant={tab === 'installed' ? 'default' : 'outline'}
          onClick={() => setTab('installed')}
        >
          {t('integrations.tabs.installed')}
        </Button>
        <Button
          type="button"
          role="tab"
          aria-selected={tab === 'catalog'}
          variant={tab === 'catalog' ? 'default' : 'outline'}
          onClick={() => setTab('catalog')}
        >
          {t('integrations.tabs.catalog')}
        </Button>
      </div>

      {tab === 'installed' ? (
        connections.length === 0 ? (
          <EmptyState
            icon={Plug}
            title={t('integrations.installed.empty.title')}
            description={t('integrations.installed.empty.description')}
            action={
              <Button type="button" onClick={() => setTab('catalog')}>
                {t('integrations.installed.empty.action')}
              </Button>
            }
          />
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {connections.map((connection) => (
              <ConnectionCard
                key={connection.id}
                connection={connection}
                provider={providerFor(connection.providerId)}
                onEdit={() => {
                  const provider = providerFor(connection.providerId);
                  if (provider !== undefined) setDialog({ provider, connection });
                }}
                onChanged={refresh}
                onDeleted={async (label) => {
                  await refresh();
                  setNotice({
                    kind: 'deleted',
                    title: t('integrations.notice.connectionDeletedTitle'),
                    message: t('integrations.notice.connectionDeleted', { name: label }),
                  });
                }}
              />
            ))}
          </div>
        )
      ) : (
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="integration-search">{t('integrations.catalog.search.label')}</Label>
            <Input
              id="integration-search"
              value={filters.search}
              placeholder={t('integrations.catalog.search.placeholder')}
              onChange={(event) =>
                setFilters((current) => ({ ...current, search: event.target.value }))
              }
            />
          </div>
          <div className="flex flex-col gap-2">
            <p className="text-xs font-medium text-muted-foreground">
              {t('integrations.catalog.filter.categories')}
            </p>
            <div className="flex flex-wrap gap-2">
              {categories.map((category) => {
                const active = filters.categories.includes(category);
                return (
                  <Button
                    key={category}
                    type="button"
                    size="sm"
                    variant={active ? 'default' : 'outline'}
                    aria-pressed={active}
                    onClick={() =>
                      setFilters((current) => ({
                        ...current,
                        categories: toggleFilterValue(current.categories, category),
                      }))
                    }
                  >
                    {t(`integrations.category.${category}`)}
                  </Button>
                );
              })}
            </div>
          </div>
          <div className="flex flex-col gap-2">
            <p className="text-xs font-medium text-muted-foreground">
              {t('integrations.catalog.filter.pricing')}
            </p>
            <div className="flex flex-wrap gap-2">
              {(['free', 'freemium', 'paid'] as const).map((model) => {
                const active = filters.pricingModels.includes(model);
                return (
                  <Button
                    key={model}
                    type="button"
                    size="sm"
                    variant={active ? 'default' : 'outline'}
                    aria-pressed={active}
                    onClick={() =>
                      setFilters((current) => ({
                        ...current,
                        pricingModels: toggleFilterValue(current.pricingModels, model),
                      }))
                    }
                  >
                    {t(`integrations.pricing.${model}`)}
                  </Button>
                );
              })}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant={filters.connectionStatus === 'all' ? 'default' : 'outline'}
              aria-pressed={filters.connectionStatus === 'all'}
              onClick={() => setFilters((current) => ({ ...current, connectionStatus: 'all' }))}
            >
              {t('integrations.status.all')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant={filters.connectionStatus === 'connected' ? 'default' : 'outline'}
              aria-pressed={filters.connectionStatus === 'connected'}
              onClick={() =>
                setFilters((current) => ({ ...current, connectionStatus: 'connected' }))
              }
            >
              {t('integrations.status.connected')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant={filters.connectionStatus === 'disconnected' ? 'default' : 'outline'}
              aria-pressed={filters.connectionStatus === 'disconnected'}
              onClick={() =>
                setFilters((current) => ({ ...current, connectionStatus: 'disconnected' }))
              }
            >
              {t('integrations.status.disconnected')}
            </Button>
            {hasActiveFilters(filters) ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setFilters(EMPTY_CATALOG_FILTERS)}
              >
                {t('integrations.catalog.filter.clear')}
              </Button>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">
            {t('integrations.catalog.results', { count: filteredProviders.length })}
          </p>
          {filteredProviders.length === 0 ? (
            <EmptyState
              title={t('integrations.catalog.empty.title')}
              description={t('integrations.catalog.empty.description')}
            />
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              {filteredProviders.map((provider) => {
                const connectedCount = providerConnectionCount(provider.id, connections);
                return (
                  <ProviderCard
                    key={provider.id}
                    provider={provider}
                    connectedCount={connectedCount}
                    onManage={() => {
                      const existing = connections.find(
                        (connection) => connection.providerId === provider.id,
                      );
                      if (connectedCount > 0 && existing !== undefined) {
                        setDialog({ provider, connection: existing });
                        setTab('installed');
                      } else {
                        setDialog({ provider });
                      }
                    }}
                  />
                );
              })}
            </div>
          )}
        </div>
      )}

      {dialog === undefined ? null : (
        <ConnectionFormDialog
          key={`${dialog.provider.id}:${dialog.connection?.id ?? 'new'}`}
          provider={dialog.provider}
          connection={dialog.connection}
          open
          onOpenChange={(open) => {
            if (!open) setDialog(undefined);
          }}
          onSaved={async (label) => {
            await refresh();
            setNotice({
              kind: 'saved',
              title: t('integrations.notice.connectionSavedTitle'),
              message: t('integrations.notice.connectionSaved', { name: label }),
            });
          }}
        />
      )}
    </PageShell>
  );
}
