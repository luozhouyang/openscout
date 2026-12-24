import { describe, expect, it } from 'vitest';

import {
  ATTEMPT_ERROR_CODES,
  CommandAckSchema,
  DispatchPayloadSchema,
  EXECUTION_ERROR_CODES,
  ExecutionCheckpointSchema,
  ExecutionCommandSchema,
  ExecutionDispatchPayloadSchema,
  ExecutionEventSchema,
  ExecutionSchema,
  INGESTION_ERROR_CODES,
  PROTOCOL_ERROR_CODES,
  RESULT_BATCH_MAX_FRAME_BYTES,
  RESULT_ERROR_CODES,
  ResultBatchAckPayloadSchema,
  ResultBatchRejectPayloadSchema,
  ResultBatchSchema,
  TASK_ERROR_CODES,
  TASK_INPUT_SCHEMAS,
  TaskAttemptSchema,
  TaskSchema,
  TaskTypeSchema,
  resultBatchIdempotencyKey,
} from '../index.ts';

const now = '2026-12-24T00:00:00.000Z';

describe('Task contracts', () => {
  const task = {
    id: 'task_1',
    type: 'collection.search_products',
    name: 'Wall art on Etsy',
    status: 'queued',
    priority: 0,
    input: { platform: 'etsy', keyword: 'wall art' },
    config: { maxPages: 5 },
    createdAt: now,
    updatedAt: now,
  } as const;

  it('parses a valid collection task', () => {
    const parsed = TaskSchema.parse(task);

    expect(parsed.status).toBe('queued');
    expect(parsed.input).toMatchObject({ platform: 'etsy', keyword: 'wall art' });
    expect(parsed.config).toMatchObject({ maxPages: 5 });
  });

  it('accepts every documented task status and rejects legacy `canceled`', () => {
    for (const status of [
      'pending',
      'queued',
      'retry_scheduled',
      'running',
      'waiting_for_browser',
      'paused',
      'blocked',
      'cancel_requested',
      'completed',
      'partial',
      'failed',
      'cancelled',
    ]) {
      expect(TaskSchema.safeParse({ ...task, status }).success).toBe(true);
    }

    expect(TaskSchema.safeParse({ ...task, status: 'canceled' }).success).toBe(false);
  });

  it('registers an input schema for every task type', () => {
    const types = TaskTypeSchema.options;

    expect(types).toHaveLength(10);
    expect(Object.keys(TASK_INPUT_SCHEMAS).sort()).toEqual([...types].sort());
  });

  it('validates task input against the selected task type', () => {
    expect(TaskSchema.safeParse(task).success).toBe(true);
    expect(
      TaskSchema.safeParse({ ...task, input: { platform: 'etsy' }, status: 'pending' }).success,
    ).toBe(false);
    expect(
      TaskSchema.safeParse({
        ...task,
        input: { platform: 'etsy', keyword: 'wall art' },
        progress: 101,
      }).success,
    ).toBe(false);
  });

  it('stays compatible with legacy research task inputs', () => {
    const parsed = TaskSchema.parse({
      ...task,
      type: 'collection.product_detail',
      input: { goal: 'old listing', platforms: ['etsy'] },
      legacyKind: 'research.collection',
    });

    expect(parsed.legacyKind).toBe('research.collection');
    expect(parsed.input).toMatchObject({ goal: 'old listing', platforms: ['etsy'] });
  });

  it('accepts non-collection task types', () => {
    expect(
      TaskSchema.safeParse({
        ...task,
        type: 'social.capture',
        input: { platform: 'reddit', query: 'kitchen' },
      }).success,
    ).toBe(true);
    expect(
      TaskSchema.safeParse({
        ...task,
        type: 'tracking.refresh',
        input: { productId: 'product_1' },
      }).success,
    ).toBe(true);
    expect(
      TaskSchema.safeParse({
        ...task,
        type: 'review.analysis',
        input: { listingId: 'listing_1' },
      }).success,
    ).toBe(true);
    expect(TaskSchema.safeParse({ ...task, type: 'demo', input: { note: 'smoke' } }).success).toBe(
      true,
    );
  });
});

