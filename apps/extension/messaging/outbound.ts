import { newId } from '@product-scout/shared';
import {
  QUICK_CAPTURE_REQUEST_ENVELOPE_TYPE,
  QUICK_COLLECT_ENVELOPE_TYPE,
  SESSION_COLLECT_ENVELOPE_TYPE,
  type CollectionTaskHeartbeatPhase,
  type MessageEnvelope,
  type QuickCaptureRequest,
  type QuickCollectPayload,
  type SessionCollectPayload,
  type SocialCaptureBatchPayload,
  type SocialCaptureStatus,
} from '@product-scout/contracts';

import { socialBatchEnvelope, socialStatusEnvelope } from '../src/runtime/social/wire.ts';
import type { ResultRecord } from '../src/host/storage/db.ts';
import type { TaskRecord } from '../src/runtime/task/model.ts';

type TaskEnvelopeInput = Partial<TaskRecord> &
  Pick<TaskRecord, 'taskId' | 'status' | 'recordsCollected' | 'updatedAt'>;
import type { ChannelClient } from './channel-client';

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
