import { describe, expect, it } from 'vitest';

import {
  BusinessEnvelopeSchema,
  CHECKPOINT_SYNC_V1_FEATURE,
  EXECUTION_MESSAGE_PAYLOAD_SCHEMAS,
  EXECUTION_MESSAGE_TYPES,
  EXECUTION_V2_FEATURES,
  ExecutionEnvelopeSchema,
  ExecutionMessageSchema,
  ExecutionMessageTypeSchema,
  ExecutionV2FeatureSchema,
  MessageEnvelopeSchema,
  MessageEnvelopeV2Schema,
  RESULT_BATCH_V2_FEATURE,
  TASK_EXECUTION_V2_FEATURE,
  hasProtocolFeature,
  parseExecutionMessage,
  supportsCheckpointSyncV1,
  supportsExecutionProtocolV2,
  supportsResultBatchV2,
  supportsTaskExecutionV2,
} from '../index.ts';

const now = '2026-12-24T00:00:00.000Z';

const envelopeBase = {
  protocolVersion: 2 as const,
  messageId: 'msg_1',
  messageType: 'result.batch',
  taskId: 'task_1',
  attemptId: 'attempt_1',
  executionId: 'exec_1',
  timestamp: now,
} as const;

const resultBatchPayload = {
  batchId: 'batch_1',
  taskId: 'task_1',
  attemptId: 'attempt_1',
  executionId: 'exec_1',
  platform: 'etsy',
  collectorType: 'etsy.search',
  chunkIndex: 0,
  schemaVersion: 1,
  records: [{ externalId: '1' }],
  createdAt: now,
};

