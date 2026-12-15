import type { TaskStatus } from '@product-scout/contracts';
import { Badge } from '@product-scout/ui/components/badge';

import { formatDuration } from '../../components/task-diagnostics';
import { translate, useT, type TranslateFunction } from '../../i18n';

const EMPTY = '—';

const STATUS_MESSAGE_KEYS: Record<TaskStatus, string> = {
  pending: 'research.status.pending',
  running: 'research.status.running',
  waiting_for_browser: 'research.status.waitingForBrowser',
  paused: 'research.status.paused',
  retry_scheduled: 'research.status.retryScheduled',
  blocked: 'research.status.blocked',
  completed: 'research.status.completed',
  partial: 'research.status.partial',
  failed: 'research.status.failed',
  cancelled: 'research.status.cancelled',
};

const defaultTranslate: TranslateFunction = (key, params) => translate('zh-CN', key, params);

export function taskStatusLabel(
  status: TaskStatus,
  t: TranslateFunction = defaultTranslate,
): string {
  return t(STATUS_MESSAGE_KEYS[status]);
}

export interface TaskMonitorStep {
  id: string;
  name: string;
  status: TaskStatus;
  /** How many times this step was retried before its current status. */
  retryCount?: number | undefined;
  /** Wall-clock duration for this step. */
  durationMs?: number | undefined;
  /** Redacted failure code (preferred over a raw message). */
  errorCode?: string | undefined;
  /** Data sources this step read from. */
  sources?: readonly string[] | undefined;
  /** Fraction between 0 and 1, or an already-normalized percentage. */
  confidence?: number | undefined;
}

export interface TaskMonitorTask {
  id: string;
  status: TaskStatus;
  /** Per-step records, when the data source exposes them. */
  steps?: readonly TaskMonitorStep[] | undefined;
  /** Data sources that fed the whole task. */
  sources?: readonly string[] | undefined;
  retryCount?: number | undefined;
  durationMs?: number | undefined;
  errorCode?: string | undefined;
  /** Fraction between 0 and 1, or an already-normalized percentage. */
  confidence?: number | undefined;
}

export interface TaskMonitorProps {
  task: TaskMonitorTask;
}

/** Renders a retry count with the exact wording the diagnostics spec uses. */
export function formatRetryLabel(
  retryCount: number | undefined,
  t: TranslateFunction = defaultTranslate,
): string {
  if (retryCount === undefined || !Number.isInteger(retryCount) || retryCount < 0) {
    return EMPTY;
  }
  return t(retryCount === 1 ? 'research.monitor.retry.one' : 'research.monitor.retry.other', {
    count: retryCount,
  });
}

/** Renders a confidence fraction as `72% confidence`; never invents a value. */
export function formatConfidenceLabel(
  confidence: number | undefined,
  t: TranslateFunction = defaultTranslate,
): string {
  if (confidence === undefined || !Number.isFinite(confidence) || confidence < 0) {
    return EMPTY;
  }
  const percent = confidence <= 1 ? confidence * 100 : confidence;
  return t('research.monitor.confidenceValue', { percent: Math.round(percent) });
}

function statusVariant(status: TaskStatus): 'destructive' | 'secondary' | 'outline' {
  if (status === 'failed') {
    return 'destructive';
  }
  return status === 'completed' ? 'secondary' : 'outline';
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="truncate text-sm">{value}</dd>
    </div>
  );
}

function SourceLabels({ sources }: { sources: readonly string[] | undefined }) {
  if (sources === undefined || sources.length === 0) {
    return <span className="text-sm">{EMPTY}</span>;
  }
  return (
    <span className="flex flex-wrap gap-1">
      {sources.map((source) => (
        <Badge key={source} variant="outline">
          {source}
        </Badge>
      ))}
    </span>
  );
}

/**
 * Read-only task monitor (§18.3).
 *
 * It renders only the fields supplied by the caller: steps, retries, durations,
 * source labels, failure codes and confidence. When no step records exist it
 * says so instead of deriving progress from unrelated numbers.
 */
export function TaskMonitor({ task }: TaskMonitorProps) {
  const t = useT();
  return (
    <section className="space-y-4" aria-label={t('research.monitor.aria')}>
      <header className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-medium text-foreground">{t('research.monitor.title')}</h2>
        <Badge variant={statusVariant(task.status)}>{taskStatusLabel(task.status, t)}</Badge>
        <span className="truncate font-mono text-xs text-muted-foreground">{task.id}</span>
      </header>

      <dl className="grid grid-cols-2 gap-3 rounded-lg border border-border p-3 sm:grid-cols-3">
        <Field label={t('research.monitor.retries')} value={formatRetryLabel(task.retryCount, t)} />
        <Field label={t('research.monitor.elapsed')} value={formatDuration(task.durationMs)} />
        <Field
          label={t('research.monitor.confidence')}
          value={formatConfidenceLabel(task.confidence, t)}
        />
        <Field label={t('research.monitor.errorCode')} value={task.errorCode ?? EMPTY} />
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">{t('research.monitor.sources')}</dt>
          <dd className="text-sm">
            <SourceLabels sources={task.sources} />
          </dd>
        </div>
      </dl>

      {task.steps === undefined || task.steps.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('research.monitor.noSteps')}</p>
      ) : (
        <ol className="space-y-2" aria-label={t('research.monitor.stepsAria')}>
          {task.steps.map((step) => (
            <li key={step.id} className="rounded-lg border border-border p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="truncate text-sm font-medium">{step.name}</span>
                <Badge variant={statusVariant(step.status)}>
                  {taskStatusLabel(step.status, t)}
                </Badge>
              </div>
              <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                <Field
                  label={t('research.monitor.duration')}
                  value={formatDuration(step.durationMs)}
                />
                <Field
                  label={t('research.monitor.retries')}
                  value={formatRetryLabel(step.retryCount, t)}
                />
                <Field
                  label={t('research.monitor.confidence')}
                  value={formatConfidenceLabel(step.confidence, t)}
                />
                <Field label={t('research.monitor.errorCode')} value={step.errorCode ?? EMPTY} />
                <div className="min-w-0">
                  <dt className="text-xs text-muted-foreground">{t('research.monitor.sources')}</dt>
                  <dd className="text-sm">
                    <SourceLabels sources={step.sources} />
                  </dd>
                </div>
              </dl>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
