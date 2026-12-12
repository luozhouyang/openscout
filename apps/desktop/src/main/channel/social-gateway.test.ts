import {
  SOCIAL_CAPTURE_ACK_ENVELOPE_TYPE,
  SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE,
  SOCIAL_CAPTURE_SESSION_REQUEST_ENVELOPE_TYPE,
  SOCIAL_CAPTURE_STATUS_ENVELOPE_TYPE,
  SocialCaptureSessionRequestSchema,
  type MessageEnvelope,
  type SocialCaptureAck,
  type SocialCaptureBatchPayload,
  type SocialCaptureRunSummary,
  type SocialCaptureStatus,
} from '@product-scout/contracts';
import type { SocialCaptureTaskResult, StartSocialCaptureTaskInput } from '@product-scout/core';
import type { SocialIngestRunRecord, SocialIngestRunStatus } from '@product-scout/database';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createSocialCaptureGateway,
  toSocialCaptureRunSummary,
  type SocialCaptureGatewayCapture,
} from './social-gateway.ts';

const NOW = new Date('2026-12-12T00:00:00.000Z');
const NOW_ISO = NOW.toISOString();

function runRecord(overrides: Partial<SocialIngestRunRecord> = {}): SocialIngestRunRecord {
  return {
    id: 'run-1',
    kind: 'user-assisted',
    accessMethod: 'user-assisted',
    provider: 'chrome-extension',
    mode: 'task',
    postCount: 0,
    commentCount: 0,
    postIds: [],
    batchIds: [],
    platforms: ['reddit'],
    windowDeclared: false,
    status: 'pending',
    recordCount: 0,
    importedCount: 0,
    updatedCount: 0,
    skippedCount: 0,
    errorCount: 0,
    cost: {},
    warnings: [],
    errors: [],
    startedAt: NOW_ISO,
    createdAt: NOW_ISO,
    ...overrides,
  };
}

function captureRecord(index: number) {
  return {
    schemaVersion: 1 as const,
    captureId: `capture-record-${index}`,
    platform: 'reddit' as const,
    externalId: `post-${index}`,
    kind: 'post' as const,
    url: `https://www.reddit.com/r/demo/comments/post-${index}/`,
    provenance: {
      accessMethod: 'user-assisted' as const,
      provider: 'chrome-extension',
      sourceUrl: `https://www.reddit.com/r/demo/comments/post-${index}/`,
      capturedAt: NOW_ISO,
    },
  };
}

function batchPayload(overrides: Record<string, unknown> = {}): SocialCaptureBatchPayload {
  return {
    batchId: 'batch-1',
    taskId: 'run-1',
    platform: 'reddit',
    mode: 'task',
    batchIndex: 0,
    records: [captureRecord(1)],
    done: false,
    warnings: [],
    capturedAt: NOW_ISO,
    ...overrides,
  } as SocialCaptureBatchPayload;
}

function statusPayload(overrides: Record<string, unknown> = {}): SocialCaptureStatus {
  return { taskId: 'run-1', status: 'running', ...overrides } as SocialCaptureStatus;
}

