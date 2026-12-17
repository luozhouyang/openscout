import type {} from '../../../bindings/github.com/wailsapp/wails/v3/internal/eventdata.js';
import type { ResearchTask, SocialCaptureRunSummary, TaskStatus } from '@openscout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Badge } from '@openscout/ui/components/badge';
import { Button } from '@openscout/ui/components/button';
import { Progress } from '@openscout/ui/components/progress';
import { cn } from '@openscout/ui/lib/utils';
import { CircleAlert, ListChecks } from 'lucide-react';
import { useEffect, useState } from 'react';

import { EmptyState } from '../../components/empty-state';
import { LoadingState } from '../../components/loading-state';
import { redactFailureReason } from '../../components/task-diagnostics';
import { useBindingQuery } from '../../hooks/use-binding-query';
import { useWailsEvent } from '../../hooks/use-wails-event';
import { useT } from '../../i18n';
import { ResearchService, SocialService } from '../../lib/bindings';

import { describeCaptureError } from '../social/capture-errors';
import { formatCollectionDate } from './format';
import {
  ACTION_LABEL_KEYS,
  ACTION_PENDING_KEYS,
  marketplaceActions,
  runTaskAction,
  type TaskAction,
} from './row-actions';
import {
  COLLECTION_ROW_LIMIT,
  countByFilter,
  matchesFilter,
  mergeRows,
  statusTone,
  type CollectionRow,
  type RowFilter,
} from './row-model';
import { platformLabelKey } from './source-catalog';
import { TaskDetailDrawer } from './task-detail-drawer';

const FILTERS: readonly RowFilter[] = ['all', 'running', 'marketplace', 'social'];

const FILTER_LABEL_KEYS: Record<RowFilter, string> = {
  all: 'collection.tasks.filter.all',
  running: 'collection.tasks.filter.running',
  marketplace: 'collection.tasks.filter.marketplace',
  social: 'collection.tasks.filter.social',
};

const TONE_VARIANTS = {
  neutral: 'outline',
  progress: 'default',
  attention: 'secondary',
  success: 'secondary',
  danger: 'destructive',
} as const;

/** `kind:id` → id, keeping any colons inside the id intact. */
function rowId(row: CollectionRow): string {
  return row.key.slice(row.kind.length + 1);
}

export interface CollectionTaskTableProps {
  /** Bumped after a successful start so both queries refresh. */
  refreshToken?: number;
  /** Row to flash after the composer starts a task, e.g. `social:run-1`. */
  highlightKey?: string | undefined;
}

/**
 * One table for both families. Each side keeps its own query and error, so a
 * failing social read never hides marketplace history.
 */
