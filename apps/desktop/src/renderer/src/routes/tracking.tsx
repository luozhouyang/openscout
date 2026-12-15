import { buttonVariants } from '@product-scout/ui/components/button';
import { Tabs, TabsList, TabsTrigger } from '@product-scout/ui/components/tabs';
import { useEffect, useState } from 'react';

import { EmptyState } from '../components/empty-state';
import { LoadingState } from '../components/loading-state';
import { PageHeader } from '../components/page-header';
import { PageShell } from '../components/page-shell';
import { redactFailureReason } from '../components/task-diagnostics';
import { TrackingEmpty } from '../features/tracking/tracking-empty';
import { TrackingTable } from '../features/tracking/tracking-table';
import { useIpcQuery } from '../hooks/use-ipc-query';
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
export function TrackingPage() {
  const t = useT();
  const [stage, setStage] = useState<'watch' | 'pursue'>(currentStage);
  const [limit, setLimit] = useState(PAGE_SIZE);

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

  const listQuery = useIpcQuery(
    'tracking.list',
    { stage, limit, offset: 0 },
    {
      refetchInterval: (query) => {
        const data = query.state.data;
        return data?.items.some((item) => item.tracking.lastRefreshStatus === 'running')
          ? 5000
          : false;
      },
    },
  );

  const changeStage = (next: 'watch' | 'pursue'): void => {
    setStage(next);
    window.location.hash = `#/tracking?stage=${next}`;
  };

  const data = listQuery.data;
  const items = data?.items ?? [];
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

      {listQuery.isLoading && data === undefined ? (
        <LoadingState label={t('tracking.loading')} rows={4} />
      ) : listQuery.error !== null ? (
        <EmptyState
          title={t('tracking.error.title')}
          description={
            redactFailureReason(listQuery.error.message) ?? t('tracking.error.fallback')
          }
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
            <a
              className={buttonVariants({ variant: 'outline', size: 'sm' })}
              href="#/products"
            >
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
        />
      )}

      <section className="rounded-lg border border-border p-3 text-xs leading-6 text-muted-foreground">
        <p className="font-medium text-foreground">{t('tracking.notice.title')}</p>
        <p>{t('tracking.notice.description')}</p>
      </section>
    </PageShell>
  );
}
