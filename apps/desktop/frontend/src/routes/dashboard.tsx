import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Badge } from '@openscout/ui/components/badge';
import { Button, buttonVariants } from '@openscout/ui/components/button';
import { Skeleton } from '@openscout/ui/components/skeleton';
import { Boxes, CircleAlert, Compass, Database, GitCompareArrows } from 'lucide-react';

import { PageHeader } from '../components/page-header';
import { PageShell } from '../components/page-shell';
import {
  DashboardActivity,
  DashboardKpis,
  type DashboardSummaryData,
} from '../features/dashboard/dashboard-summary';
import { ProductCards } from '../features/dashboard/product-cards';
import { useBindingQuery } from '../hooks/use-binding-query';
import { DashboardService } from '../lib/bindings';
import { useT } from '../i18n';

const NO_DATA_SUMMARY: DashboardSummaryData = { available: false };

function errorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message !== '') {
    return error.message;
  }
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message !== '') {
      return message;
    }
  }
  return fallback;
}

function LoadingDashboard() {
  const t = useT();
  return (
    <div role="status" aria-live="polite" className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">{t('common.dashboard.loading')}</p>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: 6 }, (_, index) => (
          <Skeleton key={index} className="h-40 w-full rounded-xl" />
        ))}
      </div>
    </div>
  );
}

/**
 * Dashboard route. It reads only `dashboard.getSummary`; when aggregation is
 * unavailable the page says so and renders empty sections instead of metrics.
 */
export function DashboardPage() {
  const t = useT();
  const { data, error, isLoading, refetch } = useBindingQuery(['dashboard', 'getSummary'], () =>
    DashboardService.GetSummary(),
  );

  const summary = (data as DashboardSummaryData | undefined) ?? NO_DATA_SUMMARY;
  const code = errorCode(error);
  const unavailable = error !== null && error !== undefined;

  return (
    <PageShell>
      <PageHeader
        title={t('common.dashboard.title')}
        description={t('common.dashboard.description')}
        actions={
          <>
            <a
              className={buttonVariants({ variant: 'default', size: 'sm' })}
              href="#/discovery/opportunities"
            >
              <Compass aria-hidden="true" />
              {t('common.dashboard.quick.discover')}
            </a>
            <a className={buttonVariants({ variant: 'outline', size: 'sm' })} href="#/products">
              <Boxes aria-hidden="true" />
              {t('common.dashboard.quick.library')}
            </a>
            <a className={buttonVariants({ variant: 'outline', size: 'sm' })} href="#/collection">
              <Database aria-hidden="true" />
              {t('common.dashboard.quick.collection')}
            </a>
            <a className={buttonVariants({ variant: 'outline', size: 'sm' })} href="#/compare">
              <GitCompareArrows aria-hidden="true" />
              {t('common.dashboard.quick.compare')}
            </a>
            {unavailable ? (
              <Badge variant="destructive">{code ?? t('common.dashboard.badge.unavailable')}</Badge>
            ) : summary.available ? null : (
              <Badge variant="outline">{t('common.dashboard.badge.noData')}</Badge>
            )}
          </>
        }
      />

      {unavailable ? (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>
            {code === 'NOT_IMPLEMENTED'
              ? t('common.dashboard.error.notImplemented')
              : t('common.dashboard.error.generic')}
          </AlertTitle>
          <AlertDescription>
            <p>{errorMessage(error, t('common.dashboard.error.fallback'))}</p>
            <Button
              variant="outline"
              size="sm"
              className="mt-3"
              onClick={() => {
                void refetch();
              }}
            >
              {t('common.dashboard.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {isLoading && data === undefined ? (
        <LoadingDashboard />
      ) : (
        <div className="flex flex-col gap-6">
          <DashboardKpis summary={summary} />
          <section aria-labelledby="dashboard-continue-title" className="flex flex-col gap-3">
            <div>
              <h2 id="dashboard-continue-title" className="text-base font-semibold text-foreground">
                {t('common.dashboard.continue.title')}
              </h2>
              <p className="text-sm text-muted-foreground">
                {t('common.dashboard.continue.description')}
              </p>
            </div>
            <ProductCards />
          </section>
          <DashboardActivity summary={summary} />
        </div>
      )}
    </PageShell>
  );
}