describe('v2 business envelope', () => {
  it('validates a complete result.batch message', () => {
    const parsed = ExecutionEnvelopeSchema.parse({
      ...envelopeBase,
      payload: resultBatchPayload,
    });

    expect(parsed.protocolVersion).toBe(2);
    expect(parsed.messageType).toBe('result.batch');
    expect(parsed.payload).toMatchObject({ batchId: 'batch_1', pageIndex: 0 });
  });

  it('rejects missing relation ids and protocol v1', () => {
    expect(
      ExecutionEnvelopeSchema.safeParse({
        ...envelopeBase,
        protocolVersion: 1,
        payload: resultBatchPayload,
      }).success,
    ).toBe(false);
    expect(
      ExecutionEnvelopeSchema.safeParse({
        protocolVersion: 2,
        messageId: 'msg_1',
        messageType: 'result.batch',
        taskId: 'task_1',
        executionId: 'exec_1',
        timestamp: now,
        payload: resultBatchPayload,
      }).success,
    ).toBe(false);
  });

  it('validates payloads against the message type mapping', () => {
    expect(
      ExecutionEnvelopeSchema.safeParse({ ...envelopeBase, payload: { batchId: 'batch_1' } })
        .success,
    ).toBe(false);
    expect(ExecutionMessageTypeSchema.safeParse('execution.unknown').success).toBe(false);
    expect(
      ExecutionEnvelopeSchema.safeParse({
        ...envelopeBase,
        messageType: 'execution.unknown',
        payload: {},
      }).success,
    ).toBe(false);
  });

  it('accepts both task.dispatch and execution.dispatch payloads', () => {
    const dispatchPayload = {
      executionType: 'extension',
      platform: 'etsy',
      collectorType: 'etsy.search',
      input: { keyword: 'wall art' },
      config: {},
    };

    for (const messageType of ['task.dispatch', 'execution.dispatch']) {
      expect(
        ExecutionEnvelopeSchema.safeParse({
          ...envelopeBase,
          messageType,
          payload: dispatchPayload,
        }).success,
      ).toBe(true);
    }
    expect(EXECUTION_MESSAGE_PAYLOAD_SCHEMAS['task.dispatch']).toBe(
      EXECUTION_MESSAGE_PAYLOAD_SCHEMAS['execution.dispatch'],
    );
  });

  it('validates command and command ack messages', () => {
    expect(
      ExecutionEnvelopeSchema.safeParse({
        ...envelopeBase,
        messageType: 'task.cancel',
        payload: { commandId: 'cmd_1', type: 'cancel' },
      }).success,
    ).toBe(true);
    expect(
      ExecutionEnvelopeSchema.safeParse({
        ...envelopeBase,
        messageType: 'task.cancel.ack',
        payload: { commandId: 'cmd_1', status: 'accepted', ackedAt: now },
      }).success,
    ).toBe(true);
    expect(
      ExecutionEnvelopeSchema.safeParse({
        ...envelopeBase,
        messageType: 'task.cancel.ack',
        payload: { status: 'accepted' },
      }).success,
    ).toBe(false);
  });

  it('validates execution events and checkpoints', () => {
    const event = {
      eventId: 'event_1',
      taskId: 'task_1',
      attemptId: 'attempt_1',
      executionId: 'exec_1',
      type: 'checkpoint',
      timestamp: now,
      checkpointVersion: 2,
      checkpoint: { version: 2, sequence: 4, collectedCount: 10 },
    };

    expect(
      ExecutionEnvelopeSchema.safeParse({
        ...envelopeBase,
        messageType: 'execution.event',
        payload: event,
      }).success,
    ).toBe(true);
    expect(
      ExecutionEnvelopeSchema.safeParse({
        ...envelopeBase,
        messageType: 'execution.checkpoint',
        payload: { ...event, checkpointVersion: undefined },
      }).success,
    ).toBe(false);
  });

  it('deps result ACK/reject message payloads', () => {
    expect(
      ExecutionEnvelopeSchema.safeParse({
        ...envelopeBase,
        messageType: 'result.batch.ack',
        payload: {
          batchId: 'batch_1',
          idempotencyKey: 'exec_1:0:0',
          status: 'accepted',
          receivedAt: now,
        },
      }).success,
    ).toBe(true);
    expect(
      ExecutionEnvelopeSchema.safeParse({
        ...envelopeBase,
        messageType: 'result.batch.reject',
        payload: {
          batchId: 'batch_1',
          code: 'RESULT_BATCH_INVALID',
          message: 'bad batch',
          retryable: true,
        },
      }).success,
    ).toBe(true);
  });

  it('parses typed messages and keeps the payload mapping exhaustive', () => {
    const message = parseExecutionMessage({
      ...envelopeBase,
      payload: resultBatchPayload,
    });

    expect(message.messageType).toBe('result.batch');
    expect(Object.keys(EXECUTION_MESSAGE_PAYLOAD_SCHEMAS).sort()).toEqual(
      [...EXECUTION_MESSAGE_TYPES].sort(),
    );
    expect(ExecutionMessageSchema).toBe(ExecutionEnvelopeSchema);
    expect(MessageEnvelopeV2Schema).toBe(BusinessEnvelopeSchema);
  });

  it('keeps the legacy v1 envelope parsing unchanged', () => {
    const legacy = MessageEnvelopeSchema.parse({
      id: 'msg-legacy',
      version: '1',
      type: 'collect.task',
      timestamp: now,
      source: 'desktop',
      target: 'extension',
      payload: { taskId: 'task_legacy' },
    });

    expect(legacy.version).toBe('1');
    expect(legacy.payload.taskId).toBe('task_legacy');
  });
});

describe('execution v2 capabilities', () => {
  it('exposes the negotiated feature names', () => {
    expect(TASK_EXECUTION_V2_FEATURE).toBe('task-execution-v2');
    expect(RESULT_BATCH_V2_FEATURE).toBe('result-batch-v2');
    expect(CHECKPOINT_SYNC_V1_FEATURE).toBe('checkpoint-sync-v1');
    expect(EXECUTION_V2_FEATURES).toEqual([
      'task-execution-v2',
      'result-batch-v2',
      'checkpoint-sync-v1',
    ]);
    expect(ExecutionV2FeatureSchema.parse('checkpoint-sync-v1')).toBe('checkpoint-sync-v1');
  });

  it('checks negotiated features', () => {
    const features = ['task-execution-v2', 'result-batch-v2', 'checkpoint-sync-v1'];

    expect(hasProtocolFeature(features, 'task-execution-v2')).toBe(true);
    expect(hasProtocolFeature(undefined, 'task-execution-v2')).toBe(false);
    expect(supportsTaskExecutionV2(features)).toBe(true);
    expect(supportsResultBatchV2(features)).toBe(true);
    expect(supportsCheckpointSyncV1(features)).toBe(true);
    expect(supportsExecutionProtocolV2(features)).toBe(true);
    expect(supportsExecutionProtocolV2(['task-execution-v2'])).toBe(false);
  });
});
