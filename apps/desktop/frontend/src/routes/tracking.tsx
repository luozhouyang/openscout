import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Button, buttonVariants } from '@openscout/ui/components/button';
import { Tabs, TabsList, TabsTrigger } from '@openscout/ui/components/tabs';
import { useEffect, useRef, useState } from 'react';

import { EmptyState } from '../components/empty-state';
import { LoadingState } from '../components/loading-state';
import { PageHeader } from '../components/page-header';
import { PageShell } from '../components/page-shell';
import { redactFailureReason } from '../components/task-diagnostics';
import { TrackingEmpty } from '../features/tracking/tracking-empty';
import { TrackingTable, trackingErrorKey } from '../features/tracking/tracking-table';
import { useBindingQuery } from '../hooks/use-binding-query';
import { TrackingService } from '../lib/bindings';
import type { TrackedProduct } from '@openscout/contracts';

import { useT } from '../i18n';

const PAGE_SIZE = 50;
const PAGE_SIZE_MAX = 200;

export function readTrackingStageFromHash(hash: string): 'watch' | 'pursue' {
  const query = hash.split('?')[1] ?? '';
  return new URLSearchParams(query).get('stage') === 'pursue' ? 'pursue' : 'watch';
}

function currentStage(): 'watch' | 'pursue' {
  if (typeof window === 'undefined') return 'watch';
  return readTrackingStageFromHash(window.location.hash);
}

/**
 * Tracked-product workspace: watch/pursue stages, latest observations and
 * explicit actions. All rows come from `tracking.list`; the page never
 * fabricates updated rows locally.
 */
interface RefreshState {
  productId: string;
  status: 'started' | 'waiting_for_browser' | 'failed';
  message?: string | undefined;
}

