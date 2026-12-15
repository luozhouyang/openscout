import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';

import {
  CollectResultPayloadSchema,
  CollectionEventSchema,
  DESKTOP_FOCUS_ENVELOPE_TYPE,
  type CollectAction,
  type CollectPlatform,
  type CollectResultAckPayload,
  type CollectTaskMode,
  type CollectTaskPayload,
  type CollectionEvent,
  type CollectionFailure,
  type MessageEnvelope,
} from '@product-scout/contracts';
import { AppError } from '@product-scout/shared';

export const DEFAULT_TASK_ACCEPT_TIMEOUT_MS = 10_000;
export const DEFAULT_TASK_LEASE_MS = 60_000;

export interface CollectTaskRequest {
  taskId?: string;
  platform: CollectPlatform;
  action: CollectAction;
  query?: string;
  url: string;
  maxItems?: number;
  /** Per-task page cap; omitted keeps the extension's default. */
  maxPages?: number;
  checkpoint?: string;
  /** Delivery semantic; omitted keeps the extension's legacy behavior. */
  mode?: CollectTaskMode;
  /** Stable per-delivery attempt id echoed on accepted/failed events. */
  attemptId?: string;
  /** Desktop-side lease duration for heartbeat expiry. */
  leaseMs?: number;
  /** Explicitly re-run an extension task that already reached a terminal state. */
  rerun?: boolean;
  /** Clear the extension's persisted captcha/403 pause before collecting. */
  clearAttention?: boolean;
}

export interface CollectControlRequest {
  taskId: string;
  action: 'pause' | 'resume' | 'cancel';
  checkpoint?: string;
}

export interface CollectResultAckRequest {
  taskId: string;
  pageIndex: number;
  chunkIndex: number;
  processedAt?: string;
}

export interface StartTaskResult {
  taskId: string;
  attemptId: string;
  acceptedAt: string;
}

export interface CollectResult {
  taskId: string;
  platform: string;
  pageUrl: string;
  records: unknown[];
  extractedAt: string;
  warnings: string[];
  chunkCount: number;
  /** Last page cursor reported by the extension, when pagination continues. */
  nextCheckpoint?: string;
}

export interface ExtensionGatewayOptions {
  /** Writes an envelope to the connected extension client (usually server.send). */
  send: (envelope: MessageEnvelope) => void;
  /** Reveals and focuses the desktop window when the extension asks for it. */
  onFocusRequested?: () => void;
  acceptTimeoutMs?: number;
  /** Default lease duration after task acceptance (60s). */
  defaultLeaseMs?: number;
  /** Alias for `defaultLeaseMs`. */
  leaseMs?: number;
  createId?: () => string;
  now?: () => Date;
}

type PendingTaskMode = 'start' | 'complete';
type CollectTaskEnvelopePayload = CollectTaskPayload & { rerun?: boolean };

interface PendingTask {
  taskId: string;
  mode: PendingTaskMode;
  attemptId: string;
  /** Whether attemptId is part of the negotiated protocol (sent/requested). */
  attemptKnown: boolean;
  leaseMs: number;
  accepted: boolean;
  acceptedAt: string | undefined;
  lastActivityAt: number;
  acceptTimer: NodeJS.Timeout | undefined;
  leaseTimer: NodeJS.Timeout | undefined;
  chunks: Set<string>;
  records: unknown[];
  platform: string;
  pageUrl: string;
  extractedAt: string;
  warnings: string[];
  totalChunks: number | undefined;
  nextCheckpoint: string | undefined;
  resolveAccept?: ((result: StartTaskResult) => void) | undefined;
  rejectAccept?: ((error: unknown) => void) | undefined;
  resolveComplete?: ((result: CollectResult) => void) | undefined;
  rejectComplete?: ((error: unknown) => void) | undefined;
}

/**
 * Anti-bot failures must not be re-dispatched: retrying the same 429/403 or
 * captcha page only deepens the block. The extension persists these codes and
 * the desktop translates them into non-retryable AppErrors.
 */
const NON_RETRYABLE_EXTENSION_CODES: ReadonlySet<string> = new Set([
  'RATE_LIMITED',
  'FORBIDDEN',
  'CAPTCHA',
  'BLOCKED',
  'AUTH_STATE_MISMATCH',
]);

