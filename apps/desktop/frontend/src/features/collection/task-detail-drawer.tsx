import type {} from '../../../bindings/github.com/wailsapp/wails/v3/internal/eventdata.js';
import type {
  CollectionTaskEvent,
  CollectionTaskEventType,
  ResearchTaskDetail,
  ResearchTaskStep,
  TaskStatus,
} from '@openscout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Badge } from '@openscout/ui/components/badge';
import { Button } from '@openscout/ui/components/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@openscout/ui/components/sheet';
import { CircleAlert } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import { EmptyState } from '../../components/empty-state';
import { LoadingState } from '../../components/loading-state';
import { redactFailureReason } from '../../components/task-diagnostics';
import { useBindingQuery } from '../../hooks/use-binding-query';
import { useWailsEvent } from '../../hooks/use-wails-event';
import { ResearchService } from '../../lib/bindings';
import { useT, type TranslateFunction } from '../../i18n';
import { describeCaptureError } from '../social/capture-errors';
import { formatCollectionDate } from './format';
import {
  ACTION_LABEL_KEYS,
  ACTION_PENDING_KEYS,
  marketplaceActions,
  runTaskAction,
  type TaskAction,
} from './row-actions';
import { statusTone } from './row-model';
import { platformLabelKey } from './source-catalog';

const MISSING = '—';

const TONE_VARIANTS = {
  neutral: 'outline',
  progress: 'default',
  attention: 'secondary',
  success: 'secondary',
  danger: 'destructive',
} as const;

const EVENT_LABEL_KEYS: Record<CollectionTaskEventType, string> = {
  created: 'collection.tasks.detail.event.created',
  accepted: 'collection.tasks.detail.event.accepted',
  page_started: 'collection.tasks.detail.event.page_started',
  page_committed: 'collection.tasks.detail.event.page_committed',
  progress: 'collection.tasks.detail.event.progress',
  retry_scheduled: 'collection.tasks.detail.event.retry_scheduled',
  blocked: 'collection.tasks.detail.event.blocked',
  resumed: 'collection.tasks.detail.event.resumed',
  ingestion_failed: 'collection.tasks.detail.event.ingestion_failed',
  completed: 'collection.tasks.detail.event.completed',
  failed: 'collection.tasks.detail.event.failed',
  cancelled: 'collection.tasks.detail.event.cancelled',
};

function displayTime(value: string | undefined): string {
  if (value === undefined || value === '') {
    return MISSING;
  }
  return formatCollectionDate(value) ?? value;
}

function httpUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.trim() === '') {
    return undefined;
  }
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The platform page a blocked task needs the user to open, when persisted. */
export function blockedSourceUrl(task: ResearchTaskDetail): string | undefined {
  if (task.status !== 'blocked') {
    return undefined;
  }
  const fromInput = httpUrl(task.input.url);
  if (fromInput !== undefined) {
    return fromInput;
  }
  const fromFailure = httpUrl(task.lastFailure?.context?.url);
  if (fromFailure !== undefined) {
    return fromFailure;
  }
  const events = [...(task.events ?? [])].reverse();
  for (const event of events) {
    if (event.type !== 'blocked') {
      continue;
    }
    const url = httpUrl(event.url);
    if (url !== undefined) {
      return url;
    }
  }
  for (const event of events) {
    const url = httpUrl(event.url);
    if (url !== undefined) {
      return url;
    }
  }
  for (const step of task.steps ?? []) {
    const url = httpUrl(step.failure?.context?.url);
    if (url !== undefined) {
      return url;
    }
  }
  return undefined;
}

function eventLabel(type: CollectionTaskEventType, t: TranslateFunction): string {
  return t(EVENT_LABEL_KEYS[type] ?? type);
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="break-words text-sm text-foreground">{children}</dd>
    </div>
  );
}

