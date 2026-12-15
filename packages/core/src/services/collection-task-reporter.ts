import type {
  CollectionFailure,
  CollectionTaskEvent,
  JsonObject,
  JsonValue,
  ResearchTask,
  ResearchTaskInput,
  ResearchTaskStep,
  TaskStatus,
} from '@product-scout/contracts';
import type { ResearchTaskEventRepository } from '@product-scout/database';
import { REDACTED, newId } from '@product-scout/shared';
import { canTransition, type UpdateTaskInput } from '@product-scout/task-engine';

import type { EventBus } from '../events/event-bus.ts';
import type { ResearchTaskStore } from './research-task-store.ts';

const MAX_MESSAGE_LENGTH = 500;
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const API_KEY_PATTERN = /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}/gi;
const COOKIE_HEADER_PATTERN = /\b(?:set-cookie|cookie)\s*[:=]\s*[^\r\n]+/gi;
const SENSITIVE_PARAM_PATTERN =
  /\b(password|access_token|refresh_token|id_token|token|sessionid|session_id|session|sid|auth|authorization)\s*=\s*[^\s&;,"'<>]+/gi;
const SCRIPT_STYLE_PATTERN = /<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi;
const HTML_TAG_PATTERN = /<[^>]+>/g;
const SENSITIVE_JSON_KEYS = new Set([
  'password',
  'passwd',
  'access_token',
  'refresh_token',
  'id_token',
  'token',
  'sessionid',
  'session_id',
  'session',
  'sid',
  'auth',
  'authorization',
  'api_key',
  'apikey',
  'api-key',
  'secret',
  'client_secret',
  'cookie',
]);
const JSON_SENSITIVE_FIELD_PATTERN = /(["'])([^"'\s]+)\1\s*:\s*(["'])(?:\\[\s\S]|(?!\3)[^\\])*\3/gi;

function redactSensitiveParam(_match: string, key: string): string {
  return `${key}=${REDACTED}`;
}

function redactSensitiveJsonField(
  match: string,
  keyQuote: string,
  key: string,
  valueQuote: string,
): string {
  if (!SENSITIVE_JSON_KEYS.has(key.toLowerCase())) {
    return match;
  }
  return `${keyQuote}${key}${keyQuote}: ${valueQuote}${REDACTED}${valueQuote}`;
}

/** Redacts sensitive query parameters from an event URL before persistence. */
export function redactTaskUrl(url: string): string {
  return url.replace(SENSITIVE_PARAM_PATTERN, redactSensitiveParam);
}

/**
 * Removes credentials, cookies and raw HTML from persisted/displayed messages
 * and caps them at a shareable length. Mirrors the renderer's
 * `redactFailureReason`, widened for persisted task timelines.
 */
export function redactTaskMessage(message: string): string {
  return message
    .replace(SCRIPT_STYLE_PATTERN, ' ')
    .replace(HTML_TAG_PATTERN, ' ')
    .replace(BEARER_PATTERN, `Bearer ${REDACTED}`)
    .replace(API_KEY_PATTERN, REDACTED)
    .replace(COOKIE_HEADER_PATTERN, REDACTED)
    .replace(JSON_SENSITIVE_FIELD_PATTERN, redactSensitiveJsonField)
    .replace(SENSITIVE_PARAM_PATTERN, redactSensitiveParam)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_MESSAGE_LENGTH);
}

function redactJson(value: unknown): JsonValue {
  if (typeof value === 'string') {
    return redactTaskMessage(value);
  }
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactJson(item));
  }
  if (typeof value === 'object') {
    const result: Record<string, JsonValue> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (entry !== undefined) {
        result[key] = SENSITIVE_JSON_KEYS.has(key.toLowerCase()) ? REDACTED : redactJson(entry);
      }
    }
    return result;
  }
  return null;
}

/** Redacts text/context inside a structured failure before persistence. */
export function sanitizeCollectionFailure(failure: CollectionFailure): CollectionFailure {
  const message = redactTaskMessage(failure.message) || failure.code;
  const sanitized: CollectionFailure = {
    ...failure,
    message,
  };
  if (failure.context !== undefined) {
    sanitized.context = redactJson(failure.context) as JsonObject;
  }
  return sanitized;
}

