import { apiClient } from '../../lib/api-client';
import type { ResearchReport, ResearchTaskDetail, ResearchTaskStep } from '@openscout/contracts';
import { Badge } from '@openscout/ui/components/badge';
import { Button } from '@openscout/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@openscout/ui/components/dialog';
import { cn } from '@openscout/ui/lib/utils';
import { useState } from 'react';

import { EmptyState } from '../../components/empty-state';
import { useApiQuery } from '../../hooks/use-api-query';
import { useT } from '../../i18n';

import { TaskMonitor, taskStatusLabel, type TaskMonitorStep } from './task-monitor';

export interface LegacyTasksDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function errorMessage(error: unknown, fallback: string): string {
  const message = (error as { message?: unknown } | null | undefined)?.message;
  return typeof message === 'string' && message.length > 0 ? message : fallback;
}

function formatCreatedAt(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function stepDurationMs(step: ResearchTaskStep): number | undefined {
  if (step.startedAt === undefined || step.completedAt === undefined) {
    return undefined;
  }
  const start = Date.parse(step.startedAt);
  const end = Date.parse(step.completedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    return undefined;
  }
  return Math.max(0, end - start);
}

/**
 * `research.get` returns the task row plus its step records. Tasks recorded
 * before steps existed carry none, so the monitor's honest empty state stands
 * in rather than inventing progress from the task's aggregate status.
 */
function readSteps(task: ResearchTaskDetail): readonly ResearchTaskStep[] | undefined {
  return task.steps;
}

function monitorStep(step: ResearchTaskStep): TaskMonitorStep {
  const durationMs = stepDurationMs(step);
  return {
    id: step.id,
    name: step.name,
    status: step.status,
    retryCount: step.retryCount,
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(step.error === undefined ? {} : { errorCode: step.error }),
  };
}

function monitorTask(task: ResearchTaskDetail) {
  const steps = readSteps(task);
  return {
    id: task.id,
    status: task.status,
    sources: task.platforms,
    ...(task.startedAt === undefined || task.completedAt === undefined
      ? {}
      : {
          durationMs: Math.max(0, Date.parse(task.completedAt) - Date.parse(task.startedAt)),
        }),
    ...(steps === undefined ? {} : { steps: steps.map(monitorStep) }),
  };
}

/**
 * Read-only list of the pre-agent collection tasks. It stays out of the
 * conversation rail: the dialog is the only entry point, and it never mutates
 * a task.
 */
export function LegacyTasksDialog({ open, onOpenChange }: LegacyTasksDialogProps) {
  const t = useT();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('research.legacy.title')}</DialogTitle>
          <DialogDescription>{t('research.legacy.description')}</DialogDescription>
        </DialogHeader>
        {open ? <LegacyTasksContent /> : null}
      </DialogContent>
    </Dialog>
  );
}

function LegacyTasksContent() {
  const t = useT();
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined);
  const [openFailed, setOpenFailed] = useState(false);
  const listQuery = useApiQuery('research.list', { limit: 20 });
  const detailQuery = useApiQuery(
    'research.get',
    { id: selectedId ?? '' },
    { enabled: selectedId !== undefined, retry: false },
  );
  const reportsQuery = useApiQuery(
    'reports.list',
    { limit: 5, ...(selectedId === undefined ? {} : { taskId: selectedId }) },
    { enabled: selectedId !== undefined, retry: false },
  );
  const tasks = listQuery.data ?? [];
  const reports = reportsQuery.data ?? [];

  const openReport = async (report: ResearchReport): Promise<void> => {
    setOpenFailed(false);
    try {
      await apiClient.reports.open({ reportId: report.id });
    } catch {
      setOpenFailed(true);
    }
  };

  return (
    <div className="grid min-h-64 gap-4 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]">
      <section className="flex flex-col gap-2" aria-label={t('research.legacy.title')}>
        {listQuery.isLoading ? (
          <p className="text-sm text-muted-foreground">{t('research.legacy.loading')}</p>
        ) : listQuery.error !== null ? (
          <EmptyState
            title={t('research.legacy.unavailable')}
            description={errorMessage(listQuery.error, t('research.rail.unavailable.fallback'))}
          />
        ) : tasks.length === 0 ? (
          <EmptyState
            title={t('research.legacy.empty.title')}
            description={t('research.legacy.empty.description')}
          />
        ) : (
          <ul className="flex max-h-80 flex-col gap-1 overflow-y-auto">
            {tasks.map((task) => (
              <li key={task.id}>
                <Button
                  type="button"
                  variant={task.id === selectedId ? 'secondary' : 'ghost'}
                  size="sm"
                  className={cn('h-auto w-full flex-col items-start gap-1 py-2 text-left')}
                  aria-pressed={task.id === selectedId}
                  onClick={() => {
                    setSelectedId(task.id);
                    setOpenFailed(false);
                  }}
                >
                  <span className="w-full truncate text-sm font-medium">{task.name}</span>
                  <span className="flex w-full items-center gap-1 text-xs text-muted-foreground">
                    <Badge variant="outline">{taskStatusLabel(task.status, t)}</Badge>
                    <span className="truncate">{formatCreatedAt(task.createdAt)}</span>
                  </span>
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="min-w-0" aria-label={t('research.legacy.select.title')}>
        {selectedId === undefined ? (
          <EmptyState
            title={t('research.legacy.select.title')}
            description={t('research.legacy.select.description')}
          />
        ) : detailQuery.isLoading ? (
          <p className="text-sm text-muted-foreground">{t('research.legacy.detail.loading')}</p>
        ) : detailQuery.error !== null || detailQuery.data === undefined ? (
          <EmptyState
            title={t('research.legacy.detail.unavailable')}
            description={t('research.legacy.goal', {
              goal: tasks.find((task) => task.id === selectedId)?.input.goal ?? selectedId,
            })}
          />
        ) : (
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1">
              <h3 className="truncate text-sm font-medium text-foreground">
                {detailQuery.data.name}
              </h3>
              <p className="text-xs text-muted-foreground">
                {t('research.legacy.goal', { goal: detailQuery.data.input.goal })}
              </p>
              <p className="text-xs text-muted-foreground">
                {t('research.legacy.createdAt', {
                  date: formatCreatedAt(detailQuery.data.createdAt),
                })}
              </p>
            </div>
            <TaskMonitor task={monitorTask(detailQuery.data)} />
            <section className="flex flex-col gap-2" aria-label={t('research.legacy.report.title')}>
              <h3 className="text-sm font-medium text-foreground">
                {t('research.legacy.report.title')}
              </h3>
              {reportsQuery.isLoading ? (
                <p className="text-sm text-muted-foreground">
                  {t('research.legacy.report.loading')}
                </p>
              ) : reportsQuery.error !== null ? (
                <p className="text-sm text-muted-foreground">
                  {t('research.legacy.report.unavailable')}
                </p>
              ) : reports.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t('research.legacy.report.none')}</p>
              ) : (
                <ul className="flex flex-col gap-1">
                  {reports.map((report) => (
                    <li key={report.id} className="flex flex-wrap items-center gap-2">
                      <span className="text-sm text-foreground">
                        {t('research.legacy.report.summary', {
                          format: report.format,
                          date: formatCreatedAt(report.generatedAt),
                        })}
                      </span>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => {
                          void openReport(report);
                        }}
                      >
                        {t('research.legacy.report.open')}
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
              {openFailed ? (
                <p role="alert" className="text-xs text-destructive">
                  {t('research.legacy.report.openFailed')}
                </p>
              ) : null}
            </section>
          </div>
        )}
      </section>
    </div>
  );
}