export function CollectionTaskTable({ refreshToken, highlightKey }: CollectionTaskTableProps) {
  const t = useT();
  const [filter, setFilter] = useState<RowFilter>('all');
  const [pendingAction, setPendingAction] = useState<
    { key: string; action: TaskAction } | undefined
  >(undefined);
  const [actionError, setActionError] = useState<string | undefined>(undefined);
  const [detailTaskId, setDetailTaskId] = useState<string | undefined>(undefined);

  const tasksInput = {
    limit: COLLECTION_ROW_LIMIT,
    collectionOnly: true,
  };
  const runsInput = { limit: COLLECTION_ROW_LIMIT };
  const tasks = useBindingQuery(['research', 'list', tasksInput], () =>
    ResearchService.List(tasksInput),
  );
  const runs = useBindingQuery(['social', 'listCaptures', runsInput], () =>
    SocialService.ListCaptures(runsInput),
  );

  const refetchTasks = tasks.refetch;
  const refetchRuns = runs.refetch;

  useWailsEvent('research.task.updated', () => {
    void refetchTasks();
  });
  useWailsEvent('social.capture.updated', () => {
    void refetchRuns();
  });

  useEffect(() => {
    if (refreshToken === undefined || refreshToken === 0) {
      return;
    }
    void refetchTasks();
    void refetchRuns();
  }, [refreshToken, refetchTasks, refetchRuns]);

  const merged = mergeRows(
    (tasks.data ?? []) as unknown as ResearchTask[],
    (runs.data?.runs ?? []) as unknown as SocialCaptureRunSummary[],
  );
  const rows = merged.rows;
  const truncated = merged.truncated || (runs.data?.truncated ?? false);
  const counts = countByFilter(rows);
  const visible = rows.filter((row) => matchesFilter(row, filter));

  const failures = [
    tasks.error === null || tasks.error === undefined
      ? undefined
      : describeCaptureError(tasks.error, t('collection.tasks.error.fallback')),
    runs.error === null || runs.error === undefined
      ? undefined
      : describeCaptureError(runs.error, t('collection.tasks.socialErrorFallback')),
  ];
  const tasksError = failures[0];
  const socialError = failures[1];
  const bothFailed = tasksError !== undefined && socialError !== undefined;
  const hasData = tasks.data !== undefined || runs.data !== undefined;

  const handleMarketplaceAction = async (action: TaskAction, row: CollectionRow): Promise<void> => {
    setActionError(undefined);
    setPendingAction({ key: row.key, action });
    try {
      await runTaskAction(action, rowId(row));
      await refetchTasks();
    } catch (error) {
      setActionError(describeCaptureError(error, t('collection.tasks.actionErrorFallback')));
    } finally {
      setPendingAction(undefined);
    }
  };

  const handleCancelRun = async (runId: string): Promise<void> => {
    setActionError(undefined);
    setPendingAction({ key: `social:${runId}`, action: 'cancel' });
    try {
      await SocialService.CancelCapture({ runId });
      await refetchRuns();
    } catch (error) {
      setActionError(describeCaptureError(error, t('collection.tasks.actionErrorFallback')));
    } finally {
      setPendingAction(undefined);
    }
  };

  return (
    <section
      id="collection-tasks"
      aria-labelledby="collection-table-heading"
      className="flex flex-col gap-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h2 id="collection-table-heading" className="text-lg font-semibold">
          {t('collection.tasks.title')}
        </h2>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            void refetchTasks();
            void refetchRuns();
          }}
        >
          {t('collection.tasks.refresh')}
        </Button>
      </div>

      <div className="flex flex-wrap gap-1">
        {FILTERS.map((candidate) => (
          <Button
            key={candidate}
            type="button"
            size="sm"
            variant={filter === candidate ? 'default' : 'outline'}
            aria-pressed={filter === candidate}
            onClick={() => setFilter(candidate)}
          >
            {t(FILTER_LABEL_KEYS[candidate])} ({counts[candidate]})
          </Button>
        ))}
      </div>

      {actionError === undefined ? null : (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('collection.tasks.actionErrorTitle')}</AlertTitle>
          <AlertDescription>{actionError}</AlertDescription>
        </Alert>
      )}

      {tasksError === undefined || bothFailed ? null : (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('collection.tasks.error.title')}</AlertTitle>
          <AlertDescription>{tasksError}</AlertDescription>
        </Alert>
      )}

      {socialError === undefined || bothFailed ? null : (
        <Alert>
          <CircleAlert />
          <AlertTitle>{t('collection.tasks.socialErrorTitle')}</AlertTitle>
          <AlertDescription>{socialError}</AlertDescription>
        </Alert>
      )}

      {bothFailed ? (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('collection.tasks.error.title')}</AlertTitle>
          <AlertDescription>{t('collection.tasks.error.fallback')}</AlertDescription>
        </Alert>
      ) : !hasData ? (
        <LoadingState label={t('collection.tasks.loading')} rows={4} />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={ListChecks}
          title={t('collection.tasks.empty.title')}
          description={t('collection.tasks.empty.description')}
        />
      ) : visible.length === 0 ? (
        <EmptyState
          title={t('collection.tasks.emptyFiltered')}
          action={
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setFilter('all');
              }}
            >
              {t('collection.tasks.filter.all')}
            </Button>
          }
        />
      ) : (
        <>
          <div className="hidden xl:grid xl:grid-cols-[7rem_minmax(0,1fr)_10rem_8rem_9rem_14rem] xl:items-center xl:gap-3 xl:px-2 xl:text-xs xl:font-medium xl:text-muted-foreground">
            <span>{t('collection.tasks.column.source')}</span>
            <span>{t('collection.tasks.column.target')}</span>
            <span>{t('collection.tasks.column.progress')}</span>
            <span>{t('collection.tasks.column.status')}</span>
            <span>{t('collection.tasks.column.createdAt')}</span>
            <span className="text-right">{t('collection.tasks.column.actions')}</span>
          </div>
          <ul className="flex flex-col gap-2">
            {visible.map((row) => (
              <li
                key={row.key}
                className={cn(
                  'grid grid-cols-2 items-center gap-2 rounded-lg border border-border p-3',
                  'xl:grid-cols-[7rem_minmax(0,1fr)_10rem_8rem_9rem_14rem] xl:gap-3 xl:p-2',
                  row.key === highlightKey && 'border-ring bg-muted/60',
                )}
              >
                <div className="flex min-w-0 items-center gap-1 xl:order-1">
                  <Badge variant="outline">
                    {t(platformLabelKey({ family: row.kind, platform: row.platform }))}
                  </Badge>
                </div>
                <div className="col-span-2 min-w-0 xl:order-2 xl:col-span-1">
                  <div className="truncate text-sm" title={row.target}>
                    {row.target}
                  </div>
                  {row.kind === 'marketplace' && row.lastFailure !== undefined ? (
                    <div
                      className="truncate text-xs text-destructive"
                      title={`${row.lastFailure.code}: ${redactFailureReason(row.lastFailure.message) ?? ''}`}
                    >
                      <span className="font-mono">{row.lastFailure.code}</span>
                      {redactFailureReason(row.lastFailure.message) === undefined
                        ? null
                        : ` · ${redactFailureReason(row.lastFailure.message)}`}
                    </div>
                  ) : null}
                  {row.kind === 'marketplace' &&
                  row.status === 'retry_scheduled' &&
                  row.nextAttemptAt !== undefined ? (
                    <div className="truncate text-xs text-muted-foreground">
                      {t('collection.tasks.nextRetry', {
                        date: formatCollectionDate(row.nextAttemptAt) ?? row.nextAttemptAt,
                      })}
                    </div>
                  ) : null}
                </div>
                <div className="col-span-2 xl:order-3 xl:col-span-1">
                  {row.progress === undefined ? (
                    <span className="text-xs text-muted-foreground">
                      {t('collection.tasks.counts', {
                        posts: row.counts?.posts ?? 0,
                        comments: row.counts?.comments ?? 0,
                      })}
                    </span>
                  ) : (
                    <div className="flex items-center gap-2">
                      <Progress
                        value={Math.round(row.progress * 100)}
                        max={100}
                        className="w-24"
                        aria-label={t('collection.tasks.progress', {
                          percent: Math.round(row.progress * 100),
                        })}
                      />
                      <span className="text-xs text-muted-foreground">
                        {Math.round(row.progress * 100)}%
                      </span>
                    </div>
                  )}
                </div>
                <div className="flex justify-end xl:order-4 xl:justify-start">
                  <div className="flex items-center gap-1">
                    <Badge variant={TONE_VARIANTS[statusTone(row.status)]}>
                      {t(`collection.status.${row.status}`)}
                    </Badge>
                    {row.attention === 0 ? null : (
                      <Badge
                        variant="outline"
                        aria-label={t('collection.tasks.attention', { count: row.attention })}
                      >
                        ⚠ {row.attention}
                      </Badge>
                    )}
                  </div>
                </div>
                <div className="text-xs text-muted-foreground xl:order-5">
                  {formatCollectionDate(row.createdAt) ?? row.createdAt}
                </div>
                <div className="xl:order-6">
                  <div className="flex flex-wrap justify-end gap-1">
                    {row.kind === 'marketplace' ? (
                      <>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          aria-label={`${t('collection.tasks.details')} ${rowId(row)}`}
                          onClick={() => setDetailTaskId(rowId(row))}
                        >
                          {t('collection.tasks.details')}
                        </Button>
                        {marketplaceActions(row.status as TaskStatus).map((action) => (
                          <Button
                            key={action}
                            type="button"
                            size="sm"
                            variant={action === 'cancel' ? 'destructive' : 'outline'}
                            disabled={pendingAction !== undefined}
                            aria-label={`${t(ACTION_LABEL_KEYS[action])} ${rowId(row)}`}
                            onClick={() => {
                              void handleMarketplaceAction(action, row);
                            }}
                          >
                            {pendingAction?.key === row.key && pendingAction.action === action
                              ? t(ACTION_PENDING_KEYS[action])
                              : t(ACTION_LABEL_KEYS[action])}
                          </Button>
                        ))}
                      </>
                    ) : row.status === 'pending' || row.status === 'running' ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        disabled={pendingAction !== undefined}
                        aria-label={`${t('collection.tasks.cancel')} ${rowId(row)}`}
                        onClick={() => {
                          void handleCancelRun(rowId(row));
                        }}
                      >
                        {pendingAction?.key === row.key
                          ? t('collection.tasks.cancelling')
                          : t('collection.tasks.cancel')}
                      </Button>
                    ) : null}
                  </div>
                </div>
              </li>
            ))}
          </ul>
          {truncated ? (
            <p className="text-xs text-muted-foreground">{t('collection.tasks.truncated')}</p>
          ) : null}
        </>
      )}
      <TaskDetailDrawer
        taskId={detailTaskId ?? null}
        onClose={() => {
          setDetailTaskId(undefined);
        }}
      />
    </section>
  );
}