export interface AppendCollectionTaskEventInput {
  id?: string;
  attemptId?: string;
  at?: string;
  level: CollectionTaskEvent['level'];
  type: CollectionTaskEvent['type'];
  code?: string;
  message?: string;
  stage?: string;
  pageIndex?: number;
  url?: string;
  data?: JsonObject;
}

export interface NoteCollectionFailureOptions {
  nextAttemptAt?: string | null;
  eventType?: 'retry_scheduled' | 'blocked' | 'failed' | 'ingestion_failed';
}

export interface CollectionTaskReporterDeps {
  tasks: ResearchTaskStore;
  taskEvents: ResearchTaskEventRepository;
  events?: EventBus | undefined;
  now?: (() => Date) | undefined;
  createId?: (() => string) | undefined;
}

/**
 * Persists task-level summary fields and append-only timeline events, then
 * notifies renderer listeners on the event bus.
 *
 * State-changing methods only move through transitions accepted by the XState
 * task machine. Where a direct edge is not declared (for example pending ->
 * blocked) the task is briefly promoted to running first.
 */
export class CollectionTaskReporter {
  private readonly tasks: ResearchTaskStore;
  private readonly taskEvents: ResearchTaskEventRepository;
  private readonly events: EventBus | undefined;
  private readonly now: () => Date;
  private readonly createId: () => string;

  constructor(deps: CollectionTaskReporterDeps) {
    this.tasks = deps.tasks;
    this.taskEvents = deps.taskEvents;
    this.events = deps.events;
    this.now = deps.now ?? (() => new Date());
    this.createId = deps.createId ?? newId;
  }

  append(taskId: string, input: AppendCollectionTaskEventInput): CollectionTaskEvent {
    const at = input.at ?? this.timestamp();
    const message = input.message === undefined ? undefined : redactTaskMessage(input.message);
    return this.taskEvents.append({
      ...(input.id === undefined ? {} : { id: input.id }),
      taskId,
      ...(input.attemptId === undefined ? {} : { attemptId: input.attemptId }),
      at,
      level: input.level,
      type: input.type,
      ...(input.code === undefined ? {} : { code: input.code }),
      ...(message === undefined || message.length === 0 ? {} : { message }),
      ...(input.stage === undefined ? {} : { stage: input.stage }),
      ...(input.pageIndex === undefined ? {} : { pageIndex: input.pageIndex }),
      ...(input.url === undefined ? {} : { url: redactTaskUrl(input.url) }),
      data: input.data === undefined ? {} : (redactJson(input.data) as JsonObject),
    });
  }

  progress(taskId: string, message: string, stage?: string): ResearchTask | undefined {
    const task = this.tasks.getTask(taskId);
    if (task === undefined) {
      return undefined;
    }
    const safeMessage = redactTaskMessage(message) || 'Collection progress updated';
    const at = this.timestamp();
    this.tasks.updateTask(taskId, {
      lastProgressMessage: safeMessage,
      lastActivityAt: at,
      ...(stage === undefined ? {} : { lastStage: stage }),
    });
    this.append(taskId, {
      level: 'info',
      type: 'progress',
      message: safeMessage,
      ...(stage === undefined ? {} : { stage }),
    });
    const updated = this.tasks.getTask(taskId);
    if (updated !== undefined) {
      this.emitUpdated(updated);
      this.emitProgress(updated, safeMessage);
    }
    return updated;
  }

  accepted(taskId: string, attemptId: string, at: string): ResearchTask | undefined {
    const task = this.tasks.getTask(taskId);
    if (task === undefined) {
      return undefined;
    }
    this.tasks.updateTask(taskId, {
      lastActivityAt: at,
      lastStage: 'accepted',
      lastProgressMessage: 'Task accepted',
    });
    this.append(taskId, {
      attemptId,
      at,
      level: 'info',
      type: 'accepted',
      message: 'Task accepted',
      stage: 'accepted',
      data: { attemptId },
    });
    const updated = this.tasks.getTask(taskId);
    if (updated !== undefined) {
      this.emitUpdated(updated);
      this.emitProgress(updated, 'Task accepted');
    }
    return updated;
  }

