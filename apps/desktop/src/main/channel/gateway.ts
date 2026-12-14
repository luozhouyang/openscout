import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';

import {
  CollectResultPayloadSchema,
  CollectionEventSchema,
  DESKTOP_FOCUS_ENVELOPE_TYPE,
  type CollectAction,
  type CollectPlatform,
  type CollectTaskPayload,
  type CollectionEvent,
  type MessageEnvelope,
} from '@product-scout/contracts';
import { AppError } from '@product-scout/shared';

export const DEFAULT_TASK_ACCEPT_TIMEOUT_MS = 10_000;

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
  createId?: () => string;
  now?: () => Date;
}

interface PendingTask {
  taskId: string;
  accepted: boolean;
  chunks: Set<string>;
  records: unknown[];
  platform: string;
  pageUrl: string;
  extractedAt: string;
  warnings: string[];
  totalChunks: number | undefined;
  nextCheckpoint: string | undefined;
  timer: NodeJS.Timeout;
  resolve: (result: CollectResult) => void;
  reject: (error: unknown) => void;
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

/**
 * Desktop-side extension gateway. It sends collect tasks over the browser
 * channel socket, waits for acceptance, de-duplicates result chunks by
 * `${taskId}:${pageIndex}:${chunkIndex}` and re-emits protocol events.
 */
export class ExtensionGateway {
  readonly #send: (envelope: MessageEnvelope) => void;
  readonly #acceptTimeoutMs: number;
  readonly #createId: () => string;
  readonly #now: () => Date;
  readonly #onFocusRequested: (() => void) | undefined;
  readonly #emitter = new EventEmitter();
  readonly #pending = new Map<string, PendingTask>();
  #disposed = false;

  constructor(options: ExtensionGatewayOptions) {
    this.#send = options.send;
    this.#acceptTimeoutMs = options.acceptTimeoutMs ?? DEFAULT_TASK_ACCEPT_TIMEOUT_MS;
    this.#createId = options.createId ?? (() => randomUUID());
    this.#now = options.now ?? (() => new Date());
    this.#onFocusRequested = options.onFocusRequested;
  }

  get pendingCount(): number {
    return this.#pending.size;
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

  /** Sends a collect.task and resolves when all result chunks arrived. */
  sendTask(request: CollectTaskRequest): Promise<CollectResult> {
    if (this.#disposed) {
      return Promise.reject(new AppError('INTERNAL_ERROR', 'Extension gateway has been disposed'));
    }

    const taskId = request.taskId ?? randomUUID();
    const payload: CollectTaskPayload & { rerun?: boolean } = {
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

    const envelope: MessageEnvelope<CollectTaskPayload & { rerun?: boolean }> = {
      id: this.#createId(),
      version: '1',
      type: 'collect.task',
      timestamp: this.#now().toISOString(),
      source: 'desktop',
      target: 'extension',
      correlationId: taskId,
      payload,
    };

    const promise = new Promise<CollectResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(taskId);
        reject(
          new AppError(
            'BROWSER_DISCONNECTED',
            `Timed out waiting for task.accepted after ${this.#acceptTimeoutMs}ms`,
            { retryable: true, context: { taskId } },
          ),
        );
      }, this.#acceptTimeoutMs);
      timer.unref();

      this.#pending.set(taskId, {
        taskId,
        accepted: false,
        chunks: new Set(),
        records: [],
        platform: request.platform,
        pageUrl: request.url,
        extractedAt: this.#now().toISOString(),
        warnings: [],
        totalChunks: undefined,
        nextCheckpoint: undefined,
        timer,
        resolve,
        reject,
      });
    });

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
    const pending = this.#pending.get(event.taskId);
    if (pending !== undefined) {
      switch (event.type) {
        case 'task.accepted': {
          pending.accepted = true;
          clearTimeout(pending.timer);
          break;
        }
        case 'task.failed': {
          this.#failTask(
            event.taskId,
            failureFromTaskFailed(event.taskId, event.error, event.errorCode),
          );
          break;
        }
        case 'task.completed': {
          this.#completeTask(pending);
          break;
        }
        case 'task.progress':
        case 'task.result': {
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
    const taskIds = Array.from(this.#pending.keys());
    for (const taskId of taskIds) {
      this.#failTask(
        taskId,
        new AppError('BROWSER_DISCONNECTED', 'Extension client disconnected', {
          retryable: true,
          context: { taskId },
        }),
      );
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
    clearTimeout(pending.timer);
    this.#pending.delete(pending.taskId);
    pending.resolve({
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

  #failTask(taskId: string, error: AppError): void {
    const pending = this.#pending.get(taskId);
    if (pending === undefined) {
      return;
    }
    clearTimeout(pending.timer);
    this.#pending.delete(taskId);
    pending.reject(error);
  }

  #emitEvent(event: CollectionEvent): void {
    this.#emitter.emit('event', event);
    this.#emitter.emit(event.type, event);
  }
}
