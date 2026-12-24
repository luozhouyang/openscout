import { newId } from '@openscout/shared';
import {
  QUICK_CAPTURE_REQUEST_ENVELOPE_TYPE,
  QUICK_COLLECT_ENVELOPE_TYPE,
  RESULT_BATCH_MESSAGE_TYPE,
  ResultBatchSchema,
  SESSION_COLLECT_ENVELOPE_TYPE,
  supportsResultBatchV2,
  supportsTaskExecutionV2,
  type BusinessEnvelope,
  type CollectionTaskHeartbeatPhase,
  type MessageEnvelope,
  type QuickCaptureRequest,
  type QuickCollectPayload,
  type ResultBatchPayload,
  type SessionCollectPayload,
  type SocialCaptureBatchPayload,
  type SocialCaptureStatus,
} from '@openscout/contracts';

import { socialBatchEnvelope, socialStatusEnvelope } from '../src/runtime/social/wire.ts';
import type { ResultRecord } from '../src/host/storage/db.ts';
import {
  DEFAULT_ATTEMPT_ID,
  DEFAULT_RESULT_BATCH_SCHEMA_VERSION,
  deriveExecutionId,
  deriveResultBatchId,
  normalizeChunkIndex,
  type ResultBatchRecord,
} from '../src/runtime/task/execution-model.ts';
import type { TaskRecord } from '../src/runtime/task/model.ts';
import type { ChannelClient } from './channel-client';

type TaskEnvelopeInput = Partial<TaskRecord> &
  Pick<TaskRecord, 'taskId' | 'status' | 'recordsCollected' | 'updatedAt'>;

/** Task fields needed to address a v2 ResultBatch for one persisted result. */
export type ResultBatchTask = Partial<
  Pick<TaskRecord, 'taskId' | 'attemptId' | 'executionId' | 'action' | 'platform' | 'kind'>
>;

function resultBatchPayloadFromRecord(batch: ResultBatchRecord): ResultBatchPayload {
  const nextCheckpoint =
    batch.nextCheckpoint === undefined
      ? undefined
      : ResultBatchSchema.shape.nextCheckpoint.safeParse(batch.nextCheckpoint);
  return {
    batchId: batch.batchId,
    taskId: batch.taskId,
    attemptId: batch.attemptId,
    executionId: batch.executionId,
    platform: batch.platform,
    collectorType: batch.collectorType,
    ...(batch.action === undefined ? {} : { action: batch.action }),
    pageIndex: normalizeChunkIndex(batch.pageIndex),
    chunkIndex: normalizeChunkIndex(batch.chunkIndex),
    ...(batch.totalChunks === undefined ? {} : { totalChunks: batch.totalChunks }),
    ...(batch.isFinal === undefined ? {} : { isFinal: batch.isFinal }),
    ...(batch.pageUrl === undefined ? {} : { pageUrl: batch.pageUrl }),
    ...(batch.extractedAt === undefined ? {} : { extractedAt: batch.extractedAt }),
    ...(batch.collectedAt === undefined ? {} : { collectedAt: batch.collectedAt }),
    ...(batch.authState === undefined ? {} : { authState: batch.authState }),
    ...(batch.warnings === undefined ? {} : { warnings: [...batch.warnings] }),
    schemaVersion: batch.schemaVersion,
    recordCount: batch.recordCount,
    ...(batch.payloadBytes === undefined ? {} : { payloadBytes: batch.payloadBytes }),
    records: [...batch.records],
    ...(nextCheckpoint?.success === true && nextCheckpoint.data !== undefined
      ? { nextCheckpoint: nextCheckpoint.data }
      : {}),
    createdAt: batch.createdAt,
  };
}

function resultBatchPayloadFromResult(
  result: ResultRecord,
  task?: ResultBatchTask,
): ResultBatchPayload {
  const pageIndex = normalizeChunkIndex(result.pageIndex);
  const chunkIndex = normalizeChunkIndex(result.chunkIndex);
  const attemptId = task?.attemptId ?? DEFAULT_ATTEMPT_ID;
  const executionId = task?.executionId ?? deriveExecutionId(result.taskId, attemptId);
  const batchId = deriveResultBatchId(executionId, pageIndex, chunkIndex);
  const collectorType =
    result.action ??
    task?.action ??
    (task?.kind === undefined || task.kind === 'task' ? 'collection' : task.kind);
  return {
    batchId,
    taskId: result.taskId,
    attemptId,
    executionId,
    platform: result.platform,
    collectorType,
    ...(result.action === undefined ? {} : { action: result.action }),
    pageIndex,
    chunkIndex,
    ...(result.totalChunks === undefined ? {} : { totalChunks: result.totalChunks }),
    pageUrl: result.pageUrl,
    extractedAt: result.extractedAt,
    collectedAt: result.receivedAt,
    ...(result.authState === undefined ? {} : { authState: result.authState }),
    warnings: [...result.warnings],
    schemaVersion: DEFAULT_RESULT_BATCH_SCHEMA_VERSION,
    recordCount: result.records.length,
    records: [...result.records],
    ...(result.nextCheckpoint === undefined
      ? {}
      : { nextCheckpoint: { cursor: result.nextCheckpoint } }),
    createdAt: result.receivedAt,
  };
}