describe('TaskAttempt contracts', () => {
  it('validates attempt numbers and statuses', () => {
    const attempt = TaskAttemptSchema.parse({
      id: 'attempt_1',
      taskId: 'task_1',
      attemptNumber: 1,
      status: 'running',
      startedAt: now,
      createdAt: now,
    });

    expect(attempt.attemptNumber).toBe(1);
    expect(TaskAttemptSchema.safeParse({ ...attempt, attemptNumber: 0 }).success).toBe(false);
    expect(TaskAttemptSchema.safeParse({ ...attempt, status: 'partial' }).success).toBe(true);
    expect(TaskAttemptSchema.safeParse({ ...attempt, status: 'lost' }).success).toBe(false);
  });
});

describe('Execution contracts', () => {
  const execution = {
    id: 'exec_1',
    taskId: 'task_1',
    attemptId: 'attempt_1',
    executionType: 'extension',
    platform: 'etsy',
    collectorType: 'etsy.search',
    status: 'dispatched',
    executorId: 'executor_1',
    sessionId: 'session_1',
    tabId: 42,
    checkpointVersion: 3,
    checkpoint: { currentPage: 2 },
    leaseExpiresAt: now,
    createdAt: now,
    updatedAt: now,
  } as const;

  it('parses a valid extension execution', () => {
    const parsed = ExecutionSchema.parse(execution);

    expect(parsed.executionType).toBe('extension');
    expect(parsed.tabId).toBe(42);
  });

  it('accepts local executions and recovery statuses', () => {
    expect(ExecutionSchema.safeParse({ ...execution, executionType: 'local' }).success).toBe(true);
    for (const status of [
      'pending',
      'dispatched',
      'accepted',
      'running',
      'paused',
      'cancel_requested',
      'completed',
      'partial',
      'failed',
      'cancelled',
      'lost',
    ]) {
      expect(ExecutionSchema.safeParse({ ...execution, status }).success).toBe(true);
    }
    expect(
      ExecutionSchema.safeParse({ ...execution, executionType: 'remote_worker' }).success,
    ).toBe(false);
    expect(ExecutionSchema.safeParse({ ...execution, checkpointVersion: -1 }).success).toBe(false);
  });

  it('validates execution checkpoints with monotonic version/sequence fields', () => {
    const checkpoint = ExecutionCheckpointSchema.parse({
      version: 2,
      sequence: 5,
      currentPage: 2,
      currentCursor: 'cursor_5',
      currentUrl: 'https://www.etsy.com/search?q=wall+art',
      collectedCount: 24,
      lastSuccessfulPage: 2,
      collectorState: { nextPage: 3 },
      updatedAt: now,
    });

    expect(checkpoint.version).toBe(2);
    expect(ExecutionCheckpointSchema.safeParse({ ...checkpoint, sequence: -1 }).success).toBe(
      false,
    );
    expect(
      ExecutionCheckpointSchema.safeParse({ version: 1, sequence: 0, collectedCount: 0 }).success,
    ).toBe(false);
  });
});

describe('ExecutionEvent contracts', () => {
  const heartbeat = {
    eventId: 'event_1',
    taskId: 'task_1',
    attemptId: 'attempt_1',
    executionId: 'exec_1',
    type: 'heartbeat',
    timestamp: now,
    sessionId: 'session_1',
    tabId: 42,
    phase: 'extracting',
    pageIndex: 1,
    recordsCollected: 12,
    pendingBatches: 1,
    checkpointVersion: 2,
    leaseMs: 10000,
  } as const;

  it('parses heartbeat events with runtime fields', () => {
    const parsed = ExecutionEventSchema.parse(heartbeat);

    expect(parsed.type).toBe('heartbeat');
    expect(parsed.pendingBatches).toBe(1);
    expect(ExecutionEventSchema.safeParse({ ...heartbeat, type: 'partial' }).success).toBe(true);
    expect(ExecutionEventSchema.safeParse({ ...heartbeat, type: 'unknown' }).success).toBe(false);
    expect(ExecutionEventSchema.safeParse({ ...heartbeat, pageIndex: -1 }).success).toBe(false);
  });

  it('requires checklist fields on checkpoint events', () => {
    expect(
      ExecutionEventSchema.safeParse({
        ...heartbeat,
        type: 'checkpoint',
        checkpointVersion: 3,
        checkpoint: { version: 3, sequence: 7, collectedCount: 12 },
      }).success,
    ).toBe(true);

    expect(
      ExecutionEventSchema.safeParse({
        ...heartbeat,
        type: 'checkpoint',
        checkpointVersion: undefined,
        checkpoint: {},
      }).success,
    ).toBe(false);
    expect(
      ExecutionEventSchema.safeParse({
        ...heartbeat,
        type: 'checkpoint',
        checkpointVersion: 0,
        checkpoint: {},
      }).success,
    ).toBe(false);
  });

  it('accepts progress and terminal events', () => {
    expect(
      ExecutionEventSchema.safeParse({
        ...heartbeat,
        type: 'progress',
        progress: { completed: 1, total: 5, message: 'page 1' },
      }).success,
    ).toBe(true);
    expect(
      ExecutionEventSchema.safeParse({
        ...heartbeat,
        type: 'failed',
        errorCode: 'RATE_LIMITED',
        errorMessage: 'slow down',
      }).success,
    ).toBe(true);
  });
});