  markRetryScheduled(
    taskId: string,
    failure: CollectionFailure,
    nextAttemptAt: string,
  ): ResearchTask | undefined {
    const task = this.tasks.getTask(taskId);
    if (task === undefined || isTerminal(task.status)) {
      return undefined;
    }
    const sanitized = sanitizeCollectionFailure(failure);
    const at = this.timestamp();
    const updated = this.moveStatus(task, 'retry_scheduled', {
      ...failureFields(sanitized, at),
      nextAttemptAt,
    });
    this.append(taskId, {
      at,
      level: 'warning',
      type: 'retry_scheduled',
      code: sanitized.code,
      message: sanitized.message,
      stage: sanitized.stage,
      ...(sanitized.pageIndex === undefined ? {} : { pageIndex: sanitized.pageIndex }),
      data: { failure: sanitized as unknown as JsonObject, nextAttemptAt },
    });
    if (updated !== undefined) {
      this.emitUpdated(updated);
      this.emitProgress(updated, sanitized.message);
    }
    return updated;
  }

  markBlocked(taskId: string, failure: CollectionFailure): ResearchTask | undefined {
    const task = this.tasks.getTask(taskId);
    if (task === undefined || isTerminal(task.status)) {
      return undefined;
    }
    const sanitized = sanitizeCollectionFailure(failure);
    const at = this.timestamp();
    const updated = this.moveStatus(task, 'blocked', {
      ...failureFields(sanitized, at),
      nextAttemptAt: null,
    });
    this.append(taskId, {
      at,
      level: 'warning',
      type: 'blocked',
      code: sanitized.code,
      message: sanitized.message,
      stage: sanitized.stage,
      ...(sanitized.pageIndex === undefined ? {} : { pageIndex: sanitized.pageIndex }),
      data: { failure: sanitized as unknown as JsonObject },
    });
    if (updated !== undefined) {
      this.emitUpdated(updated);
      this.emitProgress(updated, sanitized.message);
    }
    return updated;
  }

  markFailed(taskId: string, failure: CollectionFailure): ResearchTask | undefined {
    const task = this.tasks.getTask(taskId);
    if (task === undefined || isTerminal(task.status)) {
      return undefined;
    }
    const sanitized = sanitizeCollectionFailure(failure);
    const at = this.timestamp();
    const updated = this.moveStatus(task, 'failed', {
      ...failureFields(sanitized, at),
      nextAttemptAt: null,
      completedAt: at,
    });
    this.append(taskId, {
      at,
      level: 'error',
      type: 'failed',
      code: sanitized.code,
      message: sanitized.message,
      stage: sanitized.stage,
      ...(sanitized.pageIndex === undefined ? {} : { pageIndex: sanitized.pageIndex }),
      data: { failure: sanitized as unknown as JsonObject },
    });
    if (updated !== undefined) {
      this.emitUpdated(updated);
      this.emitProgress(updated, sanitized.message);
    }
    return updated;
  }

  /**
   * Updates failure summary/event without changing task status. Used when a
   * platform fails retryablly while a sibling platform is still running, so
   * the overall task stays running until the outcome helper settles.
   */
  noteFailure(
    taskId: string,
    failure: CollectionFailure,
    options: NoteCollectionFailureOptions = {},
  ): ResearchTask | undefined {
    const task = this.tasks.getTask(taskId);
    if (task === undefined || isTerminal(task.status)) {
      return undefined;
    }
    const sanitized = sanitizeCollectionFailure(failure);
    const at = this.timestamp();
    const eventType = options.eventType ?? defaultFailureEventType(sanitized);
    const nextAttemptAt = options.nextAttemptAt === undefined ? null : options.nextAttemptAt;
    this.tasks.updateTask(taskId, {
      ...failureFields(sanitized, at),
      nextAttemptAt,
    });
    this.append(taskId, {
      at,
      level: eventType === 'failed' ? 'error' : 'warning',
      type: eventType,
      code: sanitized.code,
      message: sanitized.message,
      stage: sanitized.stage,
      ...(sanitized.pageIndex === undefined ? {} : { pageIndex: sanitized.pageIndex }),
      data: {
        failure: sanitized as unknown as JsonObject,
        ...(nextAttemptAt === null ? {} : { nextAttemptAt }),
      },
    });
    const updated = this.tasks.getTask(taskId);
    if (updated !== undefined) {
      this.emitUpdated(updated);
      this.emitProgress(updated, sanitized.message);
    }
    return updated;
  }

