import { REDACTED } from '@openscout/shared';
import { Badge } from '@openscout/ui/components/badge';

import { useT } from '../i18n';

export type TaskStepStatus = 'pending' | 'running' | 'completed' | 'failed' | 'skipped';

export interface TaskStepDiagnostics {
  id: string;
  name: string;
  status: TaskStepStatus;
  /** Wall-clock duration for this step. */
  durationMs?: number | undefined;
  inputCount?: number | undefined;
  outputCount?: number | undefined;
  source?: string | undefined;
  /** Redacted failure reason (code preferred over raw message). */
  errorCode?: string | undefined;
  retryCount?: number | undefined;
  /** Fraction between 0 and 1, or an already-normalized percentage. */
  confidence?: number | undefined;
}

export interface TaskDiagnosticsData {
  taskId: string;
  /** Persisted task status, when the data source exposes it. */
  status?: string | undefined;
  /** Human-readable label of the step that is currently executing. */
  currentStep?: string | undefined;
  /** Total elapsed execution time. */
  durationMs?: number | undefined;
  inputCount?: number | undefined;
  outputCount?: number | undefined;
  /** Data sources that fed this task (connector/platform/URL labels). */
  sources?: readonly string[] | undefined;
  failureReason?: string | undefined;
  retryCount?: number | undefined;
  /** Fraction between 0 and 1, or an already-normalized percentage. */
  confidence?: number | undefined;
  steps?: readonly TaskStepDiagnostics[] | undefined;
}

const EMPTY = '—';
const MAX_REASON_LENGTH = 500;
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const API_KEY_PATTERN = /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}/gi;

/** Keeps a failure reason shareable even if an upstream service was careless. */
export function redactFailureReason(reason: string | undefined): string | undefined {
  if (reason === undefined) {
    return undefined;
  }
  return reason
    .replace(BEARER_PATTERN, `Bearer ${REDACTED}`)
    .replace(API_KEY_PATTERN, REDACTED)
    .slice(0, MAX_REASON_LENGTH);
}

function safeReason(reason: string | undefined): string {
  return redactFailureReason(reason) ?? EMPTY;
}

export function formatDuration(durationMs: number | undefined): string {
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs < 0) {
    return EMPTY;
  }
  if (durationMs < 1_000) {
    return `${Math.round(durationMs)} ms`;
  }
  if (durationMs < 60_000) {
    // Round to one decimal but never render "60.0 s" just below one minute.
    const seconds = Math.min(59.9, Math.round(durationMs / 100) / 10);
    return `${seconds.toFixed(1)} s`;
  }
  const minutes = Math.floor(durationMs / 60_000);
  const seconds = Math.round((durationMs % 60_000) / 1_000);
  return `${minutes}m ${seconds}s`;
}

export function formatConfidence(confidence: number | undefined): string {
  if (confidence === undefined || !Number.isFinite(confidence) || confidence < 0) {
    return EMPTY;
  }
  const percent = confidence <= 1 ? confidence * 100 : confidence;
  return `${Math.round(percent)}%`;
}

function count(value: number | undefined): string {
  return value === undefined ? EMPTY : value.toLocaleString();
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="truncate text-sm">{value}</dd>
    </div>
  );
}

function statusVariant(status: TaskStepStatus): 'destructive' | 'secondary' | 'outline' {
  if (status === 'failed') {
    return 'destructive';
  }
  return status === 'completed' ? 'secondary' : 'outline';
}

/**
 * Read-only task observability panel (§18.3).
 *
 * The running-task route mounts this from `research.get`; step records are not
 * exposed by the current IPC contract, so the panel renders an explicit
 * “No step records yet” state instead of inventing steps. It never derives or
 * invents missing values.
 */
export function TaskDiagnostics({ task }: { task: TaskDiagnosticsData }) {
  const t = useT();
  return (
    <section className="space-y-4" aria-label={t('common.taskDiagnostics.ariaLabel')}>
      <dl className="grid grid-cols-2 gap-3 rounded-lg border border-border p-3 sm:grid-cols-3">
        <Field label={t('common.taskDiagnostics.field.status')} value={task.status ?? EMPTY} />
        <Field
          label={t('common.taskDiagnostics.field.currentStep')}
          value={task.currentStep ?? EMPTY}
        />
        <Field
          label={t('common.taskDiagnostics.field.elapsed')}
          value={formatDuration(task.durationMs)}
        />
        <Field label={t('common.taskDiagnostics.field.inputs')} value={count(task.inputCount)} />
        <Field label={t('common.taskDiagnostics.field.outputs')} value={count(task.outputCount)} />
        <Field
          label={t('common.taskDiagnostics.field.sources')}
          value={task.sources?.join(', ') ?? EMPTY}
        />
        <Field label={t('common.taskDiagnostics.field.retries')} value={count(task.retryCount)} />
        <Field
          label={t('common.taskDiagnostics.field.confidence')}
          value={formatConfidence(task.confidence)}
        />
        <Field
          label={t('common.taskDiagnostics.field.failureReason')}
          value={safeReason(task.failureReason)}
        />
        <Field label={t('common.taskDiagnostics.field.task')} value={task.taskId} />
      </dl>

      {task.steps === undefined || task.steps.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('common.taskDiagnostics.empty')}</p>
      ) : (
        <ol className="space-y-2" aria-label={t('common.taskDiagnostics.stepsAriaLabel')}>
          {task.steps.map((step) => (
            <li key={step.id} className="rounded-lg border border-border p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="truncate text-sm font-medium">{step.name}</span>
                <Badge variant={statusVariant(step.status)}>{step.status}</Badge>
              </div>
              <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                <Field
                  label={t('common.taskDiagnostics.field.duration')}
                  value={formatDuration(step.durationMs)}
                />
                <Field
                  label={t('common.taskDiagnostics.field.inputs')}
                  value={count(step.inputCount)}
                />
                <Field
                  label={t('common.taskDiagnostics.field.outputs')}
                  value={count(step.outputCount)}
                />
                <Field
                  label={t('common.taskDiagnostics.field.source')}
                  value={step.source ?? EMPTY}
                />
                <Field
                  label={t('common.taskDiagnostics.field.error')}
                  value={step.errorCode ?? EMPTY}
                />
                <Field
                  label={t('common.taskDiagnostics.field.retries')}
                  value={count(step.retryCount)}
                />
                <Field
                  label={t('common.taskDiagnostics.field.confidence')}
                  value={formatConfidence(step.confidence)}
                />
              </dl>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