export type CommandAckEnvelopeType = 'task.pause.ack' | 'task.resume.ack' | 'task.cancel.ack';

export interface CommandAckContext {
  /** Reply with a v2 BusinessEnvelope when the incoming command was v2. */
  protocolVersion?: 1 | 2;
  taskId?: string;
  attemptId?: string;
  executionId?: string;
}

/** Wire payload matching packages/contracts CommandAckSchema. */
export interface CommandAckPayload {
  commandId: string;
  commandType?: 'cancel' | 'pause' | 'resume' | 'retry';
  status: 'accepted' | 'already_received' | 'rejected';
  ackedAt?: string;
  errorCode?: string;
  errorMessage?: string;
}

/**
 * Builds and sends extension → desktop envelopes after state is persisted.
 *
 * `ChannelClient.send` queues while the channel is closed, so callers never
 * need to care about connection state; ordering is preserved by the client's
 * outbox.
 */
export interface TaskHeartbeatSnapshot {
  phase: CollectionTaskHeartbeatPhase;
  pageIndex: number;
  recordsCollected?: number | undefined;
  attemptId?: string | undefined;
  at?: string | undefined;
}

export class OutboundMessenger {
  constructor(
    private readonly client: ChannelClient,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  taskAccepted(task: TaskEnvelopeInput): void {
    const acceptedAt = task.acceptedAt ?? task.updatedAt;
    this.send(
      'task.accepted',
      {
        taskId: task.taskId,
        ...(task.attemptId === undefined ? {} : { attemptId: task.attemptId }),
        ...(acceptedAt === undefined ? {} : { acceptedAt }),
      },
      task.taskId,
    );
  }

  /** Periodic and per-page liveness signal carrying the current run phase. */
  taskHeartbeat(task: TaskEnvelopeInput, snapshot: TaskHeartbeatSnapshot): void {
    const attemptId = snapshot.attemptId ?? task.attemptId ?? task.taskId;
    this.send(
      'task.heartbeat',
      {
        taskId: task.taskId,
        attemptId,
        at: snapshot.at ?? this.now(),
        phase: snapshot.phase,
        pageIndex: snapshot.pageIndex,
        recordsCollected: snapshot.recordsCollected ?? task.recordsCollected,
      },
      task.taskId,
    );
  }

  taskProgress(task: TaskEnvelopeInput): void {
    const progress =
      task.maxItems === undefined || task.maxItems === 0
        ? 0
        : Math.min(1, task.recordsCollected / task.maxItems);
    this.send(
      'task.progress',
      {
        taskId: task.taskId,
        progress,
        status: task.status,
        recordsCollected: task.recordsCollected,
        resultCount: task.resultCount ?? 0,
      },
      task.taskId,
    );
  }

  /** Sends one persisted result chunk to the desktop. */
  collectResult(result: ResultRecord): void {
    this.send(
      'collect.result',
      {
        taskId: result.taskId,
        platform: result.platform,
        pageUrl: result.pageUrl,
        records: result.records,
        extractedAt: result.extractedAt,
        warnings: result.warnings,
        ...(result.pageIndex === undefined ? {} : { pageIndex: result.pageIndex }),
        ...(result.chunkIndex === undefined ? {} : { chunkIndex: result.chunkIndex }),
        ...(result.totalChunks === undefined ? {} : { totalChunks: result.totalChunks }),
        ...(result.nextCheckpoint === undefined ? {} : { nextCheckpoint: result.nextCheckpoint }),
        ...(result.action === undefined ? {} : { action: result.action }),
        ...(result.authState === undefined ? {} : { authState: result.authState }),
      },
      result.taskId,
    );
  }

  /**
   * Emits a persisted result using v2 `result.batch` when `result-batch-v2`
   * was negotiated, otherwise falls back to the legacy `collect.result`.
   */
  sendResult(result: ResultRecord, task?: ResultBatchTask, storedBatch?: ResultBatchRecord): void {
    if (!this.supportsResultBatchV2()) {
      this.collectResult(result);
      return;
    }
    if (storedBatch !== undefined) {
      this.resultBatchRecord(storedBatch);
      return;
    }
    this.resultBatch(result, task);
  }

  /** Builds a v2 `result.batch` envelope from a persisted legacy result row. */
  resultBatch(result: ResultRecord, task?: ResultBatchTask): void {
    const payload = resultBatchPayloadFromResult(result, task);
    this.sendBusiness(
      RESULT_BATCH_MESSAGE_TYPE,
      payload,
      result.taskId,
      payload.attemptId,
      payload.executionId,
    );
  }

  /** Re-emits a stored v2 ResultBatch record without changing its identity. */
  resultBatchRecord(batch: ResultBatchRecord): void {
    this.sendBusiness(
      RESULT_BATCH_MESSAGE_TYPE,
      resultBatchPayloadFromRecord(batch),
      batch.taskId,
      batch.attemptId,
      batch.executionId,
    );
  }

  /** Asks the desktop to schedule a Quick Add collection task. */
  quickCaptureRequest(request: QuickCaptureRequest): void {
    this.send(QUICK_CAPTURE_REQUEST_ENVELOPE_TYPE, { ...request }, request.quickId);
  }

  /** Sends a legacy captured quick add record to the desktop for review. */
  quickCollect(payload: QuickCollectPayload): void {
    this.send(QUICK_COLLECT_ENVELOPE_TYPE, { ...payload }, payload.quickId);
  }

  /** Sends one user-assisted session batch; never a task lifecycle envelope. */
  sessionCollect(payload: SessionCollectPayload): void {
    this.send(SESSION_COLLECT_ENVELOPE_TYPE, { ...payload }, payload.sessionId);
  }

  /** Sends one captured social batch to the desktop for ingestion. */
  socialBatch(payload: SocialCaptureBatchPayload): void {
    this.client.send(socialBatchEnvelope(payload));
  }

  /** Sends one social capture task status transition to the desktop. */
  socialStatus(status: SocialCaptureStatus): void {
    this.client.send(socialStatusEnvelope(status));
  }

  /**
   * Sends a command acknowledgement. A v2 command is answered with a v2
   * BusinessEnvelope when `task-execution-v2` was negotiated; otherwise (and
   * for every v1 command) the compatible v1 `task.*.ack` envelope is used.
   */
  commandAck(
    type: CommandAckEnvelopeType,
    ack: CommandAckPayload,
    context: CommandAckContext = {},
  ): void {
    const { taskId, attemptId, executionId } = context;
    if (
      context.protocolVersion === 2 &&
      taskId !== undefined &&
      attemptId !== undefined &&
      executionId !== undefined &&
      this.supportsTaskExecutionV2()
    ) {
      const envelope: BusinessEnvelope = {
        protocolVersion: 2,
        messageId: newId(),
        messageType: type,
        taskId,
        attemptId,
        executionId,
        timestamp: this.now(),
        payload: { ...ack },
      };
      this.client.send(envelope);
      return;
    }
    this.send(type, { ...ack }, taskId ?? ack.commandId);
  }

  private supportsTaskExecutionV2(): boolean {
    const status = this.client.status;
    return status?.featuresSeen === true && supportsTaskExecutionV2(status.features);
  }

  /** True only after a ready/paired handshake advertised `result-batch-v2`. */
  supportsResultBatchV2(): boolean {
    const status = this.client.status;
    return status?.featuresSeen === true && supportsResultBatchV2(status.features);
  }

  private sendBusiness(
    messageType: string,
    payload: Record<string, unknown>,
    taskId: string,
    attemptId: string,
    executionId: string,
  ): void {
    const envelope: BusinessEnvelope = {
      protocolVersion: 2,
      messageId: newId(),
      messageType,
      taskId,
      attemptId,
      executionId,
      timestamp: this.now(),
      payload,
    };
    this.client.send(envelope);
  }

  taskFailed(task: TaskEnvelopeInput, error: string): void {
    const retryAfterMs = task.failure?.retryAfterMs;
    this.send(
      'task.failed',
      {
        taskId: task.taskId,
        error,
        ...(task.errorCode === undefined ? {} : { errorCode: task.errorCode }),
        ...(task.failure === undefined ? {} : { failure: task.failure }),
        ...(task.attemptId === undefined ? {} : { attemptId: task.attemptId }),
        ...(task.checkpoint === undefined ? {} : { checkpoint: task.checkpoint }),
        ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
      },
      task.taskId,
    );
  }

  private send(type: string, payload: Record<string, unknown>, correlationId: string): void {
    const envelope: MessageEnvelope = {
      id: newId(),
      version: '1',
      type,
      timestamp: this.now(),
      source: 'extension',
      target: 'desktop',
      correlationId,
      payload,
    };
    this.client.send(envelope);
  }
}
