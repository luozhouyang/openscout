import type {} from '../../../bindings/github.com/wailsapp/wails/v3/internal/eventdata.js';
import type { ResearchTask, SocialCaptureRunSummary, TaskStatus } from '@openscout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Badge } from '@openscout/ui/components/badge';
import { Button } from '@openscout/ui/components/button';
import { Checkbox } from '@openscout/ui/components/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@openscout/ui/components/dialog';
import { Progress } from '@openscout/ui/components/progress';
import { Separator } from '@openscout/ui/components/separator';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@openscout/ui/components/table';
import { cn } from '@openscout/ui/lib/utils';
import {
  CircleAlert,
  Eye,
  ListChecks,
  LoaderCircle,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Trash2,
  X,
} from 'lucide-react';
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

const ACTION_ICONS: Record<TaskAction, typeof Play> = {
  start: Play,
  pause: Pause,
  resume: Play,
  cancel: X,
  retry: RotateCw,
  rerun: RotateCcw,
  continue: Play,
};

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
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | undefined>(undefined);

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
  const selectedRows = visible.filter((row) => selectedKeys.has(row.key));
  const selectedCount = selectedRows.length;
  const someSelected = selectedCount > 0;
  const allSelected = visible.length > 0 && visible.every((row) => selectedKeys.has(row.key));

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

  const toggleRow = (key: string): void => {
    setSelectedKeys((current) => {
      const next = new Set(current);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const toggleAll = (checked: boolean | 'indeterminate'): void => {
    setSelectedKeys((current) => {
      const next = new Set(current);
      if (checked === true) {
        visible.forEach((row) => {
          next.add(row.key);
        });
      } else {
        visible.forEach((row) => {
          next.delete(row.key);
        });
      }
      return next;
    });
  };

  const deleteRequested = async (): Promise<void> => {
    if (selectedRows.length === 0) {
      return;
    }
    const taskIds = selectedRows.filter((row) => row.kind === 'marketplace').map(rowId);
    const runIds = selectedRows.filter((row) => row.kind === 'social').map(rowId);
    setDeleting(true);
    setDeleteError(undefined);
    try {
      await Promise.all([
        taskIds.length === 0 ? Promise.resolve() : ResearchService.DeleteTasks({ ids: taskIds }),
        runIds.length === 0 ? Promise.resolve() : SocialService.DeleteCaptures({ ids: runIds }),
      ]);
      if (detailTaskId !== undefined && taskIds.includes(detailTaskId)) {
        setDetailTaskId(undefined);
      }
      setSelectedKeys(new Set());
    } catch (error) {
      setDeleteError(describeCaptureError(error, t('collection.tasks.delete.errorFallback')));
    } finally {
      setDeleting(false);
      setDeleteOpen(false);
      void refetchTasks();
      void refetchRuns();
    }
  };

  const deleteDescription =
    selectedRows.length === 1 && selectedRows[0] !== undefined
      ? t('collection.tasks.delete.descriptionOne', {
          name: selectedRows[0].target || rowId(selectedRows[0]),
        })
      : t('collection.tasks.delete.descriptionMany', { count: selectedCount });

  return (
    <section
      id="collection-tasks"
      aria-labelledby="collection-table-heading"
      className="flex flex-col gap-3"
    >
      <h2 id="collection-table-heading" className="sr-only">
        {t('collection.tasks.title')}
      </h2>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1">
          {FILTERS.map((candidate) => (
            <Button
              key={candidate}
              type="button"
              size="sm"
              variant={filter === candidate ? 'default' : 'outline'}
              aria-pressed={filter === candidate}
              onClick={() => {
                setFilter(candidate);
                setSelectedKeys(new Set());
              }}
            >
              {t(FILTER_LABEL_KEYS[candidate])} ({counts[candidate]})
            </Button>
          ))}
        </div>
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

      {actionError === undefined ? null : (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('collection.tasks.actionErrorTitle')}</AlertTitle>
          <AlertDescription>{actionError}</AlertDescription>
        </Alert>
      )}

      {deleteError === undefined ? null : (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('collection.tasks.delete.errorTitle')}</AlertTitle>
          <AlertDescription>{deleteError}</AlertDescription>
        </Alert>
      )}

      {someSelected ? (
        <div
          role="toolbar"
          aria-label={t('collection.tasks.selection.toolbar')}
          className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2"
        >
          <span className="text-xs font-medium text-foreground">
            {t('collection.tasks.selection.count', { count: selectedCount })}
          </span>
          <Separator orientation="vertical" className="mx-0.5 h-4 self-center" />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={deleting}
            onClick={() => setSelectedKeys(new Set())}
          >
            {t('collection.tasks.selection.clear')}
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            className="ml-auto"
            disabled={deleting}
            onClick={() => setDeleteOpen(true)}
          >
            <Trash2 data-icon="inline-start" aria-hidden="true" />
            {deleting
              ? t('collection.tasks.selection.deleting')
              : t('collection.tasks.selection.deleteSelected')}
          </Button>
        </div>
      ) : null}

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
          <div className="overflow-x-auto rounded-lg border border-border">
            <Table aria-label={t('collection.tasks.table.label')} className="min-w-[56rem]">
              <TableHeader>
                <TableRow>
                  <TableHead className="w-8">
                    <Checkbox
                      aria-label={t('collection.tasks.selection.selectAll')}
                      checked={allSelected}
                      indeterminate={!allSelected && someSelected}
                      onCheckedChange={toggleAll}
                    />
                  </TableHead>
                  <TableHead className="w-24">{t('collection.tasks.column.source')}</TableHead>
                  <TableHead>{t('collection.tasks.column.target')}</TableHead>
                  <TableHead className="w-40">{t('collection.tasks.column.progress')}</TableHead>
                  <TableHead className="w-28">{t('collection.tasks.column.status')}</TableHead>
                  <TableHead className="w-36">{t('collection.tasks.column.createdAt')}</TableHead>
                  <TableHead className="w-40 text-right">
                    {t('collection.tasks.column.actions')}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visible.map((row) => {
                  const selected = selectedKeys.has(row.key);
                  return (
                    <TableRow
                      key={row.key}
                      data-state={selected ? 'selected' : undefined}
                      className={cn(row.key === highlightKey && 'bg-muted/60')}
                    >
                      <TableCell>
                        <Checkbox
                          aria-label={t('collection.tasks.selection.selectRow', {
                            name: row.target || rowId(row),
                          })}
                          checked={selected}
                          onCheckedChange={() => toggleRow(row.key)}
                        />
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline">
                          {t(platformLabelKey({ family: row.kind, platform: row.platform }))}
                        </Badge>
                      </TableCell>
                      <TableCell className="max-w-[18rem]">
                        <div className="truncate text-sm font-medium" title={row.target}>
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
                      </TableCell>
                      <TableCell>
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
                              className="w-20"
                              aria-label={t('collection.tasks.progress', {
                                percent: Math.round(row.progress * 100),
                              })}
                            />
                            <span className="text-xs text-muted-foreground">
                              {Math.round(row.progress * 100)}%
                            </span>
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap items-center gap-1">
                          <Badge variant={TONE_VARIANTS[statusTone(row.status)]}>
                            {t(`collection.status.${row.status}`)}
                          </Badge>
                          {row.attention === 0 ? null : (
                            <Badge
                              variant="outline"
                              aria-label={t('collection.tasks.attention', {
                                count: row.attention,
                              })}
                            >
                              ⚠ {row.attention}
                            </Badge>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="text-xs whitespace-nowrap text-muted-foreground">
                        {formatCollectionDate(row.createdAt) ?? row.createdAt}
                      </TableCell>
                      <TableCell className="w-40">
                        <div className="flex flex-nowrap items-center justify-end gap-1">
                          {row.kind === 'marketplace' ? (
                            <>
                              <Button
                                type="button"
                                size="icon-sm"
                                variant="ghost"
                                title={t('collection.tasks.details')}
                                aria-label={`${t('collection.tasks.details')} ${rowId(row)}`}
                                onClick={() => setDetailTaskId(rowId(row))}
                              >
                                <Eye aria-hidden="true" />
                              </Button>
                              {marketplaceActions(row.status as TaskStatus).map((action) => {
                                const pending =
                                  pendingAction?.key === row.key && pendingAction.action === action;
                                const Icon = pending ? LoaderCircle : ACTION_ICONS[action];
                                return (
                                  <Button
                                    key={action}
                                    type="button"
                                    size="icon-sm"
                                    variant={action === 'cancel' ? 'destructive' : 'ghost'}
                                    disabled={pendingAction !== undefined}
                                    aria-busy={pending || undefined}
                                    title={
                                      pending
                                        ? t(ACTION_PENDING_KEYS[action])
                                        : t(ACTION_LABEL_KEYS[action])
                                    }
                                    aria-label={`${t(ACTION_LABEL_KEYS[action])} ${rowId(row)}`}
                                    onClick={() => {
                                      void handleMarketplaceAction(action, row);
                                    }}
                                  >
                                    <Icon
                                      aria-hidden="true"
                                      className={pending ? 'animate-spin' : undefined}
                                    />
                                  </Button>
                                );
                              })}
                            </>
                          ) : row.status === 'pending' || row.status === 'running' ? (
                            <Button
                              type="button"
                              size="icon-sm"
                              variant="destructive"
                              disabled={pendingAction !== undefined}
                              aria-busy={
                                (pendingAction?.key === row.key ? true : false) || undefined
                              }
                              title={
                                pendingAction?.key === row.key
                                  ? t('collection.tasks.cancelling')
                                  : t('collection.tasks.cancel')
                              }
                              aria-label={`${t('collection.tasks.cancel')} ${rowId(row)}`}
                              onClick={() => {
                                void handleCancelRun(rowId(row));
                              }}
                            >
                              {pendingAction?.key === row.key ? (
                                <LoaderCircle aria-hidden="true" className="animate-spin" />
                              ) : (
                                <X aria-hidden="true" />
                              )}
                            </Button>
                          ) : null}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
          {truncated ? (
            <p className="text-xs text-muted-foreground">{t('collection.tasks.truncated')}</p>
          ) : null}
        </>
      )}
      <Dialog
        open={deleteOpen}
        onOpenChange={(open) => {
          if (!deleting) setDeleteOpen(open);
        }}
      >
        <DialogContent showCloseButton={!deleting}>
          <DialogHeader>
            <DialogTitle>{t('collection.tasks.delete.title')}</DialogTitle>
            <DialogDescription>{deleteDescription}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={deleting}
              onClick={() => setDeleteOpen(false)}
            >
              {t('collection.tasks.delete.cancel')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deleting || selectedCount === 0}
              onClick={() => {
                void deleteRequested();
              }}
            >
              {deleting
                ? t('collection.tasks.selection.deleting')
                : t('collection.tasks.delete.confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <TaskDetailDrawer
        taskId={detailTaskId ?? null}
        onClose={() => {
          setDetailTaskId(undefined);
        }}
      />
    </section>
  );
}
