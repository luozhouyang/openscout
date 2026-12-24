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
import {
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from '@openscout/ui/components/trace';
import { CheckCircle2, Circle, CircleAlert, LoaderCircle, XCircle } from 'lucide-react';
import { Component, useState, type ReactNode } from 'react';

import { EmptyState } from '../../components/empty-state';
import { LoadingState } from '../../components/loading-state';
import { redactFailureReason } from '../../components/task-diagnostics';
import { useBindingQuery } from '../../hooks/use-binding-query';
import { useWailsEvent } from '../../hooks/use-wails-event';
import { TaskService } from '../../lib/bindings';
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

const STEP_COLLECT_PREFIX = 'collect_marketplace:';

const STAGE_KEYS: Readonly<Record<string, string>> = {
  created: 'collection.tasks.detail.stage.created',
  accepted: 'collection.tasks.detail.stage.accepted',
  extract: 'collection.tasks.detail.stage.extract',
  collect: 'collection.tasks.detail.stage.collect',
  completed: 'collection.tasks.detail.stage.completed',
  failed: 'collection.tasks.detail.stage.failed',
  pause: 'collection.tasks.detail.stage.pause',
  resume: 'collection.tasks.detail.stage.resume',
  retry: 'collection.tasks.detail.stage.retry',
  waiting_for_browser: 'collection.tasks.detail.stage.waiting_for_browser',
  resume_step: 'collection.tasks.detail.stage.resume_step',
  cancel: 'collection.tasks.detail.stage.cancel',
  normalize: 'collection.tasks.detail.step.normalize',
  persist: 'collection.tasks.detail.step.persist',
};

const FAILURE_CODE_KEYS: Readonly<Record<string, string>> = {
  RATE_LIMITED: 'collection.tasks.detail.failureCode.rateLimited',
  MARKET_MISMATCH: 'collection.tasks.detail.failureCode.marketMismatch',
  MARKET_UNVERIFIED: 'collection.tasks.detail.failureCode.marketUnverified',
  CAPTCHA: 'collection.tasks.detail.failureCode.captcha',
  FORBIDDEN: 'collection.tasks.detail.failureCode.forbidden',
  BLOCKED: 'collection.tasks.detail.failureCode.blocked',
  LOGIN_REQUIRED: 'collection.tasks.detail.failureCode.loginRequired',
  EXTENSION_DISCONNECTED: 'collection.tasks.detail.failureCode.extensionDisconnected',
  AUTH_STATE_MISMATCH: 'collection.tasks.detail.failureCode.authMismatch',
  INVALID_INPUT: 'collection.tasks.detail.failureCode.invalidInput',
  TASK_CANCELLED: 'collection.tasks.detail.failureCode.cancelled',
};

function eventLabel(type: CollectionTaskEventType, t: TranslateFunction): string {
  return t(EVENT_LABEL_KEYS[type] ?? type);
}

function stepDisplayName(name: string, t: TranslateFunction): string {
  if (name.startsWith(STEP_COLLECT_PREFIX)) {
    const platform = name.slice(STEP_COLLECT_PREFIX.length);
    return t('collection.tasks.detail.step.collectMarketplace', {
      platform: t(platformLabelKey({ family: 'marketplace', platform })),
    });
  }
  if (name === 'normalize') {
    return t('collection.tasks.detail.step.normalize');
  }
  if (name === 'persist') {
    return t('collection.tasks.detail.step.persist');
  }
  return name;
}

function stageLabel(stage: string | undefined, t: TranslateFunction): string {
  if (stage === undefined || stage.trim() === '') {
    return MISSING;
  }
  if (stage.startsWith(STEP_COLLECT_PREFIX)) {
    return stepDisplayName(stage, t);
  }
  const key = STAGE_KEYS[stage];
  return key === undefined ? stage : t(key);
}

function eventDataNumber(event: CollectionTaskEvent, key: string): number | undefined {
  const value = event.data?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function eventDataString(event: CollectionTaskEvent, key: string): string | undefined {
  const value = event.data?.[key];
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

function localizedPlatform(platform: string | undefined, t: TranslateFunction): string {
  if (platform === undefined) {
    return '';
  }
  return t(platformLabelKey({ family: 'marketplace', platform }));
}

function localizedFailureCode(code: string | undefined, t: TranslateFunction): string | undefined {
  if (code === undefined) {
    return undefined;
  }
  const key = FAILURE_CODE_KEYS[code.toUpperCase()];
  return key === undefined ? undefined : t(key);
}

/** Localized event summary; raw backend English prose is never shown alongside it. */
function eventMessage(event: CollectionTaskEvent, t: TranslateFunction): string {
  const records = eventDataNumber(event, 'records');
  const platform = localizedPlatform(eventDataString(event, 'platform'), t);
  switch (event.type) {
    case 'created':
      return t('collection.tasks.detail.message.created');
    case 'accepted':
      return t('collection.tasks.detail.message.accepted');
    case 'page_started':
      return t('collection.tasks.detail.message.pageStarted', {
        page: event.pageIndex ?? 1,
      });
    case 'page_committed':
      return records === undefined
        ? t('collection.tasks.detail.message.pageCommittedNoCount')
        : t('collection.tasks.detail.message.pageCommitted', { records, platform });
    case 'progress':
      if (event.stage === 'pause') {
        return t('collection.tasks.detail.message.paused');
      }
      if (event.stage === 'resume') {
        return t('collection.tasks.detail.message.resumed');
      }
      if (event.stage === 'retry') {
        return t('collection.tasks.detail.message.retrying');
      }
      if (event.stage === 'waiting_for_browser') {
        return t('collection.tasks.detail.message.waiting');
      }
      return records === undefined
        ? t('collection.tasks.detail.message.progress')
        : t('collection.tasks.detail.message.progressRecords', { records, platform });
    case 'retry_scheduled':
      return t('collection.tasks.detail.message.retryScheduled');
    case 'blocked':
      return localizedFailureCode(event.code, t) ?? t('collection.tasks.detail.message.blocked');
    case 'resumed':
      return t('collection.tasks.detail.message.resumed');
    case 'ingestion_failed':
      return t('collection.tasks.detail.message.ingestionFailed');
    case 'completed':
      return records === undefined
        ? t('collection.tasks.detail.message.completedNoCount')
        : t('collection.tasks.detail.message.completed', { records });
    case 'failed':
      return localizedFailureCode(event.code, t) ?? t('collection.tasks.detail.message.failed');
    case 'cancelled':
      return t('collection.tasks.detail.message.cancelled');
  }
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] leading-tight text-muted-foreground">{label}</dt>
      <dd className="break-words text-xs leading-snug text-foreground">{children}</dd>
    </div>
  );
}

function stepStatusIcon(status: TaskStatus): ReactNode {
  switch (status) {
    case 'completed':
    case 'partial':
      return <CheckCircle2 className="size-3.5 text-emerald-600" />;
    case 'running':
      return <LoaderCircle className="size-3.5 animate-spin text-primary" />;
    case 'failed':
    case 'cancelled':
      return <XCircle className="size-3.5 text-destructive" />;
    case 'blocked':
      return <CircleAlert className="size-3.5 text-destructive" />;
    default:
      return <Circle className="size-3.5 text-muted-foreground" />;
  }
}

function traceStatusFor(status: TaskStatus): 'running' | 'error' | 'pending' | undefined {
  if (status === 'running') return 'running';
  if (status === 'failed' || status === 'cancelled' || status === 'blocked') return 'error';
  if (status === 'pending' || status === 'waiting_for_browser' || status === 'retry_scheduled') {
    return 'pending';
  }
  return undefined;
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
  const rawErrorMessage =
    typeof step.failure?.message === 'string' ? step.failure.message : step.error;
  const errorMessage = redactFailureReason(rawErrorMessage);
  const hasError = errorCode !== undefined || errorMessage !== undefined;
  const status = step.status as TaskStatus;
  const lineStatus = traceStatusFor(status);

  return (
    <li className="py-1">
      <TraceCollapsible>
        <TraceCollapsibleTrigger
          className="py-1"
          aria-label={t('collection.tasks.detail.steps.expandAria', { name: step.name })}
        >
          <TraceLine
            {...(lineStatus === undefined ? {} : { status: lineStatus })}
            className="w-full gap-2"
          >
            <TraceIcon>{stepStatusIcon(status)}</TraceIcon>
            <TraceTitle className="text-xs font-medium">{stepDisplayName(step.name, t)}</TraceTitle>
            {errorCode === undefined ? null : (
              <Badge variant="destructive" className="px-1.5 py-0 text-[10px]">
                {errorCode}
              </Badge>
            )}
            <TraceDescription className="ml-auto flex items-center gap-1.5">
              {step.retryCount > 0
                ? `${t('collection.tasks.detail.steps.retryCount')} ${step.retryCount}`
                : null}
              <Badge variant={TONE_VARIANTS[statusTone(status)]}>
                {t(`collection.status.${status}`)}
              </Badge>
            </TraceDescription>
          </TraceLine>
        </TraceCollapsibleTrigger>
        {hasError && errorMessage !== undefined ? (
          <p className="line-clamp-1 pl-6 text-xs text-destructive" title={errorMessage}>
            {errorMessage}
          </p>
        ) : null}
        <TraceCollapsibleContent className="ps-6 pt-1 pb-1 text-xs">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1">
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
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </li>
  );
}

function TimelineEventRow({ event }: { event: CollectionTaskEvent }) {
  const t = useT();
  const summary = eventMessage(event, t);
  const url = httpUrl(event.url);
  const status =
    event.level === 'error' ? 'error' : event.level === 'warning' ? 'pending' : undefined;
  const hasDetails =
    summary.length > 0 ||
    url !== undefined ||
    event.stage !== undefined ||
    event.pageIndex !== undefined ||
    event.code !== undefined;

  const line = (
    <TraceLine {...(status === undefined ? {} : { status })} className="w-full gap-2 text-xs">
      <TraceIcon>
        {event.level === 'error' ? (
          <XCircle className="size-3.5" />
        ) : event.level === 'warning' ? (
          <CircleAlert className="size-3.5" />
        ) : (
          <CheckCircle2 className="size-3.5 text-muted-foreground" />
        )}
      </TraceIcon>
      <TraceTitle className="text-xs font-medium">{eventLabel(event.type, t)}</TraceTitle>
      {event.pageIndex === undefined ? null : (
        <span className="text-[11px] text-muted-foreground">
          {t('collection.tasks.detail.timeline.page', { page: event.pageIndex })}
        </span>
      )}
      <TraceDescription className="ml-auto tabular-nums">{displayTime(event.at)}</TraceDescription>
    </TraceLine>
  );

  return (
    <li className="py-0.5">
      {hasDetails ? (
        <TraceCollapsible>
          <TraceCollapsibleTrigger
            className="py-1"
            aria-label={t('collection.tasks.detail.timeline.expandAria', {
              event: eventLabel(event.type, t),
            })}
          >
            {line}
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent className="ps-6 pt-0.5 pb-1">
            {summary.length === 0 ? null : <p className="text-xs">{summary}</p>}
            {event.code === undefined && event.stage === undefined ? null : (
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                {event.code === undefined ? null : <code className="font-mono">{event.code}</code>}
                {event.stage === undefined ? null : <span>{stageLabel(event.stage, t)}</span>}
              </div>
            )}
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
          </TraceCollapsibleContent>
        </TraceCollapsible>
      ) : (
        <div className="py-1">{line}</div>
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
  const steps = task.steps ?? [];
  const events = [...(task.events ?? [])].sort((left, right) => left.at.localeCompare(right.at));
  // Older task rows persisted a compact `{error, attempt, at}` failure payload
  // instead of the structured CollectionFailure contract. Normalize both shapes
  // so opening details never crashes the route.
  const rawFailure = task.lastFailure as
    | (Partial<ResearchTaskDetail['lastFailure']> & {
        error?: unknown;
        message?: unknown;
        stage?: unknown;
        code?: unknown;
        pageIndex?: unknown;
      })
    | undefined;
  const failedStep = steps.find((step) => step.status === 'failed' || step.status === 'blocked');
  const hasFailure = task.lastFailure !== undefined && task.lastFailure !== null;
  const failureMessage = redactFailureReason(
    typeof rawFailure?.message === 'string'
      ? rawFailure.message
      : typeof rawFailure?.error === 'string'
        ? rawFailure.error
        : (failedStep?.failure?.message ?? failedStep?.error),
  );
  const failureCode =
    (typeof rawFailure?.code === 'string' && rawFailure.code.length > 0
      ? rawFailure.code
      : undefined) ??
    failedStep?.failure?.code ??
    failedStep?.errorCode;
  const failureStage =
    (typeof rawFailure?.stage === 'string' && rawFailure.stage.length > 0
      ? rawFailure.stage
      : undefined) ??
    task.lastStage ??
    failedStep?.name;
  const failurePageIndex =
    typeof rawFailure?.pageIndex === 'number' ? rawFailure.pageIndex : undefined;
  const stage = task.lastStage ?? failureStage;
  const attempts =
    task.attemptCount ?? (typeof rawFailure?.attempt === 'number' ? rawFailure.attempt : undefined);
  const sourceUrl = blockedSourceUrl(task);

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant={TONE_VARIANTS[statusTone(task.status)]}>
          {t(`collection.status.${task.status}`)}
        </Badge>
        {(task.platforms ?? []).length === 0 ? (
          <Badge variant="outline">{MISSING}</Badge>
        ) : (
          (task.platforms ?? []).map((platform) => (
            <Badge key={platform} variant="outline">
              {t(platformLabelKey({ family: 'marketplace', platform }))}
            </Badge>
          ))
        )}
      </div>

      <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 rounded-lg border border-border p-2 sm:grid-cols-3">
        {stage === undefined ? null : (
          <Field label={t('collection.tasks.detail.field.stage')}>{stageLabel(stage, t)}</Field>
        )}
        <Field label={t('collection.tasks.detail.field.progress')}>
          {Math.round(task.progress * 100)}%
        </Field>
        {attempts === undefined ? null : (
          <Field label={t('collection.tasks.detail.field.attempts')}>{attempts}</Field>
        )}
        {task.nextAttemptAt === undefined ? null : (
          <Field label={t('collection.tasks.detail.field.nextRetry')}>
            {displayTime(task.nextAttemptAt)}
          </Field>
        )}
        {task.lastProgressMessage === undefined ? null : (
          <Field label={t('collection.tasks.detail.field.progressMessage')}>
            {task.lastProgressMessage}
          </Field>
        )}
        {task.lastActivityAt === undefined ? null : (
          <Field label={t('collection.tasks.detail.field.lastActivity')}>
            {displayTime(task.lastActivityAt)}
          </Field>
        )}
        <Field label={t('collection.tasks.detail.field.createdAt')}>
          {displayTime(task.createdAt)}
        </Field>
        {task.startedAt === undefined ? null : (
          <Field label={t('collection.tasks.detail.field.startedAt')}>
            {displayTime(task.startedAt)}
          </Field>
        )}
        {task.completedAt === undefined ? null : (
          <Field label={t('collection.tasks.detail.field.completedAt')}>
            {displayTime(task.completedAt)}
          </Field>
        )}
      </dl>

      {task.status === 'blocked' ? (
        <section className="flex flex-col gap-1 rounded-lg border border-border p-2 text-xs">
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

      {!hasFailure ? (
        <p className="text-xs text-muted-foreground">{t('collection.tasks.detail.failure.none')}</p>
      ) : (
        <section className="flex flex-col gap-1 rounded-lg border border-border p-2">
          <h3 className="text-xs font-semibold">{t('collection.tasks.detail.failure.title')}</h3>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
            <Field label={t('collection.tasks.detail.failure.code')}>
              {failureCode === undefined ? (
                MISSING
              ) : (
                <Badge variant="destructive">{failureCode}</Badge>
              )}
            </Field>
            <Field label={t('collection.tasks.detail.failure.stage')}>
              {stageLabel(failureStage, t)}
            </Field>
            <Field label={t('collection.tasks.detail.failure.message')}>
              <span className="break-words">{failureMessage ?? MISSING}</span>
            </Field>
            {failurePageIndex === undefined ? null : (
              <Field label={t('collection.tasks.detail.failure.page')}>{failurePageIndex}</Field>
            )}
          </dl>
        </section>
      )}

      <TaskDetailActions taskId={task.id} status={task.status} onUpdated={onUpdated} />

      <section className="flex flex-col gap-1.5">
        <h3 className="text-xs font-semibold">{t('collection.tasks.detail.steps.title')}</h3>
        {steps.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {t('collection.tasks.detail.steps.empty')}
          </p>
        ) : (
          <ol
            className="flex flex-col divide-y divide-border rounded-lg border border-border px-2"
            aria-label={t('collection.tasks.detail.steps.title')}
          >
            {steps.map((step) => (
              <StepRow key={step.id} step={step} />
            ))}
          </ol>
        )}
      </section>

      <section className="flex flex-col gap-1.5">
        <h3 className="text-xs font-semibold">{t('collection.tasks.detail.timeline.title')}</h3>
        {events.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {t('collection.tasks.detail.timeline.empty')}
          </p>
        ) : (
          <ol
            className="flex flex-col divide-y divide-border rounded-lg border border-border px-2"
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

interface DrawerErrorBoundaryProps {
  children: ReactNode;
  fallback: (error: Error) => ReactNode;
}

class DrawerErrorBoundary extends Component<DrawerErrorBoundaryProps, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  override render(): ReactNode {
    if (this.state.error !== null) {
      return this.props.fallback(this.state.error);
    }
    return this.props.children;
  }
}

function TaskDetailBody({ taskId }: { taskId: string }) {
  const t = useT();
  const query = useBindingQuery(['research', 'get', { id: taskId }], () =>
    TaskService.Get({ id: taskId }),
  );
  const refetch = query.refetch;

  useWailsEvent('task.updated', (payload) => {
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
      <SheetHeader className="p-3 pb-2">
        <SheetTitle>{t('collection.tasks.detail.title')}</SheetTitle>
        <SheetDescription>
          {query.data?.name ?? t('collection.tasks.detail.description')}
        </SheetDescription>
      </SheetHeader>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        <DrawerErrorBoundary
          fallback={(error) => (
            <Alert variant="destructive">
              <CircleAlert />
              <AlertTitle>{t('collection.tasks.detail.errorTitle')}</AlertTitle>
              <AlertDescription>
                {describeCaptureError(error, t('collection.tasks.detail.errorFallback'))}
              </AlertDescription>
            </Alert>
          )}
        >
          {content}
        </DrawerErrorBoundary>
      </div>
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