export function TrackingPage() {
  const t = useT();
  const [stage, setStage] = useState<'watch' | 'pursue'>(currentStage);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [refreshingId, setRefreshingId] = useState<string | undefined>(undefined);
  const refreshingRef = useRef<string | undefined>(undefined);
  const [refreshState, setRefreshState] = useState<RefreshState | undefined>(undefined);

  useEffect(() => {
    const onChange = () => {
      setStage(currentStage());
    };
    window.addEventListener('hashchange', onChange);
    return () => {
      window.removeEventListener('hashchange', onChange);
    };
  }, []);

  useEffect(() => {
    setLimit(PAGE_SIZE);
  }, [stage]);

  const listInput = { stage, limit, offset: 0 };
  const listQuery = useBindingQuery(
    ['tracking', 'list', listInput],
    () => TrackingService.ListTrackedProducts(listInput),
    {
      refetchInterval: (query) => {
        const data = query.state.data;
        return (data?.items ?? []).some((item) => item.tracking.lastRefreshStatus === 'running')
          ? 5000
          : false;
      },
    },
  );

  const changeStage = (next: 'watch' | 'pursue'): void => {
    setStage(next);
    window.location.hash = `#/tracking?stage=${next}`;
  };

  const refreshMessage = (message: string): string => {
    const key = trackingErrorKey(message);
    if (key !== undefined) return t(key);
    return redactFailureReason(message) ?? t('tracking.error.fallback');
  };

  const handleRefresh = (productId: string): void => {
    if (refreshingId === productId || refreshingRef.current === productId) return;
    refreshingRef.current = productId;
    setRefreshingId(productId);
    setRefreshState(undefined);
    void (async () => {
      try {
        const result = await TrackingService.Refresh({ productId });
        if (result.status === 'started') {
          setRefreshState({ productId, status: 'started', message: result.message });
        } else if (result.status === 'waiting_for_browser') {
          setRefreshState({
            productId,
            status: 'waiting_for_browser',
            message: result.message ?? 'tracking_extension_disconnected',
          });
        } else {
          setRefreshState({
            productId,
            status: 'failed',
            message: result.message ?? 'tracking_refresh_start_failed',
          });
        }
      } catch (caught) {
        const raw = caught instanceof Error ? caught.message : undefined;
        setRefreshState({
          productId,
          status: 'failed',
          message: redactFailureReason(raw) ?? t('tracking.error.fallback'),
        });
      } finally {
        refreshingRef.current = undefined;
        setRefreshingId(undefined);
        void listQuery.refetch();
      }
    })();
  };

  const data = listQuery.data;
  const items = (data?.items ?? []) as unknown as readonly TrackedProduct[];
  const counts = data?.counts ?? { watch: 0, pursue: 0 };
  const total = data?.total ?? 0;

  return (
    <PageShell>
      <PageHeader title={t('tracking.page.title')} description={t('tracking.page.description')} />
      <Tabs value={stage} onValueChange={(value) => changeStage(value as 'watch' | 'pursue')}>
        <TabsList variant="line" aria-label={t('tracking.tabs.aria')}>
          <TabsTrigger value="watch" className="h-8">
            {t('tracking.tabs.watch')} ({counts.watch})
          </TabsTrigger>
          <TabsTrigger value="pursue" className="h-8">
            {t('tracking.tabs.pursue')} ({counts.pursue})
          </TabsTrigger>
        </TabsList>
      </Tabs>

      {refreshState === undefined ? null : refreshState.status === 'started' ? (
        <Alert>
          <AlertTitle>{t('tracking.refresh.started')}</AlertTitle>
          <AlertDescription>{t('tracking.refresh.startedDescription')}</AlertDescription>
        </Alert>
      ) : refreshState.status === 'waiting_for_browser' ? (
        <Alert>
          <AlertTitle>{t('tracking.refresh.waitingTitle')}</AlertTitle>
          <AlertDescription className="flex flex-col gap-1">
            <span>{refreshMessage(refreshState.message ?? 'tracking_extension_disconnected')}</span>
            <a className="underline underline-offset-3" href="#/settings/extension">
              {t('tracking.refresh.extensionSettingsLink')}
            </a>
          </AlertDescription>
        </Alert>
      ) : (
        <Alert variant="destructive">
          <AlertTitle>{t('tracking.refresh.failedTitle')}</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-2">
            <span>{refreshMessage(refreshState.message ?? 'tracking_refresh_start_failed')}</span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => {
                handleRefresh(refreshState.productId);
              }}
            >
              {t('tracking.refresh.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {listQuery.isLoading && data === undefined ? (
        <LoadingState label={t('tracking.loading')} rows={4} />
      ) : listQuery.error !== null ? (
        <EmptyState
          title={t('tracking.error.title')}
          description={redactFailureReason(listQuery.error.message) ?? t('tracking.error.fallback')}
          action={
            <button
              type="button"
              className={buttonVariants({ variant: 'outline', size: 'sm' })}
              onClick={() => {
                void listQuery.refetch();
              }}
            >
              {t('tracking.error.retry')}
            </button>
          }
        />
      ) : data === undefined ? (
        <LoadingState label={t('tracking.loading')} rows={4} />
      ) : items.length === 0 ? (
        <TrackingEmpty
          title={
            counts.watch === 0 && counts.pursue === 0
              ? t('tracking.empty.title')
              : stage === 'watch'
                ? t('tracking.empty.watchTitle')
                : t('tracking.empty.pursueTitle')
          }
          description={
            counts.watch === 0 && counts.pursue === 0
              ? t('tracking.empty.description')
              : t('tracking.empty.stageDescription')
          }
          action={
            <a className={buttonVariants({ variant: 'outline', size: 'sm' })} href="#/products">
              {t('tracking.empty.pickFromProducts')}
            </a>
          }
        />
      ) : (
        <TrackingTable
          items={items}
          total={total}
          limit={limit}
          onLoadMore={() => {
            setLimit((value) => Math.min(PAGE_SIZE_MAX, value + PAGE_SIZE));
          }}
          onChanged={() => {
            void listQuery.refetch();
          }}
          onRefresh={handleRefresh}
          refreshingId={refreshingId}
        />
      )}

      <section className="rounded-lg border border-border p-3 text-xs leading-6 text-muted-foreground">
        <p className="font-medium text-foreground">{t('tracking.notice.title')}</p>
        <p>{t('tracking.notice.description')}</p>
      </section>
    </PageShell>
  );
}
