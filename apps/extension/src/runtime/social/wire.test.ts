import {
  MessageEnvelopeSchema,
  SOCIAL_CAPTURE_ACK_ENVELOPE_TYPE,
  SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE,
  SOCIAL_CAPTURE_CANCEL_ENVELOPE_TYPE,
  SOCIAL_CAPTURE_STATUS_ENVELOPE_TYPE,
  SOCIAL_CAPTURE_TASK_ENVELOPE_TYPE,
  SocialCaptureAckSchema,
  SocialCaptureBatchPayloadSchema,
  SocialCaptureCommentSchema,
  SocialCaptureStatusSchema,
  SocialCaptureTaskSchema,
  type SocialCaptureBatchPayload,
  type SocialCaptureComment,
  type SocialCaptureRecord,
  type SocialCaptureTask,
} from '@product-scout/contracts';
import { describe, expect, it } from 'vitest';

import {
  SocialWireValidationError,
  socialAckEnvelope,
  socialBatchEnvelope,
  socialCancelEnvelope,
  socialStatusEnvelope,
  socialTaskEnvelope,
} from './wire.ts';

const CAPTURED_AT = '2026-12-12T10:00:00.000Z';
const SOURCE_URL = 'https://www.reddit.com/r/mugs/comments/post-1/demo/';

const task: SocialCaptureTask = {
  taskId: 'task-1',
  platform: 'reddit',
  target: { kind: 'search', query: 'travel mug' },
  depth: 'posts_metrics_comments',
  maxItems: 100,
  maxPages: 5,
  maxDetailPosts: 10,
  subject: { type: 'keyword', id: 'keyword-1' },
};

const record: SocialCaptureRecord = {
  schemaVersion: 1,
  captureId: 'capture-post-1',
  platform: 'reddit',
  externalId: 'post-1',
  kind: 'post',
  url: SOURCE_URL,
  title: 'My travel mug leaks',
  provenance: {
    accessMethod: 'user-assisted',
    provider: 'chrome-extension',
    sourceUrl: SOURCE_URL,
    capturedAt: CAPTURED_AT,
  },
};

const comment: SocialCaptureComment = {
  schemaVersion: 1,
  captureId: 'capture-comment-1',
  platform: 'reddit',
  postExternalId: 'post-1',
  externalId: 'comment-1',
  text: 'The lid leaks after a week.',
  provenance: {
    accessMethod: 'user-assisted',
    provider: 'chrome-extension',
    sourceUrl: SOURCE_URL,
    capturedAt: CAPTURED_AT,
  },
};

function batchPayload(overrides: Record<string, unknown> = {}): SocialCaptureBatchPayload {
  return {
    batchId: 'batch-1',
    taskId: 'task-1',
    platform: 'reddit',
    mode: 'task',
    batchIndex: 0,
    records: [record],
    comments: [comment],
    done: true,
    warnings: [],
    capturedAt: CAPTURED_AT,
    ...overrides,
  } as SocialCaptureBatchPayload;
}

describe('socialTaskEnvelope', () => {
  it('builds a validated task envelope correlated by task id', () => {
    const envelope = socialTaskEnvelope(task);

    expect(envelope).toMatchObject({
      version: '1',
      type: SOCIAL_CAPTURE_TASK_ENVELOPE_TYPE,
      source: 'extension',
      target: 'desktop',
      correlationId: 'task-1',
      payload: task,
    });
    expect(MessageEnvelopeSchema.safeParse(envelope).success).toBe(true);
    expect(SocialCaptureTaskSchema.safeParse(envelope.payload).success).toBe(true);
  });

  it.each([
    ['missing task id', { ...task, taskId: '' }],
    ['unknown platform', { ...task, platform: 'myspace' }],
    ['max items above 100', { ...task, maxItems: 101 }],
    ['empty search query', { ...task, target: { kind: 'search', query: ' ' } }],
  ])('rejects %s with a wire error', (_label, invalid) => {
    expect(() => socialTaskEnvelope(invalid as unknown as SocialCaptureTask)).toThrow(
      SocialWireValidationError,
    );
  });
});

describe('socialCancelEnvelope', () => {
  it('builds a cancel envelope correlated by task id', () => {
    const envelope = socialCancelEnvelope('task-1');

    expect(envelope).toMatchObject({
      type: SOCIAL_CAPTURE_CANCEL_ENVELOPE_TYPE,
      source: 'extension',
      target: 'desktop',
      correlationId: 'task-1',
      payload: { taskId: 'task-1' },
    });
    expect(MessageEnvelopeSchema.safeParse(envelope).success).toBe(true);
  });

  it('rejects a blank task id', () => {
    expect(() => socialCancelEnvelope('')).toThrow(SocialWireValidationError);
  });
});

