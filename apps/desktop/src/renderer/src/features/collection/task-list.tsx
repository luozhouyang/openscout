import type { ResearchTask, TaskStatus } from '@product-scout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@product-scout/ui/components/alert';
import { Badge } from '@product-scout/ui/components/badge';
import { Button } from '@product-scout/ui/components/button';
import { Progress } from '@product-scout/ui/components/progress';
import { CircleAlert, ListChecks } from 'lucide-react';
import { useEffect, useState } from 'react';

import { EmptyState } from '../../components/empty-state';
import { useIpcEvent } from '../../hooks/use-ipc-event';
import { useIpcQuery } from '../../hooks/use-ipc-query';
import { useT } from '../../i18n';
import { invokeIpc } from '../../lib/ipc';
import { describeCaptureError } from '../social/capture-errors';
import { formatCollectionDate } from './format';

/** Recent collection tasks shown in the workspace panel. */
export const COLLECTION_TASK_LIMIT = 50;

type TaskAction = 'start' | 'pause' | 'resume' | 'cancel' | 'retry';

const ACTION_LABEL_KEYS: Record<TaskAction, string> = {
  start: 'collection.tasks.start',
  pause: 'collection.tasks.pause',
  resume: 'collection.tasks.resume',
  cancel: 'collection.tasks.cancel',
  retry: 'collection.tasks.retryHandled',
};

const ACTION_PENDING_KEYS: Record<TaskAction, string> = {
  start: 'collection.tasks.starting',
  pause: 'collection.tasks.pausing',
  resume: 'collection.tasks.resuming',
  cancel: 'collection.tasks.cancelling',
  retry: 'collection.tasks.retrying',
};

function statusVariant(status: TaskStatus): 'destructive' | 'secondary' | 'outline' | 'default' {
  if (status === 'failed') {
    return 'destructive';
  }
  if (status === 'completed' || status === 'partial') {
    return 'secondary';
  }
  return status === 'running' ? 'default' : 'outline';
}

/**
 * Actions the service accepts for a status.
 *
 * `waiting_for_browser` resumes itself when the extension reconnects, so it
 * only offers pause/cancel; `resume` is valid only from `paused`.
 */
function availableActions(status: TaskStatus): readonly TaskAction[] {
  switch (status) {
    case 'pending':
      return ['start', 'cancel'];
    case 'running':
      return ['pause', 'cancel'];
    case 'waiting_for_browser':
      return ['pause', 'cancel'];
    case 'paused':
      return ['resume', 'cancel'];
    case 'failed':
      // The user confirms they handled the captcha/access block; the retry
      // clears the extension's persisted pause for the task's platforms.
      return ['retry'];
    default:
      return [];
  }
}

async function runTaskAction(action: TaskAction, taskId: string): Promise<void> {
  const input = { id: taskId };
  switch (action) {
    case 'start':
      await invokeIpc('research.start', input);
      return;
    case 'pause':
      await invokeIpc('research.pause', input);
      return;
    case 'resume':
      await invokeIpc('research.resume', input);
      return;
    case 'cancel':
      await invokeIpc('research.cancel', input);
      return;
    case 'retry':
      await invokeIpc('research.retry', input);
  }
}

export interface CollectionTaskListProps {
  /** Bumped after a successful start so the new task appears immediately. */
  refreshToken?: number;
  limit?: number;
}

/**
 * Marketplace collection tasks with live progress and valid lifecycle actions.
 *
 * Rows come from `research.list` with `collectionOnly: true`, so ordinary
 * research history cannot fill the page and hide collection tasks; the
 * `research.task.updated` event refreshes the query.
 */