/** How long late terminal events are suppressed after a task settles. */
const TERMINAL_RETENTION_MS = 60_000;

function eventAttemptId(event: CollectionEvent): string | undefined {
  if (
    event.type === 'task.accepted' ||
    event.type === 'task.heartbeat' ||
    event.type === 'task.failed'
  ) {
    return event.attemptId;
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function failureFromTaskFailed(
  taskId: string,
  error: string,
  errorCode: string | undefined,
): AppError {
  const retryable = errorCode === undefined || !NON_RETRYABLE_EXTENSION_CODES.has(errorCode);
  return new AppError(errorCode === 'RATE_LIMITED' ? 'RATE_LIMITED' : 'EXTRACTION_FAILED', error, {
    retryable,
    context: {
      taskId,
      ...(errorCode === undefined ? {} : { extensionErrorCode: errorCode }),
    },
  });
}

function failureFromStructuredFailure(
  taskId: string,
  failure: CollectionFailure,
  errorCode: string | undefined,
): AppError {
  const code =
    failure.code === 'RATE_LIMITED' || failure.kind === 'rate_limited'
      ? 'RATE_LIMITED'
      : 'EXTRACTION_FAILED';
  return new AppError(code, failure.message, {
    retryable: failure.retryable,
    context: {
      taskId,
      extensionErrorCode: errorCode ?? failure.code,
      failureCode: failure.code,
      failureKind: failure.kind,
      failure,
      ...(failure.retryAfterMs === undefined ? {} : { retryAfterMs: failure.retryAfterMs }),
      ...(failure.pageIndex === undefined ? {} : { pageIndex: failure.pageIndex }),
    },
  });
}

function buildTaskPayload(
  request: CollectTaskRequest,
  taskId: string,
  protocol?: { mode: CollectTaskMode; attemptId: string; leaseMs: number },
): CollectTaskEnvelopePayload {
  const payload: CollectTaskEnvelopePayload = {
    taskId,
    platform: request.platform,
    action: request.action,
    url: request.url,
  };
  if (request.query !== undefined) {
    payload.query = request.query;
  }
  if (request.maxItems !== undefined) {
    payload.maxItems = request.maxItems;
  }
  if (request.maxPages !== undefined) {
    payload.maxPages = request.maxPages;
  }
  if (request.checkpoint !== undefined) {
    payload.checkpoint = request.checkpoint;
  }
  if (request.rerun === true) {
    payload.rerun = true;
  }
  if (request.clearAttention === true) {
    payload.clearAttention = true;
  }
  if (protocol !== undefined) {
    payload.mode = protocol.mode;
    payload.attemptId = protocol.attemptId;
    payload.leaseMs = protocol.leaseMs;
  } else {
    if (request.mode !== undefined) {
      payload.mode = request.mode;
    }
    if (request.attemptId !== undefined) {
      payload.attemptId = request.attemptId;
    }
    if (request.leaseMs !== undefined) {
      payload.leaseMs = request.leaseMs;
    }
  }
  return payload;
}

/**
 * Desktop-side extension gateway. It sends collect tasks over the browser
 * channel socket, waits for acceptance, de-duplicates result chunks by
 * `${taskId}:${pageIndex}:${chunkIndex}` and re-emits protocol events.
 */
export class ExtensionGateway {
  readonly #send: (envelope: MessageEnvelope) => void;
  readonly #acceptTimeoutMs: number;
  readonly #defaultLeaseMs: number;
  readonly #createId: () => string;
  readonly #now: () => Date;
  readonly #onFocusRequested: (() => void) | undefined;
  readonly #emitter = new EventEmitter();
  readonly #pending = new Map<string, PendingTask>();
  /** Recently settled task attempts, keyed taskId -> attemptId -> expiry ms. */
  readonly #terminal = new Map<string, Map<string, number>>();
  #disposed = false;

  constructor(options: ExtensionGatewayOptions) {
    this.#send = options.send;
    this.#acceptTimeoutMs = options.acceptTimeoutMs ?? DEFAULT_TASK_ACCEPT_TIMEOUT_MS;
    this.#defaultLeaseMs = options.defaultLeaseMs ?? options.leaseMs ?? DEFAULT_TASK_LEASE_MS;
    this.#createId = options.createId ?? (() => randomUUID());
    this.#now = options.now ?? (() => new Date());
    this.#onFocusRequested = options.onFocusRequested;
  }

  get pendingCount(): number {
    return this.#pending.size;
  }

  get defaultLeaseMs(): number {
    return this.#defaultLeaseMs;
  }

  /** Subscribes to collection events; returns an unsubscribe function. */
  onEvent(listener: (event: CollectionEvent) => void): () => void {
    this.#emitter.on('event', listener);
    return () => {
      this.#emitter.off('event', listener);
    };
  }

  /** Subscribes to a specific event type (e.g. `task.progress`). */
  onEventType(
    type: CollectionEvent['type'],
    listener: (event: CollectionEvent) => void,
  ): () => void {
    this.#emitter.on(type, listener);
    return () => {
      this.#emitter.off(type, listener);
    };
  }

  /**
   * Sends a collect.task and resolves once the extension confirms acceptance.
   * The task keeps running in the background under the gateway lease.
   */
  startTask(request: CollectTaskRequest): Promise<StartTaskResult> {
    if (this.#disposed) {
      return Promise.reject(new AppError('INTERNAL_ERROR', 'Extension gateway has been disposed'));
    }

    const taskId = request.taskId ?? randomUUID();
    if (this.#pending.has(taskId)) {
      return Promise.reject(
        new AppError('INVALID_INPUT', `Collection task ${taskId} is already pending`, {
          context: { taskId },
        }),
      );
    }
    const attemptId = request.attemptId ?? randomUUID();
    const mode = request.mode ?? 'start';
    const leaseMs = request.leaseMs ?? this.#defaultLeaseMs;
    const payload = buildTaskPayload(request, taskId, { mode, attemptId, leaseMs });
    const envelope: MessageEnvelope<CollectTaskEnvelopePayload> = {
      id: this.#createId(),
      version: '1',
      type: 'collect.task',
      timestamp: this.#now().toISOString(),
      source: 'desktop',
      target: 'extension',
      correlationId: taskId,
      payload,
    };

    let resolveAccept!: (result: StartTaskResult) => void;
    let rejectAccept!: (error: unknown) => void;
    const promise = new Promise<StartTaskResult>((resolve, reject) => {
      resolveAccept = resolve;
      rejectAccept = reject;
    });

    const pending: PendingTask = {
      taskId,
      mode: 'start',
      attemptId,
      attemptKnown: true,
      leaseMs,
      accepted: false,
      acceptedAt: undefined,
      lastActivityAt: this.#now().getTime(),
      acceptTimer: undefined,
      leaseTimer: undefined,
      chunks: new Set(),
      records: [],
      platform: request.platform,
      pageUrl: request.url,
      extractedAt: this.#now().toISOString(),
      warnings: [],
      totalChunks: undefined,
      nextCheckpoint: undefined,
      resolveAccept,
      rejectAccept,
    };
    this.#registerPending(pending);

    try {
      this.#send(envelope);
    } catch (error) {
      this.#failTask(
        taskId,
        new AppError('BROWSER_DISCONNECTED', 'Failed to send collect.task to the extension', {
          retryable: true,
          cause: error,
          context: { taskId },
        }),
      );
    }

    return promise;
  }

  /** Sends a collect.task and resolves when all result chunks arrived. */
  sendTask(request: CollectTaskRequest): Promise<CollectResult> {
    if (this.#disposed) {
      return Promise.reject(new AppError('INTERNAL_ERROR', 'Extension gateway has been disposed'));
    }

    const taskId = request.taskId ?? randomUUID();
    if (this.#pending.has(taskId)) {
      return Promise.reject(
        new AppError('INVALID_INPUT', `Collection task ${taskId} is already pending`, {
          context: { taskId },
        }),
      );
    }
    const payload = buildTaskPayload(request, taskId);
    const envelope: MessageEnvelope<CollectTaskEnvelopePayload> = {
      id: this.#createId(),
      version: '1',
      type: 'collect.task',
      timestamp: this.#now().toISOString(),
      source: 'desktop',
      target: 'extension',
      correlationId: taskId,
      payload,
    };

    let resolveComplete!: (result: CollectResult) => void;
    let rejectComplete!: (error: unknown) => void;
    const promise = new Promise<CollectResult>((resolve, reject) => {
      resolveComplete = resolve;
      rejectComplete = reject;
    });

    const pending: PendingTask = {
      taskId,
      mode: 'complete',
      attemptId: request.attemptId ?? randomUUID(),
      attemptKnown: request.attemptId !== undefined,
      leaseMs: request.leaseMs ?? this.#defaultLeaseMs,
      accepted: false,
      acceptedAt: undefined,
      lastActivityAt: this.#now().getTime(),
      acceptTimer: undefined,
      leaseTimer: undefined,
      chunks: new Set(),
      records: [],
      platform: request.platform,
      pageUrl: request.url,
      extractedAt: this.#now().toISOString(),
      warnings: [],
      totalChunks: undefined,
      nextCheckpoint: undefined,
      resolveComplete,
      rejectComplete,
    };
    this.#registerPending(pending);

    try {
      this.#send(envelope);
    } catch (error) {
      this.#failTask(
        taskId,
        new AppError('BROWSER_DISCONNECTED', 'Failed to send collect.task to the extension', {
          retryable: true,
          cause: error,
          context: { taskId },
        }),
      );
    }

    return promise;
  }

  /**
   * Acknowledges a committed result chunk so the extension can mark the rows
   * delivered and prune them. Sent after ingestion succeeds.
   */
  ackResult(request: CollectResultAckRequest): Promise<void> {
    if (this.#disposed) {
      return Promise.reject(new AppError('INTERNAL_ERROR', 'Extension gateway has been disposed'));
    }

    const now = this.#now().toISOString();
    const payload: CollectResultAckPayload = {
      taskId: request.taskId,
      pageIndex: request.pageIndex,
      chunkIndex: request.chunkIndex,
      processedAt: request.processedAt ?? now,
    };
    const envelope: MessageEnvelope<CollectResultAckPayload> = {
      id: this.#createId(),
      version: '1',
      type: 'collect.result.ack',
      timestamp: now,
      source: 'desktop',
      target: 'extension',
      correlationId: request.taskId,
      payload,
    };

    try {
      this.#send(envelope);
    } catch (error) {
      return Promise.reject(
        new AppError('BROWSER_DISCONNECTED', 'Failed to send collect.result.ack to the extension', {
          retryable: true,
          cause: error,
          context: { taskId: request.taskId },
        }),
      );
    }

    return Promise.resolve();
  }

  /**
   * Sends a lifecycle control (pause/resume/cancel) to the extension.
   * Cancelling a task also rejects its pending `sendTask` promise so callers
   * do not wait for a result that will never arrive.
   */
  sendControl(request: CollectControlRequest): Promise<void> {
    if (this.#disposed) {
      return Promise.reject(new AppError('INTERNAL_ERROR', 'Extension gateway has been disposed'));
    }

    const payload: Record<string, unknown> = { taskId: request.taskId };
    if (request.checkpoint !== undefined) {
      payload.checkpoint = request.checkpoint;
    }

    const envelope: MessageEnvelope<Record<string, unknown>> = {
      id: this.#createId(),
      version: '1',
      type: `collect.${request.action}`,
      timestamp: this.#now().toISOString(),
      source: 'desktop',
      target: 'extension',
      correlationId: request.taskId,
      payload,
    };

    try {
      this.#send(envelope);
    } catch (error) {
      return Promise.reject(
        new AppError('BROWSER_DISCONNECTED', 'Failed to send a collection control message', {
          retryable: true,
          cause: error,
          context: { taskId: request.taskId },
        }),
      );
    }

    if (request.action === 'cancel' && this.#pending.has(request.taskId)) {
      this.#failTask(
        request.taskId,
        new AppError('TASK_CANCELLED', 'Collection task cancelled', {
          context: { taskId: request.taskId },
        }),
      );
    }

    return Promise.resolve();
  }

  /** Routes one validated envelope received from the extension client. */
  handleEnvelope(envelope: MessageEnvelope): void {
    if (envelope.type === DESKTOP_FOCUS_ENVELOPE_TYPE) {
      this.#onFocusRequested?.();
      return;
    }

    if (envelope.type === 'collect.result') {
      this.#handleResult(envelope);
      return;
    }

    const payload = isRecord(envelope.payload) ? envelope.payload : {};
    const eventResult = CollectionEventSchema.safeParse({
      ...payload,
      type: envelope.type,
    });
    if (!eventResult.success) {
      return;
    }

    const event = eventResult.data;

    // Late terminal events for an already settled task/attempt must not be
    // re-emitted (for example after a lease expiry).
    if (
      (event.type === 'task.failed' || event.type === 'task.completed') &&
      this.#isTerminalReplay(event)
    ) {
      return;
    }

    const pending = this.#pending.get(event.taskId);
    if (pending !== undefined) {
      const incomingAttemptId = eventAttemptId(event);
      if (incomingAttemptId !== undefined) {
        if (!pending.attemptKnown) {
          pending.attemptId = incomingAttemptId;
          pending.attemptKnown = true;
        } else if (incomingAttemptId !== pending.attemptId) {
          // Stale event from a different attempt: do not touch the current
          // pending task or emit the event.
          return;
        }
      }

      switch (event.type) {
        case 'task.accepted': {
          this.#handleAccepted(pending, event);
          break;
        }
        case 'task.heartbeat':
        case 'task.progress':
        case 'task.result': {
          this.#touch(pending);
          break;
        }
        case 'task.failed': {
          const error =
            event.failure !== undefined
              ? failureFromStructuredFailure(event.taskId, event.failure, event.errorCode)
              : failureFromTaskFailed(event.taskId, event.error, event.errorCode);
          this.#failTask(event.taskId, error);
          break;
        }
        case 'task.completed': {
          this.#completeTask(pending);
          break;
        }
      }
    }

    // Settle the pending task before notifying subscribers so a throwing
    // listener cannot leave a promise unresolved.
    this.#emitEvent(event);
  }

  /** Rejects every in-flight task after the extension client disconnects. */
  handleDisconnect(): void {
    for (const taskId of Array.from(this.#pending.keys())) {
      const pending = this.#pending.get(taskId);
      if (pending === undefined) {
        continue;
      }
      const failure: CollectionFailure = {
        code: 'BROWSER_DISCONNECTED',
        kind: 'transient',
        message: 'Extension client disconnected',
        stage: 'extension',
        retryable: true,
        attempt: 1,
        platform: pending.platform,
        context: { taskId, attemptId: pending.attemptId },
      };
      const error = new AppError('BROWSER_DISCONNECTED', failure.message, {
        retryable: true,
        context: {
          taskId,
          attemptId: pending.attemptId,
          failureCode: failure.code,
          failureKind: failure.kind,
          failure,
        },
      });
      this.#failTask(taskId, error, { emitFailure: true, failure });
    }
  }

  dispose(): void {
    if (this.#disposed) {
      return;
    }
    this.handleDisconnect();
    this.#disposed = true;
    this.#emitter.removeAllListeners();
  }

  #registerPending(pending: PendingTask): void {
    const acceptTimer = setTimeout(() => {
      const current = this.#pending.get(pending.taskId);
      if (current !== pending) {
        return;
      }
      this.#clearPendingTimers(pending);
      this.#pending.delete(pending.taskId);
      this.#recordTerminal(pending.taskId, pending.attemptId);
      const message = `Timed out waiting for task.accepted after ${this.#acceptTimeoutMs}ms`;
      const failure: CollectionFailure = {
        code: 'ACCEPT_TIMEOUT',
        kind: 'transient',
        message,
        stage: 'extension',
        retryable: true,
        attempt: 1,
        platform: pending.platform,
        context: { taskId: pending.taskId, attemptId: pending.attemptId },
      };
      const error = new AppError('BROWSER_DISCONNECTED', message, {
        retryable: true,
        context: {
          taskId: pending.taskId,
          attemptId: pending.attemptId,
          failureCode: failure.code,
          failureKind: failure.kind,
          failure,
        },
      });
      if (pending.mode === 'start') {
        const reject = pending.rejectAccept;
        pending.resolveAccept = undefined;
        pending.rejectAccept = undefined;
        reject?.(error);
      } else {
        const reject = pending.rejectComplete;
        pending.resolveComplete = undefined;
        pending.rejectComplete = undefined;
        reject?.(error);
      }
    }, this.#acceptTimeoutMs);
    acceptTimer.unref?.();
    pending.acceptTimer = acceptTimer;
    this.#terminal.get(pending.taskId)?.delete(pending.attemptId);
    this.#pending.set(pending.taskId, pending);
  }

  #handleAccepted(pending: PendingTask, event: CollectionEvent & { type: 'task.accepted' }): void {
    if (!pending.accepted) {
      pending.accepted = true;
      if (pending.acceptTimer !== undefined) {
        clearTimeout(pending.acceptTimer);
        pending.acceptTimer = undefined;
      }
      const acceptedAt = event.acceptedAt ?? this.#now().toISOString();
      pending.acceptedAt = acceptedAt;
      if (event.attemptId !== undefined && !pending.attemptKnown) {
        pending.attemptId = event.attemptId;
        pending.attemptKnown = true;
      }
      if (pending.mode === 'start') {
        const resolve = pending.resolveAccept;
        pending.resolveAccept = undefined;
        pending.rejectAccept = undefined;
        resolve?.({
          taskId: pending.taskId,
          attemptId: pending.attemptId,
          acceptedAt,
        });
      }
    }
    // Every accepted event (including duplicate deliveries) refreshes the lease.
    this.#touch(pending);
  }

  #touch(pending: PendingTask): void {
    pending.lastActivityAt = this.#now().getTime();
    if (!pending.accepted) {
      return;
    }
    if (pending.leaseTimer !== undefined) {
      clearTimeout(pending.leaseTimer);
    }
    const leaseTimer = setTimeout(() => {
      this.#expireLease(pending);
    }, pending.leaseMs);
    leaseTimer.unref?.();
    pending.leaseTimer = leaseTimer;
  }

  #expireLease(pending: PendingTask): void {
    const current = this.#pending.get(pending.taskId);
    if (current !== pending || !pending.accepted) {
      return;
    }
    this.#clearPendingTimers(pending);
    this.#pending.delete(pending.taskId);
    this.#recordTerminal(pending.taskId, pending.attemptId);

    const failure: CollectionFailure = {
      code: 'LEASE_EXPIRED',
      kind: 'transient',
      message: `Task lease expired after ${pending.leaseMs}ms without activity`,
      stage: 'extension',
      retryable: true,
      attempt: 1,
      platform: pending.platform,
      context: { taskId: pending.taskId, attemptId: pending.attemptId },
    };
    const error = new AppError('BROWSER_DISCONNECTED', failure.message, {
      retryable: true,
      context: {
        taskId: pending.taskId,
        attemptId: pending.attemptId,
        failureCode: failure.code,
        failureKind: failure.kind,
        failure,
      },
    });

    if (pending.mode === 'start') {
      const reject = pending.rejectAccept;
      pending.resolveAccept = undefined;
      pending.rejectAccept = undefined;
      reject?.(error);
    } else {
      const reject = pending.rejectComplete;
      pending.resolveComplete = undefined;
      pending.rejectComplete = undefined;
      reject?.(error);
    }

    void this.sendControl({ taskId: pending.taskId, action: 'pause' }).catch(() => undefined);

    const event: CollectionEvent = {
      type: 'task.failed',
      taskId: pending.taskId,
      error: failure.message,
      errorCode: failure.code,
      failure,
      attemptId: pending.attemptId,
    };
    this.#emitEvent(event);
  }

  #clearPendingTimers(pending: PendingTask): void {
    if (pending.acceptTimer !== undefined) {
      clearTimeout(pending.acceptTimer);
      pending.acceptTimer = undefined;
    }
    if (pending.leaseTimer !== undefined) {
      clearTimeout(pending.leaseTimer);
      pending.leaseTimer = undefined;
    }
  }

  #handleResult(envelope: MessageEnvelope): void {
    const result = CollectResultPayloadSchema.safeParse(envelope.payload);
    if (!result.success) {
      return;
    }

    const payload = result.data;
    const pending = this.#pending.get(payload.taskId);
    if (pending === undefined) {
      return;
    }
    this.#touch(pending);
    if (pending.mode !== 'complete') {
      return;
    }

    const key = `${payload.taskId}:${payload.pageIndex ?? 0}:${payload.chunkIndex ?? 0}`;
    if (pending.chunks.has(key)) {
      return;
    }
    pending.chunks.add(key);

    pending.records.push(...payload.records);
    pending.platform = payload.platform;
    pending.pageUrl = payload.pageUrl;
    pending.extractedAt = payload.extractedAt;
    for (const warning of payload.warnings) {
      if (!pending.warnings.includes(warning)) {
        pending.warnings.push(warning);
      }
    }
    if (payload.totalChunks !== undefined) {
      pending.totalChunks = payload.totalChunks;
    }
    if (payload.nextCheckpoint !== undefined) {
      pending.nextCheckpoint = payload.nextCheckpoint;
    }

    if (pending.totalChunks !== undefined && pending.chunks.size >= pending.totalChunks) {
      this.#completeTask(pending);
    }
  }

  #completeTask(pending: PendingTask): void {
    this.#clearPendingTimers(pending);
    this.#pending.delete(pending.taskId);
    this.#recordTerminal(pending.taskId, pending.attemptId);
    if (pending.mode === 'start') {
      const reject = pending.rejectAccept;
      pending.resolveAccept = undefined;
      pending.rejectAccept = undefined;
      if (reject !== undefined) {
        reject(
          new AppError('EXTRACTION_FAILED', 'Task completed before acceptance', {
            context: { taskId: pending.taskId },
          }),
        );
      }
      return;
    }

    const resolve = pending.resolveComplete;
    pending.resolveComplete = undefined;
    pending.rejectComplete = undefined;
    resolve?.({
      taskId: pending.taskId,
      platform: pending.platform,
      pageUrl: pending.pageUrl,
      records: pending.records,
      extractedAt: pending.extractedAt,
      warnings: pending.warnings,
      chunkCount: pending.chunks.size,
      ...(pending.nextCheckpoint === undefined ? {} : { nextCheckpoint: pending.nextCheckpoint }),
    });
  }

  #failTask(
    taskId: string,
    error: AppError,
    options: { emitFailure?: boolean; failure?: CollectionFailure } = {},
  ): void {
    const pending = this.#pending.get(taskId);
    if (pending === undefined) {
      return;
    }
    this.#clearPendingTimers(pending);
    this.#pending.delete(taskId);
    this.#recordTerminal(pending.taskId, pending.attemptId);

    if (pending.mode === 'start') {
      const reject = pending.rejectAccept;
      pending.resolveAccept = undefined;
      pending.rejectAccept = undefined;
      reject?.(error);
    } else {
      const reject = pending.rejectComplete;
      pending.resolveComplete = undefined;
      pending.rejectComplete = undefined;
      reject?.(error);
    }

    // Accepted tasks keep running without an awaiting promise (startTask), so
    // a transport disconnect must still surface a terminal event to the task
    // engine.
    if (pending.accepted && options.emitFailure === true) {
      const failure: CollectionFailure = options.failure ?? {
        code: error.code,
        kind: error.code === 'BROWSER_DISCONNECTED' ? 'transient' : 'permanent',
        message: error.message,
        stage: 'extension',
        retryable: error.retryable,
        attempt: 1,
        platform: pending.platform,
        context: { taskId: pending.taskId, attemptId: pending.attemptId },
      };
      this.#emitEvent({
        type: 'task.failed',
        taskId: pending.taskId,
        error: error.message,
        errorCode: failure.code,
        failure,
        attemptId: pending.attemptId,
      });
    }
  }

  #recordTerminal(taskId: string, attemptId: string): void {
    this.#pruneTerminal();
    let attempts = this.#terminal.get(taskId);
    if (attempts === undefined) {
      attempts = new Map();
      this.#terminal.set(taskId, attempts);
    }
    attempts.set(attemptId, Date.now() + TERMINAL_RETENTION_MS);
  }

  #pruneTerminal(): void {
    const now = Date.now();
    for (const [taskId, attempts] of this.#terminal) {
      for (const [attemptId, expiresAt] of attempts) {
        if (expiresAt <= now) {
          attempts.delete(attemptId);
        }
      }
      if (attempts.size === 0) {
        this.#terminal.delete(taskId);
      }
    }
  }

  #isTerminalReplay(event: CollectionEvent & { type: 'task.failed' | 'task.completed' }): boolean {
    this.#pruneTerminal();
    const attempts = this.#terminal.get(event.taskId);
    if (attempts === undefined || attempts.size === 0) {
      return false;
    }
    const attemptId = event.type === 'task.failed' ? event.attemptId : undefined;
    if (attemptId !== undefined) {
      return attempts.has(attemptId);
    }
    return !this.#pending.has(event.taskId);
  }

  #emitEvent(event: CollectionEvent): void {
    this.#emitter.emit('event', event);
    this.#emitter.emit(event.type, event);
  }
}