  /**
   * Clears failure fields and optionally moves the task to `status`
   * (cancellation or resume). Emits a timeline event and bus notifications.
   */
  clearFailure(taskId: string, status?: TaskStatus): ResearchTask | undefined {
    const task = this.tasks.getTask(taskId);
    if (task === undefined) {
      return undefined;
    }
    if (status !== undefined && isTerminal(task.status) && task.status !== status) {
      // Terminal states are immutable; only clear summary fields when the
      // requested target differs.
      const at = this.timestamp();
      this.tasks.updateTask(taskId, {
        lastFailure: null,
        lastStage: null,
        lastProgressMessage: null,
        lastActivityAt: at,
        nextAttemptAt: null,
      });
      const updatedTask = this.tasks.getTask(taskId);
      if (updatedTask !== undefined) {
        this.emitUpdated(updatedTask);
      }
      return updatedTask;
    }

    const at = this.timestamp();
    const extra: UpdateTaskInput<ResearchTaskInput> = {
      lastFailure: null,
      lastStage: null,
      lastProgressMessage: null,
      lastActivityAt: at,
      nextAttemptAt: null,
    };
    if (status === 'running' && task.startedAt === undefined) {
      extra.startedAt = at;
    }
    if (status === 'cancelled') {
      extra.completedAt = at;
    }
    const updated =
      status === undefined
        ? updateFields(this.tasks, task, extra)
        : this.moveStatus(task, status, extra);
    const eventType: CollectionTaskEvent['type'] =
      status === 'cancelled' ? 'cancelled' : status === 'failed' ? 'failed' : 'resumed';
    const message =
      status === 'cancelled'
        ? 'Collection cancelled'
        : status === 'failed'
          ? 'Task failed'
          : status === 'running' || status === undefined
            ? 'Collection resumed'
            : 'Task updated';
    this.append(taskId, {
      at,
      level: 'info',
      type: eventType,
      message,
      ...(status === undefined ? {} : { stage: status }),
    });
    if (updated !== undefined) {
      this.emitUpdated(updated);
      this.emitProgress(updated, message);
    }
    return updated;
  }

  private moveStatus(
    task: ResearchTask,
    target: TaskStatus,
    extra: UpdateTaskInput<ResearchTaskInput>,
  ): ResearchTask | undefined {
    const current = this.tasks.getTask(task.id) ?? task;
    if (current.status === target) {
      return updateFields(this.tasks, current, extra);
    }

    if (canTransition(current.status, target)) {
      return updateFields(this.tasks, current, { ...extra, status: target });
    }

    if (canTransition(current.status, 'running') && target !== 'running') {
      const at = this.timestamp();
      this.tasks.updateTask(task.id, {
        status: 'running',
        ...(current.startedAt === undefined ? { startedAt: at } : {}),
      });
      return updateFields(
        this.tasks,
        { ...current, status: 'running' },
        { ...extra, status: target },
      );
    }

    // No legal path (for example blocked -> failed). Keep the observable
    // status and still persist the summary; callers/cancel own that edge.
    return updateFields(this.tasks, current, extra);
  }

  private emitUpdated(task: ResearchTask): void {
    this.events?.emit('research.task.updated', task);
  }

  private emitProgress(task: ResearchTask, message: string): void {
    this.events?.emit('research.task.progress', {
      taskId: task.id,
      status: task.status,
      progress: task.progress,
      message,
    });
  }

  private timestamp(): string {
    return this.now().toISOString();
  }
}

function failureFields(failure: CollectionFailure, at: string): UpdateTaskInput<ResearchTaskInput> {
  return {
    lastFailure: failure,
    lastStage: failure.stage,
    lastProgressMessage: failure.message,
    lastActivityAt: at,
    attemptCount: failure.attempt,
  };
}

function defaultFailureEventType(
  failure: CollectionFailure,
): 'retry_scheduled' | 'blocked' | 'failed' {
  if (failure.kind === 'needs_user') {
    return 'blocked';
  }
  if (failure.kind === 'invalid_input' || failure.kind === 'permanent') {
    return 'failed';
  }
  return 'retry_scheduled';
}

function updateFields(
  tasks: ResearchTaskStore,
  _task: ResearchTask,
  patch: UpdateTaskInput<ResearchTaskInput>,
): ResearchTask | undefined {
  tasks.updateTask(_task.id, patch);
  return tasks.getTask(_task.id);
}

function isTerminal(status: TaskStatus): boolean {
  return (
    status === 'completed' || status === 'partial' || status === 'failed' || status === 'cancelled'
  );
}

// Re-exported for callers that inspect step failure JSON.
export type { ResearchTaskStep };