export function CollectionTaskList({
  refreshToken,
  limit = COLLECTION_TASK_LIMIT,
}: CollectionTaskListProps) {
  const t = useT();
  const query = useIpcQuery('research.list', { limit, collectionOnly: true });
  const { refetch } = query;
  const [pendingAction, setPendingAction] = useState<
    { taskId: string; action: TaskAction } | undefined
  >(undefined);
  const [actionError, setActionError] = useState<string | undefined>(undefined);

  useIpcEvent('research.task.updated', () => {
    void refetch();
  });

  useEffect(() => {
    if (refreshToken === undefined || refreshToken === 0) {
      return;
    }
    void refetch();
  }, [refreshToken, refetch]);

  const tasks = query.data ?? [];
  const hasData = query.data !== undefined;
  const errorText =
    query.error === null || query.error === undefined
      ? undefined
      : describeCaptureError(query.error, t('collection.tasks.error.fallback'));

  const handleAction = async (action: TaskAction, taskId: string): Promise<void> => {
    setActionError(undefined);
    setPendingAction({ taskId, action });
    try {
      await runTaskAction(action, taskId);
      await refetch();
    } catch (error) {
      setActionError(describeCaptureError(error, t('collection.tasks.actionErrorFallback')));
    } finally {
      setPendingAction(undefined);
    }
  };

  return (
    <section aria-labelledby="collection-tasks-heading" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 id="collection-tasks-heading" className="text-lg font-semibold">
            {t('collection.tasks.title')}
          </h2>
          <p className="text-sm text-muted-foreground">{t('collection.tasks.description')}</p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            void refetch();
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

      {query.isLoading && !hasData ? (
        <EmptyState title={t('collection.tasks.loading')} />
      ) : errorText !== undefined && !hasData ? (
        <EmptyState
          icon={CircleAlert}
          title={t('collection.tasks.error.title')}
          description={errorText}
          action={
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                void refetch();
              }}
            >
              {t('collection.tasks.retry')}
            </Button>
          }
        />
      ) : errorText !== undefined ? (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('collection.tasks.error.refreshTitle')}</AlertTitle>
          <AlertDescription>{errorText}</AlertDescription>
        </Alert>
      ) : null}

      {tasks.length === 0 && hasData ? (
        <EmptyState
          icon={ListChecks}
          title={t('collection.tasks.empty.title')}
          description={t('collection.tasks.empty.description')}
        />
      ) : tasks.length === 0 ? null : (
        <ul className="flex flex-col gap-2">
          {tasks.map((task) => (
            <CollectionTaskRow
              key={task.id}
              task={task}
              pendingAction={pendingAction?.taskId === task.id ? pendingAction.action : undefined}
              onAction={(action) => {
                void handleAction(action, task.id);
              }}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

interface CollectionTaskRowProps {
  task: ResearchTask;
  pendingAction: TaskAction | undefined;
  onAction: (action: TaskAction) => void;
}

function CollectionTaskRow({ task, pendingAction, onAction }: CollectionTaskRowProps) {
  const t = useT();
  const createdAt = formatCollectionDate(task.createdAt) ?? task.createdAt;
  const startedAt = formatCollectionDate(task.startedAt);
  const completedAt = formatCollectionDate(task.completedAt);
  const percent = Math.round(task.progress * 100);
  const actions = availableActions(task.status);

  return (
    <li className="rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline">{t(`collection.form.mode.${task.input.mode ?? 'search'}`)}</Badge>
        {task.platforms.map((platform) => (
          <Badge key={platform} variant="outline">
            {t(`collection.platform.${platform}`)}
          </Badge>
        ))}
        <Badge variant={statusVariant(task.status)}>{t(`collection.status.${task.status}`)}</Badge>
        <time className="text-xs text-muted-foreground" dateTime={task.createdAt}>
          {t('collection.tasks.createdAt', { date: createdAt })}
        </time>
        {startedAt === undefined ? null : (
          <time className="text-xs text-muted-foreground" dateTime={task.startedAt}>
            {t('collection.tasks.startedAt', { date: startedAt })}
          </time>
        )}
        {completedAt === undefined || task.completedAt === undefined ? null : (
          <time className="text-xs text-muted-foreground" dateTime={task.completedAt}>
            {t('collection.tasks.completedAt', { date: completedAt })}
          </time>
        )}
      </div>

      <p className="mt-2 break-words text-sm">
        {t('collection.tasks.goal', { goal: task.input.goal })}
      </p>

      <div className="mt-2 flex flex-col gap-1">
        <Progress
          value={percent}
          max={100}
          aria-label={t('collection.tasks.progress', { percent })}
        />
        <p className="text-xs text-muted-foreground">
          {t('collection.tasks.progress', { percent })}
        </p>
      </div>

      {actions.length === 0 ? null : (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {actions.map((action) => {
            const pending = pendingAction === action;
            return (
              <Button
                key={action}
                type="button"
                variant={action === 'cancel' ? 'destructive' : 'outline'}
                size="sm"
                disabled={pendingAction !== undefined}
                aria-label={`${t(ACTION_LABEL_KEYS[action])} ${task.id}`}
                onClick={() => {
                  onAction(action);
                }}
              >
                {pending ? t(ACTION_PENDING_KEYS[action]) : t(ACTION_LABEL_KEYS[action])}
              </Button>
            );
          })}
        </div>
      )}
    </li>
  );
}