function fakeCapture(initial: SocialIngestRunRecord[] = []) {
  const runs = new Map<string, SocialIngestRunRecord>();
  for (const run of initial) {
    runs.set(run.id, run);
  }
  const seenBatches = new Map<string, Set<string>>();
  let nextRunNumber = 1;

  function nextRunId(): string {
    while (runs.has(`run-${nextRunNumber}`)) {
      nextRunNumber += 1;
    }
    const id = `run-${nextRunNumber}`;
    nextRunNumber += 1;
    return id;
  }

  const getRun = vi.fn((runId: string) => runs.get(runId));

  const startTask = vi.fn(
    async (input: StartSocialCaptureTaskInput): Promise<SocialCaptureTaskResult> => {
      const runId = nextRunId();
      const query =
        input.query ?? (input.target.kind === 'search' ? input.target.query : undefined);
      runs.set(
        runId,
        runRecord({
          id: runId,
          mode: 'task',
          platforms: [input.platform],
          subject: { type: input.subject.type, id: input.subject.id },
          ...(query === undefined ? {} : { query }),
          status: 'pending',
          windowDeclared: input.window !== undefined,
        }),
      );
      return {
        runId,
        status: 'pending',
        task: {
          taskId: runId,
          platform: input.platform,
          target: input.target,
          depth: input.depth,
          subject: { type: input.subject.type, id: input.subject.id },
        },
      };
    },
  );

  const handleBatch = vi.fn(
    async (payload: SocialCaptureBatchPayload): Promise<SocialCaptureAck> => {
      const runId = payload.taskId ?? payload.sessionId;
      const run = runId === undefined ? undefined : runs.get(runId);
      if (run === undefined) {
        return {
          batchId: payload.batchId,
          status: 'rejected',
          retryable: false,
          errorCode: 'NOT_FOUND',
        };
      }

      const seen = seenBatches.get(run.id) ?? new Set<string>();
      seenBatches.set(run.id, seen);
      if (seen.has(payload.batchId)) {
        return { batchId: payload.batchId, status: 'accepted', retryable: false };
      }
      seen.add(payload.batchId);

      const posts = payload.records.length;
      const comments = payload.comments?.length ?? 0;
      const status: SocialIngestRunStatus = payload.done ? 'completed' : 'running';
      runs.set(run.id, {
        ...run,
        status,
        postCount: run.postCount + posts,
        commentCount: run.commentCount + comments,
        recordCount: run.recordCount + posts + comments,
        ...(payload.done ? { completedAt: NOW_ISO } : {}),
      });
      return { batchId: payload.batchId, status: 'accepted', retryable: false };
    },
  );

  const handleStatus = vi.fn((status: SocialCaptureStatus): void => {
    const run = runs.get(status.taskId);
    if (run === undefined) {
      return;
    }
    const nextStatus: SocialIngestRunStatus =
      status.status === 'accepted' || status.status === 'running' ? 'running' : status.status;
    runs.set(run.id, {
      ...run,
      status: nextStatus,
      ...(nextStatus === 'completed' || nextStatus === 'failed' || nextStatus === 'cancelled'
        ? { completedAt: NOW_ISO }
        : {}),
    });
  });

  const cancel = vi.fn(async (runId: string): Promise<SocialIngestRunRecord> => {
    const run = runs.get(runId);
    if (run === undefined) {
      throw new Error(`unknown run: ${runId}`);
    }
    const cancelled: SocialIngestRunRecord = {
      ...run,
      status: 'cancelled',
      completedAt: NOW_ISO,
    };
    runs.set(runId, cancelled);
    return cancelled;
  });

  const sweepIdleSessions = vi.fn((): number => 0);

  const capture: SocialCaptureGatewayCapture & { runs: Map<string, SocialIngestRunRecord> } = {
    startTask,
    handleBatch,
    handleStatus,
    cancel,
    sweepIdleSessions,
    getRun,
    runs,
  };
  return { capture, startTask, handleBatch, handleStatus, cancel, sweepIdleSessions, getRun, runs };
}

let messageNumber = 0;

function envelope(type: string, payload: unknown): MessageEnvelope {
  messageNumber += 1;
  return {
    id: `message-${messageNumber}`,
    version: '1',
    type,
    timestamp: NOW_ISO,
    source: 'extension',
    target: 'desktop',
    payload: payload as Record<string, unknown>,
  };
}