describe('ExecutionCommand and CommandAck contracts', () => {
  it('parses persisted commands with defaults', () => {
    const command = ExecutionCommandSchema.parse({
      id: 'cmd_1',
      taskId: 'task_1',
      attemptId: 'attempt_1',
      executionId: 'exec_1',
      type: 'cancel',
      createdAt: now,
      expiresAt: now,
    });

    expect(command.payload).toEqual({});
    expect(command.type).toBe('cancel');
    expect(ExecutionCommandSchema.safeParse({ ...command, type: 'unknown' }).success).toBe(false);
    expect(ExecutionCommandSchema.safeParse({ ...command, state: 'sent' }).success).toBe(true);
  });

  it('parses command acknowledgements', () => {
    const ack = CommandAckSchema.parse({ commandId: 'cmd_1' });

    expect(ack.status).toBe('accepted');
    expect(
      CommandAckSchema.parse({
        commandId: 'cmd_1',
        commandType: 'cancel',
        status: 'already_received',
        ackedAt: now,
      }),
    ).toMatchObject({ status: 'already_received', commandType: 'cancel' });
    expect(CommandAckSchema.safeParse({ status: 'accepted' }).success).toBe(false);
  });
});

describe('ExecutionDispatchPayload contracts', () => {
  const dispatch = {
    executionType: 'extension',
    platform: 'etsy',
    collectorType: 'etsy.search',
    action: 'search',
    input: { keyword: 'wall art' },
    config: { maxPages: 3 },
    resume: { checkpointVersion: 2, checkpoint: { currentPage: 1 } },
    dispatchCommandId: 'cmd_dispatch_1',
    leaseMs: 60000,
  } as const;

  it('parses a valid dispatch payload', () => {
    const parsed = ExecutionDispatchPayloadSchema.parse(dispatch);

    expect(parsed.executionType).toBe('extension');
    expect(parsed.resume?.checkpointVersion).toBe(2);
    expect(DispatchPayloadSchema).toBe(ExecutionDispatchPayloadSchema);
  });

  it('rejects unsupported dispatch shapes', () => {
    expect(
      ExecutionDispatchPayloadSchema.safeParse({ ...dispatch, executionType: 'local' }).success,
    ).toBe(false);
    expect(ExecutionDispatchPayloadSchema.safeParse({ ...dispatch, leaseMs: 0 }).success).toBe(
      false,
    );
    expect(ExecutionDispatchPayloadSchema.safeParse({ ...dispatch, input: [] }).success).toBe(
      false,
    );
  });
});