describe('socialStatusEnvelope', () => {
  it('builds a status envelope with progress', () => {
    const status = {
      taskId: 'task-1',
      status: 'running' as const,
      progress: { posts: 12, comments: 4, pages: 2 },
      errorCode: 'RATE_LIMITED',
      message: 'Backing off',
    };
    expect(SocialCaptureStatusSchema.safeParse(status).success).toBe(true);

    const envelope = socialStatusEnvelope(status);

    expect(envelope).toMatchObject({
      type: SOCIAL_CAPTURE_STATUS_ENVELOPE_TYPE,
      source: 'extension',
      target: 'desktop',
      correlationId: 'task-1',
      payload: status,
    });
    expect(MessageEnvelopeSchema.safeParse(envelope).success).toBe(true);
  });

  it.each([
    ['missing task id', { taskId: '', status: 'running' }],
    ['unknown status', { taskId: 'task-1', status: 'partial' }],
    [
      'negative progress',
      { taskId: 'task-1', status: 'running', progress: { posts: -1, comments: 0, pages: 0 } },
    ],
  ])('rejects %s', (_label, invalid) => {
    expect(() => socialStatusEnvelope(invalid as never)).toThrow(SocialWireValidationError);
  });
});

describe('socialAckEnvelope', () => {
  it('builds an ack envelope correlated by batch id', () => {
    const ack = { batchId: 'batch-1', status: 'accepted' as const, retryable: false };
    expect(SocialCaptureAckSchema.safeParse(ack).success).toBe(true);

    const envelope = socialAckEnvelope(ack);

    expect(envelope).toMatchObject({
      type: SOCIAL_CAPTURE_ACK_ENVELOPE_TYPE,
      source: 'extension',
      target: 'desktop',
      correlationId: 'batch-1',
      payload: ack,
    });
    expect(MessageEnvelopeSchema.safeParse(envelope).success).toBe(true);
  });

  it('carries a retryable rejection', () => {
    const envelope = socialAckEnvelope({
      batchId: 'batch-2',
      status: 'rejected',
      retryable: true,
      errorCode: 'WRITE_FAILED',
      message: 'Busy',
    });

    expect(envelope.payload).toMatchObject({
      status: 'rejected',
      retryable: true,
      errorCode: 'WRITE_FAILED',
    });
  });

  it.each([
    ['missing batch id', { status: 'accepted', retryable: false }],
    ['missing retryable', { batchId: 'batch-1', status: 'accepted' }],
    ['unknown ack status', { batchId: 'batch-1', status: 'done', retryable: false }],
  ])('rejects %s', (_label, invalid) => {
    expect(() => socialAckEnvelope(invalid as never)).toThrow(SocialWireValidationError);
  });
});

describe('socialBatchEnvelope', () => {
  it('builds a batch envelope with records and comments', () => {
    const payload = batchPayload();
    expect(SocialCaptureBatchPayloadSchema.safeParse(payload).success).toBe(true);

    const envelope = socialBatchEnvelope(payload);

    expect(envelope).toMatchObject({
      type: SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE,
      source: 'extension',
      target: 'desktop',
      correlationId: 'task-1',
      payload: {
        batchId: 'batch-1',
        mode: 'task',
        taskId: 'task-1',
        platform: 'reddit',
      },
    });
    expect(envelope.payload.comments?.[0]).toMatchObject({ externalId: 'comment-1' });
    expect(envelope.payload).not.toHaveProperty('sessionId');
    expect(MessageEnvelopeSchema.safeParse(envelope).success).toBe(true);
    expect(SocialCaptureCommentSchema.safeParse(envelope.payload.comments?.[0]).success).toBe(true);
  });

  it('correlates session batches by session id and accepts a done marker', () => {
    const payload = batchPayload({
      taskId: undefined,
      sessionId: 'session-1',
      mode: 'session',
      records: [],
      comments: [],
      done: true,
    });

    const envelope = socialBatchEnvelope(payload);

    expect(envelope.correlationId).toBe('session-1');
    expect(envelope.payload).toMatchObject({ mode: 'session', sessionId: 'session-1' });
  });

  it.each([
    ['both task and session ids', { sessionId: 'session-1' }],
    ['neither task nor session id', { taskId: undefined }],
    ['an empty non-done batch', { records: [], comments: [], done: false }],
    ['a record from another platform', { records: [{ ...record, platform: 'youtube' }] }],
    ['a comment from another platform', { comments: [{ ...comment, platform: 'youtube' }] }],
  ])('rejects %s', (_label, overrides) => {
    expect(() => socialBatchEnvelope(batchPayload(overrides))).toThrow(SocialWireValidationError);
  });
});