function harness(options: { runs?: SocialIngestRunRecord[]; sweepIntervalMs?: number } = {}) {
  const fake = fakeCapture(options.runs);
  const sent: MessageEnvelope[] = [];
  const emitted: { channel: string; payload: SocialCaptureRunSummary }[] = [];
  const gateway = createSocialCaptureGateway({
    send: (value) => sent.push(value),
    capture: fake.capture,
    emit: (channel, payload) => emitted.push({ channel, payload }),
    now: () => NOW,
    sweepIntervalMs: options.sweepIntervalMs ?? 0,
  });
  return { ...fake, sent, emitted, gateway };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('createSocialCaptureGateway', () => {
  it('ingests a batch, acks the batchId and emits the updated run', async () => {
    const { capture, sent, emitted, gateway } = harness({ runs: [runRecord()] });

    await gateway.handleEnvelope(envelope(SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE, batchPayload()));

    expect(capture.handleBatch).toHaveBeenCalledWith(
      expect.objectContaining({ batchId: 'batch-1', taskId: 'run-1' }),
    );
    expect(sent).toHaveLength(1);
    const ack = sent[0];
    expect(ack?.type).toBe(SOCIAL_CAPTURE_ACK_ENVELOPE_TYPE);
    expect(ack?.source).toBe('desktop');
    expect(ack?.target).toBe('extension');
    expect(ack?.payload).toMatchObject({
      batchId: 'batch-1',
      status: 'accepted',
      retryable: false,
    });
    expect(emitted).toEqual([
      {
        channel: 'social.capture.updated',
        payload: expect.objectContaining({
          id: 'run-1',
          status: 'running',
          postCount: 1,
          commentCount: 0,
        }),
      },
    ]);
  });

  it('rejects an invalid batch without ingesting and acks with a code', async () => {
    const { capture, sent, gateway } = harness({ runs: [runRecord()] });

    await gateway.handleEnvelope(
      envelope(SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE, {
        ...batchPayload(),
        batchId: 'batch-invalid',
        records: [],
        done: false,
      }),
    );

    expect(capture.handleBatch).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.payload).toMatchObject({
      batchId: 'batch-invalid',
      status: 'rejected',
      retryable: false,
      errorCode: 'INVALID_BATCH',
    });
  });

  it('applies a status envelope and emits the run summary', async () => {
    const { capture, emitted, gateway } = harness({ runs: [runRecord()] });

    await gateway.handleEnvelope(
      envelope(SOCIAL_CAPTURE_STATUS_ENVELOPE_TYPE, statusPayload({ status: 'running' })),
    );

    expect(capture.handleStatus).toHaveBeenCalledWith({ taskId: 'run-1', status: 'running' });
    expect(emitted.at(-1)).toEqual({
      channel: 'social.capture.updated',
      payload: expect.objectContaining({ id: 'run-1', status: 'running' }),
    });
  });

  it('acks a duplicate batch again without double counting', async () => {
    const { capture, sent, gateway } = harness({ runs: [runRecord()] });
    const batch = envelope(SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE, batchPayload());

    await gateway.handleEnvelope(batch);
    await gateway.handleEnvelope(batch);

    expect(sent).toHaveLength(2);
    expect(sent[1]?.payload).toMatchObject({
      batchId: 'batch-1',
      status: 'accepted',
      retryable: false,
    });
    const run = capture.getRun('run-1');
    expect(run?.postCount).toBe(1);
    expect(run?.commentCount).toBe(0);
  });

  it('ignores wrong source or target and unknown envelope types', async () => {
    const { capture, sent, emitted, gateway } = harness({ runs: [runRecord()] });

    await gateway.handleEnvelope({
      ...envelope(SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE, batchPayload()),
      source: 'desktop',
      target: 'extension',
    });
    await gateway.handleEnvelope(envelope('collect.result', { taskId: 'run-1' }));

    expect(capture.handleBatch).not.toHaveBeenCalled();
    expect(sent).toHaveLength(0);
    expect(emitted).toHaveLength(0);
  });

  it('starts a capture and returns the mapped run summary', async () => {
    const { capture, emitted, gateway } = harness();
    const input: StartSocialCaptureTaskInput = {
      platform: 'reddit',
      target: { kind: 'search', query: 'ceramic mug' },
      depth: 'posts_metrics_comments',
      subject: { type: 'keyword', id: 'keyword-1' },
      maxItems: 50,
    };

    const summary = await gateway.start(input);

    expect(capture.startTask).toHaveBeenCalledWith(input);
    expect(summary).toMatchObject({
      id: 'run-1',
      platform: 'reddit',
      mode: 'task',
      status: 'pending',
      query: 'ceramic mug',
      subject: { type: 'keyword', id: 'keyword-1' },
      postCount: 0,
      commentCount: 0,
    });
    expect(emitted).toEqual([{ channel: 'social.capture.updated', payload: summary }]);
  });

  it('sends exactly one session request envelope and creates no run', async () => {
    const { capture, sent, emitted, gateway } = harness();

    const result = await gateway.requestSession({
      platform: 'pinterest',
      query: '  ceramic mug  ',
      subject: { type: 'keyword', id: 'keyword-1' },
      caps: { maxItems: 20, maxPages: 10 },
    });

    expect(capture.startTask).not.toHaveBeenCalled();
    expect(emitted).toHaveLength(0);
    expect(sent).toHaveLength(1);
    const envelope = sent[0];
    expect(envelope?.type).toBe(SOCIAL_CAPTURE_SESSION_REQUEST_ENVELOPE_TYPE);
    expect(envelope?.source).toBe('desktop');
    expect(envelope?.target).toBe('extension');
    expect(envelope?.correlationId).toBe(result.requestId);
    expect(SocialCaptureSessionRequestSchema.parse(envelope?.payload)).toEqual({
      requestId: result.requestId,
      platform: 'pinterest',
      query: 'ceramic mug',
      subject: { type: 'keyword', id: 'keyword-1' },
      caps: { maxItems: 20, maxPages: 10 },
    });
  });

  it('rejects an invalid session request before sending anything', async () => {
    const { capture, sent, gateway } = harness();

    await expect(
      gateway.requestSession({
        platform: 'pinterest',
        query: '   ',
        subject: { type: 'keyword', id: 'keyword-1' },
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(
      gateway.requestSession({
        platform: 'pinterest',
        query: 'ceramic mug',
        subject: { type: 'keyword', id: 'keyword-1' },
        caps: { maxItems: 101 },
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    expect(capture.startTask).not.toHaveBeenCalled();
    expect(sent).toHaveLength(0);
  });

  it('cancels a run and returns the mapped summary', async () => {
    const { capture, emitted, gateway } = harness();
    const started = await gateway.start({
      platform: 'reddit',
      target: { kind: 'search', query: 'ceramic mug' },
      depth: 'posts_metrics',
      subject: { type: 'keyword', id: 'keyword-1' },
    });

    const cancelled = await gateway.cancel(started.id);

    expect(capture.cancel).toHaveBeenCalledWith('run-1');
    expect(cancelled).toMatchObject({ id: 'run-1', status: 'cancelled' });
    expect(emitted.at(-1)?.payload.status).toBe('cancelled');
  });

  it('sweeps idle sessions on the bounded timer and stops on dispose', () => {
    vi.useFakeTimers();
    const { capture, gateway } = harness({
      runs: [runRecord({ mode: 'session', status: 'running' })],
      sweepIntervalMs: 1_000,
    });

    vi.advanceTimersByTime(1_000);
    expect(capture.sweepIdleSessions).toHaveBeenCalledTimes(1);

    gateway.dispose();
    vi.advanceTimersByTime(10_000);
    expect(capture.sweepIdleSessions).toHaveBeenCalledTimes(1);
  });

  it('emits a summary when the sweep finalizes a tracked run', async () => {
    vi.useFakeTimers();
    const { capture, sweepIdleSessions, emitted, gateway } = harness({
      runs: [runRecord({ mode: 'session', status: 'running' })],
      sweepIntervalMs: 1_000,
    });
    await gateway.handleEnvelope(
      envelope(SOCIAL_CAPTURE_STATUS_ENVELOPE_TYPE, statusPayload({ status: 'running' })),
    );
    expect(emitted.at(-1)?.payload.status).toBe('running');

    sweepIdleSessions.mockImplementation(() => {
      const run = capture.runs.get('run-1');
      if (run !== undefined) {
        capture.runs.set('run-1', { ...run, status: 'partial', completedAt: NOW_ISO });
      }
      return 1;
    });
    vi.advanceTimersByTime(1_000);

    expect(emitted.at(-1)?.payload).toMatchObject({ id: 'run-1', status: 'partial' });
    gateway.dispose();
  });
});

describe('toSocialCaptureRunSummary', () => {
  it('keeps missing optional fields absent and bounds stored warnings/errors', () => {
    const summary = toSocialCaptureRunSummary(
      runRecord({
        warnings: ['first', 42, '', 'second'],
        errors: [
          { code: 'CAPTURE_FAILED', message: 'boom' },
          { code: '', message: 'missing code' },
          'not-an-error',
          { code: 'NO_MESSAGE' },
        ],
      }),
    );

    expect(summary).toMatchObject({
      id: 'run-1',
      platform: 'reddit',
      mode: 'task',
      status: 'pending',
      warnings: ['first', 'second'],
      errors: [
        { code: 'CAPTURE_FAILED', message: 'boom' },
        { code: 'NO_MESSAGE', message: 'NO_MESSAGE' },
      ],
    });
    expect(Object.hasOwn(summary ?? {}, 'query')).toBe(false);
    expect(Object.hasOwn(summary ?? {}, 'subject')).toBe(false);
    expect(Object.hasOwn(summary ?? {}, 'completedAt')).toBe(false);
  });

  it('skips a run without a renderable platform or mode', () => {
    expect(toSocialCaptureRunSummary(runRecord({ platforms: [] }))).toBeUndefined();
    expect(toSocialCaptureRunSummary(runRecord({ mode: undefined }))).toBeUndefined();
  });
});