describe('ResultBatch contracts', () => {
  const batch = {
    batchId: 'batch_1',
    taskId: 'task_1',
    attemptId: 'attempt_1',
    executionId: 'exec_1',
    platform: 'etsy',
    collectorType: 'etsy.search',
    action: 'search',
    pageIndex: 0,
    chunkIndex: 0,
    totalChunks: 1,
    isFinal: true,
    pageUrl: 'https://www.etsy.com/search?q=wall+art',
    extractedAt: now,
    collectedAt: now,
    authState: 'authenticated',
    warnings: ['partial page'],
    schemaVersion: 1,
    records: [{ externalId: '1', title: 'Print' }],
    nextCheckpoint: { version: 1, sequence: 1 },
    createdAt: now,
  } as const;

  it('parses a complete result batch', () => {
    const parsed = ResultBatchSchema.parse(batch);

    expect(parsed.batchId).toBe('batch_1');
    expect(parsed.isFinal).toBe(true);
    expect(parsed.nextCheckpoint).toMatchObject({ version: 1 });
  });

  it('normalizes an omitted or null pageIndex to 0 and rejects negatives', () => {
    expect(ResultBatchSchema.parse({ ...batch, pageIndex: undefined }).pageIndex).toBe(0);
    expect(ResultBatchSchema.parse({ ...batch, pageIndex: null }).pageIndex).toBe(0);
    expect(ResultBatchSchema.safeParse({ ...batch, pageIndex: -1 }).success).toBe(false);
    expect(ResultBatchSchema.safeParse({ ...batch, chunkIndex: -1 }).success).toBe(false);
  });

  it('treats recordCount and payloadBytes as optional metadata', () => {
    const parsed = ResultBatchSchema.parse({
      ...batch,
      recordCount: 1,
      payloadBytes: 128,
    });

    expect(parsed.recordCount).toBe(1);
    expect(parsed.payloadBytes).toBe(128);
    expect(
      ResultBatchSchema.safeParse({ ...batch, payloadBytes: RESULT_BATCH_MAX_FRAME_BYTES + 1 })
        .success,
    ).toBe(false);
    expect(ResultBatchSchema.safeParse({ ...batch, recordCount: -1 }).success).toBe(false);
  });

  it('validates chunkIndex against totalChunks', () => {
    expect(ResultBatchSchema.safeParse({ ...batch, chunkIndex: 1, totalChunks: 1 }).success).toBe(
      false,
    );
  });

  it('derives the stable idempotency key', () => {
    expect(resultBatchIdempotencyKey({ executionId: 'exec_1', chunkIndex: 2 })).toBe('exec_1:0:2');
    expect(resultBatchIdempotencyKey({ executionId: 'exec_1', pageIndex: 3, chunkIndex: 2 })).toBe(
      'exec_1:3:2',
    );
  });

  it('parses result batch ACK and reject payloads', () => {
    expect(
      ResultBatchAckPayloadSchema.parse({
        batchId: 'batch_1',
        idempotencyKey: 'exec_1:0:0',
        status: 'accepted',
        receivedAt: now,
      }),
    ).toMatchObject({ status: 'accepted' });

    expect(
      ResultBatchAckPayloadSchema.safeParse({
        batchId: 'batch_1',
        idempotencyKey: 'exec_1:0:0',
        status: 'rejected',
        receivedAt: now,
      }).success,
    ).toBe(false);

    expect(
      ResultBatchRejectPayloadSchema.parse({
        batchId: 'batch_1',
        code: 'RESULT_BATCH_TOO_LARGE',
        message: 'batch exceeds 4MB frame limit',
        retryable: false,
      }),
    ).toMatchObject({ retryable: false });

    expect(
      ResultBatchRejectPayloadSchema.safeParse({
        batchId: 'batch_1',
        code: 'RESULT_BATCH_INVALID',
        message: 'missing code test',
      }).success,
    ).toBe(false);
  });
});

describe('error code catalog', () => {
  it('exports the documented stable error codes', () => {
    expect(TASK_ERROR_CODES).toContain('TASK_INVALID_STATE');
    expect(ATTEMPT_ERROR_CODES).toContain('ATTEMPT_ALREADY_RUNNING');
    expect(EXECUTION_ERROR_CODES).toContain('EXECUTION_RUNTIME_LOST');
    expect(PROTOCOL_ERROR_CODES).toContain('PROTOCOL_FEATURE_NOT_NEGOTIATED');
    expect(PROTOCOL_ERROR_CODES).toContain('COMMAND_ACK_TIMEOUT');
    expect(RESULT_ERROR_CODES).toContain('RESULT_BATCH_IDEMPOTENCY_CONFLICT');
    expect(INGESTION_ERROR_CODES).toContain('INGESTION_DEAD_LETTER');
  });
});
