import type {} from '../../../bindings/github.com/wailsapp/wails/v3/internal/eventdata.js';
import type { SocialCaptureRunStatus, SocialCaptureRunSummary } from '@openscout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Badge } from '@openscout/ui/components/badge';
import { Button } from '@openscout/ui/components/button';
import { CircleAlert, ListChecks } from 'lucide-react';
import { useEffect, useState } from 'react';

import { EmptyState } from '../../components/empty-state';
import { LoadingState } from '../../components/loading-state';
import { useBindingQuery } from '../../hooks/use-binding-query';
import { useWailsEvent } from '../../hooks/use-wails-event';
import { useT } from '../../i18n';
import { SocialService } from '../../lib/bindings';
import { describeCaptureError } from './capture-errors';
import { formatSocialDate } from './format';
import { useCancelCapture } from './use-social-capture';

/** Recent runs shown in the workspace panel. */
export const RUN_LIMIT = 20;

function statusVariant(status: SocialCaptureRunStatus): 'destructive' | 'secondary' | 'outline' {
  if (status === 'failed') {
    return 'destructive';
  }
  return status === 'completed' || status === 'partial' ? 'secondary' : 'outline';
}

function isCancellable(status: SocialCaptureRunStatus): boolean {
  return status === 'pending' || status === 'running';
}

export interface SocialRunListProps {
  /** Bumped after a successful start so the new run appears without waiting for a batch. */
  refreshToken?: number;
  limit?: number;
}

/**
 * Recent capture runs with live progress.
 *
 * Rows come only from `social.listCaptures`; the `social.capture.updated`
 * event refreshes the query, and the panel never derives counts from local
 * state. Cancellation is offered only while a run can still be stopped.
 */
export function SocialRunList({ refreshToken, limit = RUN_LIMIT }: SocialRunListProps) {
  const t = useT();
  const { cancel, cancellingRunId } = useCancelCapture();
  const [cancelError, setCancelError] = useState<string | undefined>(undefined);
  const input = { limit };
  const query = useBindingQuery(['social', 'listCaptures', input], () =>
    SocialService.ListCaptures(input),
  );
  const { refetch } = query;

  useWailsEvent('social.capture.updated', () => {
    void refetch();
  });

  useEffect(() => {
    if (refreshToken === undefined || refreshToken === 0) {
      return;
    }
    void refetch();
  }, [refreshToken, refetch]);

  const runs = (query.data?.runs ?? []) as unknown as SocialCaptureRunSummary[];
  const truncated = query.data?.truncated ?? false;
  const hasData = query.data !== undefined;
  const errorText =
    query.error === null || query.error === undefined
      ? undefined
      : describeCaptureError(query.error, t('social.runs.error.fallback'));

  const handleCancel = async (runId: string): Promise<void> => {
    setCancelError(undefined);
    try {
      await cancel(runId);
      await query.refetch();
    } catch (error) {
      setCancelError(describeCaptureError(error, t('social.runs.cancelErrorFallback')));
    }
  };

  return (
    <section aria-labelledby="social-runs-heading" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 id="social-runs-heading" className="text-lg font-semibold">
            {t('social.runs.title')}
          </h2>
          <p className="text-sm text-muted-foreground">{t('social.runs.description')}</p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            void query.refetch();
          }}
        >
          {t('social.runs.refresh')}
        </Button>
      </div>

      {truncated ? (
        <p className="text-xs text-muted-foreground">{t('social.runs.truncated')}</p>
      ) : null}

      {errorText !== undefined && hasData ? (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('social.runs.error.refreshTitle')}</AlertTitle>
          <AlertDescription>{errorText}</AlertDescription>
        </Alert>
      ) : null}

      {cancelError === undefined ? null : (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('social.runs.cancelErrorTitle')}</AlertTitle>
          <AlertDescription>{cancelError}</AlertDescription>
        </Alert>
      )}

      {query.isLoading && !hasData ? (
        <LoadingState label={t('social.runs.loading')} rows={2} />
      ) : errorText !== undefined && !hasData ? (
        <EmptyState
          icon={CircleAlert}
          title={t('social.runs.error.title')}
          description={errorText}
          action={
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                void query.refetch();
              }}
            >
              {t('social.runs.retry')}
            </Button>
          }
        />
      ) : runs.length === 0 ? (
        <EmptyState
          icon={ListChecks}
          title={t('social.runs.empty.title')}
          description={t('social.runs.empty.description')}
        />
      ) : (
        <ul className="flex flex-col gap-2">
          {runs.map((run) => {
            const createdAt = formatSocialDate(run.createdAt) ?? run.createdAt;
            const completedAt = formatSocialDate(run.completedAt);
            const cancellable = isCancellable(run.status);
            const cancelling = cancellingRunId === run.id;
            return (
              <li key={run.id} className="rounded-lg border border-border p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline">{t(`social.platform.${run.platformId}`)}</Badge>
                  <Badge variant={statusVariant(run.status)}>
                    {t(`social.runs.status.${run.status}`)}
                  </Badge>
                  <span className="text-xs text-muted-foreground">
                    {t(`social.runs.mode.${run.mode}`)}
                  </span>
                  <time className="text-xs text-muted-foreground" dateTime={run.createdAt}>
                    {t('social.runs.createdAt', { date: createdAt })}
                  </time>
                  {completedAt === undefined ? null : (
                    <time className="text-xs text-muted-foreground" dateTime={run.completedAt}>
                      {t('social.runs.completedAt', { date: completedAt })}
                    </time>
                  )}
                </div>

                <p className="mt-2 text-sm">
                  {t('social.runs.counts', {
                    posts: run.postCount,
                    comments: run.commentCount,
                  })}
                </p>

                <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  {run.query === undefined ? null : (
                    <span>{t('social.runs.query', { query: run.query })}</span>
                  )}
                  {run.subject === undefined ? null : (
                    <span>
                      {t('social.runs.subject', {
                        type: t(`social.form.subject.${run.subject.type}`),
                        id: run.subject.id,
                      })}
                    </span>
                  )}
                  {run.errorCount === 0 ? null : (
                    <span>{t('social.runs.errorCount', { count: run.errorCount })}</span>
                  )}
                </p>

                {run.errors.length === 0 ? null : (
                  <div className="mt-2">
                    <p className="text-xs font-medium text-destructive">
                      {t('social.runs.errors')}
                    </p>
                    <ul className="mt-1 space-y-1 text-xs text-muted-foreground">
                      {run.errors.map((error, index) => (
                        <li key={`${error.code}-${index}`} className="break-words">
                          <code className="font-mono text-foreground">{error.code}</code>{' '}
                          <span>{error.message}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {run.warnings.length === 0 ? null : (
                  <div className="mt-2">
                    <p className="text-xs font-medium text-muted-foreground">
                      {t('social.runs.warnings')}
                    </p>
                    <ul className="mt-1 list-disc space-y-1 pl-5 text-xs text-muted-foreground">
                      {run.warnings.map((warning, index) => (
                        <li key={`${index}-${warning}`} className="break-words">
                          {warning}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {cancellable ? (
                  <div className="mt-3">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={cancellingRunId !== undefined}
                      aria-label={t('social.runs.cancelRun', { id: run.id })}
                      onClick={() => {
                        void handleCancel(run.id);
                      }}
                    >
                      {cancelling ? t('social.runs.cancelling') : t('social.runs.cancel')}
                    </Button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