function TaskDetailActions({
  taskId,
  status,
  onUpdated,
}: {
  taskId: string;
  status: TaskStatus;
  onUpdated: () => Promise<unknown>;
}) {
  const t = useT();
  const [pendingAction, setPendingAction] = useState<TaskAction | undefined>(undefined);
  const [actionError, setActionError] = useState<string | undefined>(undefined);
  const actions = marketplaceActions(status);

  if (actions.length === 0) {
    return null;
  }

  const handleAction = async (action: TaskAction): Promise<void> => {
    setActionError(undefined);
    setPendingAction(action);
    try {
      await runTaskAction(action, taskId);
      await onUpdated();
    } catch (error) {
      setActionError(describeCaptureError(error, t('collection.tasks.actionErrorFallback')));
    } finally {
      setPendingAction(undefined);
    }
  };

  return (
    <section className="flex flex-col gap-2" aria-label={t('collection.tasks.detail.actions')}>
      {actionError === undefined ? null : (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('collection.tasks.actionErrorTitle')}</AlertTitle>
          <AlertDescription>{actionError}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap gap-1.5">
        {actions.map((action) => (
          <Button
            key={action}
            type="button"
            size="sm"
            variant={action === 'cancel' ? 'destructive' : 'outline'}
            disabled={pendingAction !== undefined}
            onClick={() => {
              void handleAction(action);
            }}
          >
            {pendingAction === action
              ? t(ACTION_PENDING_KEYS[action])
              : t(ACTION_LABEL_KEYS[action])}
          </Button>
        ))}
      </div>
    </section>
  );
}

function StepRow({ step }: { step: ResearchTaskStep }) {
  const t = useT();
  const errorCode = step.failure?.code ?? step.errorCode;
  const errorMessage = redactFailureReason(step.failure?.message ?? step.error);
  const hasError = errorCode !== undefined || errorMessage !== undefined;

  return (
    <li className="rounded-lg border border-border p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 truncate text-sm font-medium">{step.name}</span>
        <Badge variant={TONE_VARIANTS[statusTone(step.status)]}>
          {t(`collection.status.${step.status}`)}
        </Badge>
      </div>
      <dl className="grid grid-cols-2 gap-2">
        <Field label={t('collection.tasks.detail.steps.retryCount')}>{step.retryCount}</Field>
        <Field label={t('collection.tasks.detail.steps.startedAt')}>
          {displayTime(step.startedAt)}
        </Field>
        <Field label={t('collection.tasks.detail.steps.completedAt')}>
          {displayTime(step.completedAt)}
        </Field>
        <Field label={t('collection.tasks.detail.steps.error')}>
          {hasError ? (
            <div className="flex flex-col gap-0.5">
              {errorCode === undefined ? null : (
                <Badge variant="destructive" className="self-start">
                  {errorCode}
                </Badge>
              )}
              {errorMessage === undefined ? null : (
                <span className="break-words text-xs">{errorMessage}</span>
              )}
            </div>
          ) : (
            <span className="text-muted-foreground">{MISSING}</span>
          )}
        </Field>
      </dl>
    </li>
  );
}

function TimelineEventRow({ event }: { event: CollectionTaskEvent }) {
  const t = useT();
  const message = redactFailureReason(event.message);
  const url = httpUrl(event.url);
  const borderClass =
    event.level === 'error'
      ? 'border-destructive'
      : event.level === 'warning'
        ? 'border-amber-500'
        : 'border-border';

  return (
    <li className={`flex flex-col gap-1 border-l-2 pl-3 ${borderClass}`}>
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <time dateTime={event.at} className="text-muted-foreground">
          {displayTime(event.at)}
        </time>
        <Badge
          variant={
            event.level === 'error'
              ? 'destructive'
              : event.level === 'warning'
                ? 'secondary'
                : 'outline'
          }
        >
          {eventLabel(event.type, t)}
        </Badge>
        {event.code === undefined ? null : <code className="font-mono text-xs">{event.code}</code>}
        {event.stage === undefined ? null : (
          <span className="text-muted-foreground">{event.stage}</span>
        )}
        {event.pageIndex === undefined ? null : (
          <span className="text-muted-foreground">
            {t('collection.tasks.detail.timeline.page', { page: event.pageIndex })}
          </span>
        )}
      </div>
      {message === undefined ? null : <p className="break-words text-xs">{message}</p>}
      {url === undefined ? null : (
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className="break-all text-xs text-primary underline-offset-4 hover:underline"
        >
          {url}
        </a>
      )}
    </li>
  );
}

function TaskDetailContent({
  task,
  onUpdated,
}: {
  task: ResearchTaskDetail;
  onUpdated: () => Promise<unknown>;
}) {
  const t = useT();
  const failure = task.lastFailure;
  const failureMessage = redactFailureReason(failure?.message);
  const stage = task.lastStage ?? failure?.stage;
  const attempts = task.attemptCount ?? failure?.attempt;
  const sourceUrl = blockedSourceUrl(task);
  const steps = task.steps ?? [];
  const events = [...(task.events ?? [])].sort((left, right) => left.at.localeCompare(right.at));

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant={TONE_VARIANTS[statusTone(task.status)]}>
          {t(`collection.status.${task.status}`)}
        </Badge>
        {task.platforms.length === 0 ? (
          <Badge variant="outline">{MISSING}</Badge>
        ) : (
          task.platforms.map((platform) => (
            <Badge key={platform} variant="outline">
              {t(platformLabelKey({ family: 'marketplace', platform }))}
            </Badge>
          ))
        )}
      </div>

      <dl className="grid grid-cols-2 gap-3 rounded-lg border border-border p-3">
        <Field label={t('collection.tasks.detail.field.stage')}>
          {stage === undefined ? MISSING : stage}
        </Field>
        <Field label={t('collection.tasks.detail.field.attempts')}>
          {attempts === undefined ? MISSING : attempts}
        </Field>
        <Field label={t('collection.tasks.detail.field.nextRetry')}>
          {displayTime(task.nextAttemptAt)}
        </Field>
        <Field label={t('collection.tasks.detail.field.progress')}>
          {Math.round(task.progress * 100)}%
        </Field>
        <Field label={t('collection.tasks.detail.field.progressMessage')}>
          {task.lastProgressMessage ?? MISSING}
        </Field>
        <Field label={t('collection.tasks.detail.field.lastActivity')}>
          {displayTime(task.lastActivityAt)}
        </Field>
        <Field label={t('collection.tasks.detail.field.createdAt')}>
          {displayTime(task.createdAt)}
        </Field>
        <Field label={t('collection.tasks.detail.field.startedAt')}>
          {displayTime(task.startedAt)}
        </Field>
        <Field label={t('collection.tasks.detail.field.completedAt')}>
          {displayTime(task.completedAt)}
        </Field>
      </dl>

      {task.status === 'blocked' ? (
        <section className="flex flex-col gap-1.5 rounded-lg border border-border p-3 text-sm">
          <p className="text-muted-foreground">{t('collection.tasks.detail.blocked.hint')}</p>
          {sourceUrl === undefined ? null : (
            <div className="flex flex-col gap-1">
              <a
                href={sourceUrl}
                target="_blank"
                rel="noreferrer"
                className="self-start font-medium text-primary underline-offset-4 hover:underline"
              >
                {t('collection.tasks.detail.sourcePage')}
              </a>
              <span className="break-all text-xs text-muted-foreground">{sourceUrl}</span>
            </div>
          )}
        </section>
      ) : null}

      <section className="flex flex-col gap-2 rounded-lg border border-border p-3">
        <h3 className="text-sm font-medium">{t('collection.tasks.detail.failure.title')}</h3>
        {failure === undefined ? (
          <p className="text-sm text-muted-foreground">
            {t('collection.tasks.detail.failure.none')}
          </p>
        ) : (
          <dl className="grid grid-cols-2 gap-3">
            <Field label={t('collection.tasks.detail.failure.code')}>
              <Badge variant="destructive">{failure.code}</Badge>
            </Field>
            <Field label={t('collection.tasks.detail.failure.stage')}>{failure.stage}</Field>
            <Field label={t('collection.tasks.detail.failure.message')}>
              <span className="break-words">{failureMessage ?? MISSING}</span>
            </Field>
            {failure.pageIndex === undefined ? null : (
              <Field label={t('collection.tasks.detail.failure.page')}>{failure.pageIndex}</Field>
            )}
          </dl>
        )}
      </section>

      <TaskDetailActions taskId={task.id} status={task.status} onUpdated={onUpdated} />

      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">{t('collection.tasks.detail.steps.title')}</h3>
        {steps.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t('collection.tasks.detail.steps.empty')}
          </p>
        ) : (
          <ol className="flex flex-col gap-2" aria-label={t('collection.tasks.detail.steps.title')}>
            {steps.map((step) => (
              <StepRow key={step.id} step={step} />
            ))}
          </ol>
        )}
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">{t('collection.tasks.detail.timeline.title')}</h3>
        {events.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t('collection.tasks.detail.timeline.empty')}
          </p>
        ) : (
          <ol
            className="flex flex-col gap-3"
            aria-label={t('collection.tasks.detail.timeline.title')}
          >
            {events.map((event) => (
              <TimelineEventRow key={event.id} event={event} />
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}

function TaskDetailBody({ taskId }: { taskId: string }) {
  const t = useT();
  const query = useBindingQuery(['research', 'get', { id: taskId }], () =>
    ResearchService.Get({ id: taskId }),
  );
  const refetch = query.refetch;

  useWailsEvent('research.task.updated', (payload) => {
    if (payload.id === taskId) {
      void refetch();
    }
  });

  let content: ReactNode;
  if (query.isLoading && query.data === undefined) {
    content = <LoadingState label={t('collection.tasks.detail.loading')} rows={4} />;
  } else if (query.error !== null && query.error !== undefined) {
    content = (
      <Alert variant="destructive">
        <CircleAlert />
        <AlertTitle>{t('collection.tasks.detail.errorTitle')}</AlertTitle>
        <AlertDescription>
          {describeCaptureError(query.error, t('collection.tasks.detail.errorFallback'))}
        </AlertDescription>
      </Alert>
    );
  } else if (query.data === undefined) {
    content = <EmptyState title={t('collection.tasks.detail.errorTitle')} />;
  } else {
    content = (
      <TaskDetailContent
        task={query.data as unknown as ResearchTaskDetail}
        onUpdated={async () => {
          await refetch();
        }}
      />
    );
  }

  return (
    <>
      <SheetHeader>
        <SheetTitle>{t('collection.tasks.detail.title')}</SheetTitle>
        <SheetDescription>
          {query.data?.name ?? t('collection.tasks.detail.description')}
        </SheetDescription>
      </SheetHeader>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">{content}</div>
    </>
  );
}

export interface TaskDetailDrawerProps {
  /** Task to show; the body and its `research.get` query mount only when set. */
  taskId: string | null;
  onClose: () => void;
}

/**
 * Right-hand collection task drawer: diagnostics summary, redacted failure,
 * per-step records, event timeline and the status-specific actions.
 */
export function TaskDetailDrawer({ taskId, onClose }: TaskDetailDrawerProps) {
  return (
    <Sheet
      open={taskId !== null}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <SheetContent side="right" className="w-full sm:max-w-lg">
        {taskId === null ? null : <TaskDetailBody taskId={taskId} />}
      </SheetContent>
    </Sheet>
  );
}
