import {
  CollectionEventSchema,
  MessageEnvelopeSchema,
  SessionCollectPayloadSchema,
  SocialCaptureBatchPayloadSchema,
  type MessageEnvelope,
  type SessionCollectPayload,
  type SocialCaptureBatchPayload,
} from '@product-scout/contracts';
import { describe, expect, it } from 'vitest';

import { SocialWireValidationError } from '../src/runtime/social/wire.ts';
import type { ChannelClient } from './channel-client.ts';
import { OutboundMessenger } from './outbound.ts';

const TIMESTAMP = '2026-12-07T00:00:00.000Z';

describe('OutboundMessenger', () => {
  it('emits accepted, progress and result envelopes with valid shapes', () => {
    const sent: MessageEnvelope[] = [];
    const client = {
      send: (envelope: MessageEnvelope) => {
        sent.push(envelope);
      },
    } as unknown as ChannelClient;
    const messenger = new OutboundMessenger(client, () => TIMESTAMP);

    messenger.taskAccepted({
      taskId: 'task-1',
      status: 'accepted',
      recordsCollected: 0,
      updatedAt: TIMESTAMP,
    });
    messenger.taskProgress({
      taskId: 'task-1',
      status: 'running',
      recordsCollected: 2,
      resultCount: 1,
      maxItems: 4,
      updatedAt: TIMESTAMP,
    });
    messenger.collectResult({
      resultId: 'task-1:0:0',
      taskId: 'task-1',
      platform: 'etsy',
      pageUrl: 'https://www.etsy.com/search?q=test',
      records: [{ id: 1 }],
      extractedAt: TIMESTAMP,
      warnings: [],
      receivedAt: TIMESTAMP,
      pageIndex: 0,
      chunkIndex: 0,
      nextCheckpoint: 'cursor-1',
    });
    messenger.taskFailed(
      {
        taskId: 'task-1',
        status: 'failed',
        recordsCollected: 2,
        error: 'page blocked',
        errorCode: 'EXTRACTION_FAILED',
        updatedAt: TIMESTAMP,
      },
      'page blocked',
    );

    expect(sent).toHaveLength(4);
    for (const message of sent) {
      expect(MessageEnvelopeSchema.safeParse(message).success).toBe(true);
      expect(message.source).toBe('extension');
      expect(message.target).toBe('desktop');
    }

    expect(sent[0]?.type).toBe('task.accepted');
    expect(sent[1]?.payload).toMatchObject({ progress: 0.5 });
    expect(sent[2]?.type).toBe('collect.result');
    expect(sent[2]?.payload).toMatchObject({ nextCheckpoint: 'cursor-1' });
    expect(sent[3]?.payload).toMatchObject({
      taskId: 'task-1',
      errorCode: 'EXTRACTION_FAILED',
    });
  });

  it('emits accepted metadata, heartbeats and structured failures', () => {
    const sent: MessageEnvelope[] = [];
    const client = {
      send: (envelope: MessageEnvelope) => {
        sent.push(envelope);
      },
    } as unknown as ChannelClient;
    const messenger = new OutboundMessenger(client, () => TIMESTAMP);
    const failure = {
      code: 'RATE_LIMITED',
      kind: 'rate_limited' as const,
      message: 'slow down',
      stage: 'pacing',
      retryable: true,
      retryAfterMs: 5_000,
      attempt: 2,
      platform: 'etsy',
    };
    const task = {
      taskId: 'task-1',
      status: 'running' as const,
      platform: 'etsy',
      recordsCollected: 3,
      updatedAt: TIMESTAMP,
      acceptedAt: TIMESTAMP,
      attemptId: 'attempt-1',
      checkpoint: 'page:2',
      error: 'slow down',
      errorCode: 'RATE_LIMITED',
      failure,
    };

    messenger.taskAccepted(task);
    messenger.taskHeartbeat(task, {
      phase: 'extracting',
      pageIndex: 2,
      recordsCollected: 3,
    });
    messenger.taskFailed(task, 'slow down');

    expect(sent.map((message) => message.type)).toEqual([
      'task.accepted',
      'task.heartbeat',
      'task.failed',
    ]);
    for (const message of sent) {
      expect(MessageEnvelopeSchema.safeParse(message).success).toBe(true);
      expect(
        CollectionEventSchema.safeParse({
          ...(message.payload as Record<string, unknown>),
          type: message.type,
        }).success,
      ).toBe(true);
    }
    expect(sent[0]?.payload).toMatchObject({
      taskId: 'task-1',
      attemptId: 'attempt-1',
      acceptedAt: TIMESTAMP,
    });
    expect(sent[1]?.payload).toEqual({
      taskId: 'task-1',
      attemptId: 'attempt-1',
      at: TIMESTAMP,
      phase: 'extracting',
      pageIndex: 2,
      recordsCollected: 3,
    });
    expect(sent[2]?.payload).toMatchObject({
      taskId: 'task-1',
      error: 'slow down',
      errorCode: 'RATE_LIMITED',
      attemptId: 'attempt-1',
      checkpoint: 'page:2',
      retryAfterMs: 5_000,
      failure,
    });
  });

  it('includes action and authState on collect.result only when present', () => {
    const sent: MessageEnvelope[] = [];
    const client = {
      send: (envelope: MessageEnvelope) => {
        sent.push(envelope);
      },
    } as unknown as ChannelClient;
    const messenger = new OutboundMessenger(client, () => TIMESTAMP);
    const base = {
      resultId: 'task-1:0:0',
      taskId: 'task-1',
      platform: 'etsy',
      pageUrl: 'https://www.etsy.com/listing/1/reviews',
      records: [{ id: 'review-1' }],
      extractedAt: TIMESTAMP,
      warnings: [],
      receivedAt: TIMESTAMP,
      pageIndex: 0,
      chunkIndex: 0,
    };

    messenger.collectResult({
      ...base,
      action: 'reviews',
      authState: 'authenticated',
    });
    messenger.collectResult(base);

    expect(sent[0]?.payload).toMatchObject({
      taskId: 'task-1',
      action: 'reviews',
      authState: 'authenticated',
    });
    expect(sent[1]?.payload).not.toHaveProperty('action');
    expect(sent[1]?.payload).not.toHaveProperty('authState');
    expect(MessageEnvelopeSchema.safeParse(sent[0]).success).toBe(true);
  });

  it('preserves SERP position and result type fields on collect.result listing records', () => {
    const sent: MessageEnvelope[] = [];
    const client = {
      send: (envelope: MessageEnvelope) => {
        sent.push(envelope);
      },
    } as unknown as ChannelClient;
    const messenger = new OutboundMessenger(client, () => TIMESTAMP);
    const records = [
      {
        platform: 'amazon',
        externalId: 'B0TESTSPON',
        title: 'Sponsored ceramic mug',
        url: 'https://www.amazon.com/dp/B0TESTSPON',
        searchPosition: 2,
        searchResultType: 'sponsored',
        images: [],
        attributes: { asin: 'B0TESTSPON' },
      },
    ];

    messenger.collectResult({
      resultId: 'task-1:0:0',
      taskId: 'task-1',
      platform: 'amazon',
      pageUrl: 'https://www.amazon.com/s?k=ceramic+mug',
      records,
      extractedAt: TIMESTAMP,
      warnings: [],
      receivedAt: TIMESTAMP,
      pageIndex: 0,
      chunkIndex: 0,
    });

    expect(sent).toHaveLength(1);
    const envelope = sent[0];
    expect(MessageEnvelopeSchema.safeParse(envelope).success).toBe(true);
    if (envelope === undefined) {
      throw new Error('expected a collect.result envelope');
    }
    expect((envelope.payload as { records: unknown[] }).records).toEqual(records);
  });

  it('emits a collect.session envelope correlated by session id', () => {
    const sent: MessageEnvelope[] = [];
    const client = {
      send: (envelope: MessageEnvelope) => {
        sent.push(envelope);
      },
    } as unknown as ChannelClient;
    const messenger = new OutboundMessenger(client, () => TIMESTAMP);
    const payload: SessionCollectPayload = {
      sessionId: 'session:00000000-0000-4000-8000-000000000000',
      platform: 'etsy',
      query: 'mug',
      pageUrl: 'https://www.etsy.com/search?q=mug',
      batchIndex: 0,
      records: [
        {
          platform: 'etsy',
          externalId: '123',
          title: 'Wall art',
          url: 'https://www.etsy.com/listing/123',
          attributes: {},
          source: {
            sourceUrl: 'https://www.etsy.com/listing/123',
            collectedAt: TIMESTAMP,
            extractionMethod: 'dom-snapshot',
          },
        },
      ],
      extractedAt: TIMESTAMP,
      warnings: [],
      completeness: 1,
      done: false,
    };

    expect(SessionCollectPayloadSchema.safeParse(payload).success).toBe(true);
    messenger.sessionCollect(payload);

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      type: 'collect.session',
      source: 'extension',
      target: 'desktop',
      correlationId: payload.sessionId,
    });
    expect(MessageEnvelopeSchema.safeParse(sent[0]).success).toBe(true);
  });

  it('emits a collect.quick.request envelope for desktop scheduling', () => {
    const sent: MessageEnvelope[] = [];
    const client = {
      send: (envelope: MessageEnvelope) => {
        sent.push(envelope);
      },
    } as unknown as ChannelClient;
    const messenger = new OutboundMessenger(client, () => TIMESTAMP);

    messenger.quickCaptureRequest({
      quickId: 'quick:9f4c1a2b-3d4e-4f50-8a9b-0c1d2e3f4a5b',
      platform: 'etsy',
      url: 'https://www.etsy.com/listing/123',
      pageUrl: 'https://www.etsy.com/listing/123',
      targetKind: 'listing',
      title: 'Wall art',
    });

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      type: 'collect.quick.request',
      source: 'extension',
      target: 'desktop',
      correlationId: 'quick:9f4c1a2b-3d4e-4f50-8a9b-0c1d2e3f4a5b',
      payload: {
        quickId: 'quick:9f4c1a2b-3d4e-4f50-8a9b-0c1d2e3f4a5b',
        platform: 'etsy',
        url: 'https://www.etsy.com/listing/123',
        pageUrl: 'https://www.etsy.com/listing/123',
        targetKind: 'listing',
        title: 'Wall art',
      },
    });
    expect(MessageEnvelopeSchema.safeParse(sent[0]).success).toBe(true);
  });

  it('emits a legacy collect.quick envelope with source extension and target desktop', () => {
    const sent: MessageEnvelope[] = [];
    const client = {
      send: (envelope: MessageEnvelope) => {
        sent.push(envelope);
      },
    } as unknown as ChannelClient;
    const messenger = new OutboundMessenger(client, () => TIMESTAMP);

    messenger.quickCollect({
      quickId: 'quick:9f4c1a2b-3d4e-4f50-8a9b-0c1d2e3f4a5b',
      platform: 'etsy',
      action: 'listing_detail',
      targetKind: 'listing',
      url: 'https://www.etsy.com/listing/123',
      pageUrl: 'https://www.etsy.com/listing/123',
      records: [
        {
          platform: 'etsy',
          externalId: '123',
          title: 'Wall art',
          url: 'https://www.etsy.com/listing/123',
          images: [],
        },
      ],
      extractedAt: TIMESTAMP,
      warnings: [],
      completeness: 0.9,
    });

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      type: 'collect.quick',
      source: 'extension',
      target: 'desktop',
      correlationId: 'quick:9f4c1a2b-3d4e-4f50-8a9b-0c1d2e3f4a5b',
    });
    expect(MessageEnvelopeSchema.safeParse(sent[0]).success).toBe(true);
  });

  it('emits a social.capture.batch envelope correlated by task id', () => {
    const sent: MessageEnvelope[] = [];
    const client = {
      send: (envelope: MessageEnvelope) => {
        sent.push(envelope);
      },
    } as unknown as ChannelClient;
    const messenger = new OutboundMessenger(client, () => TIMESTAMP);
    const payload: SocialCaptureBatchPayload = {
      batchId: 'batch-1',
      taskId: 'task-1',
      platform: 'reddit',
      mode: 'task',
      batchIndex: 0,
      records: [
        {
          schemaVersion: 1,
          captureId: 'capture-post-1',
          platform: 'reddit',
          externalId: 'post-1',
          kind: 'post',
          url: 'https://www.reddit.com/r/mugs/comments/post-1/demo/',
          title: 'Travel mug leaks',
          provenance: {
            accessMethod: 'user-assisted',
            provider: 'chrome-extension',
            sourceUrl: 'https://www.reddit.com/r/mugs/comments/post-1/demo/',
            capturedAt: TIMESTAMP,
          },
        },
      ],
      comments: [
        {
          schemaVersion: 1,
          captureId: 'capture-comment-1',
          platform: 'reddit',
          postExternalId: 'post-1',
          externalId: 'comment-1',
          text: 'The lid leaks after a week.',
          provenance: {
            accessMethod: 'user-assisted',
            provider: 'chrome-extension',
            sourceUrl: 'https://www.reddit.com/r/mugs/comments/post-1/demo/',
            capturedAt: TIMESTAMP,
          },
        },
      ],
      done: true,
      warnings: [],
      capturedAt: TIMESTAMP,
    };

    expect(SocialCaptureBatchPayloadSchema.safeParse(payload).success).toBe(true);
    messenger.socialBatch(payload);

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      type: 'social.capture.batch',
      source: 'extension',
      target: 'desktop',
      correlationId: 'task-1',
    });
    expect(sent[0]?.payload).toEqual(payload);
    expect(MessageEnvelopeSchema.safeParse(sent[0]).success).toBe(true);
    expect(SocialCaptureBatchPayloadSchema.safeParse(sent[0]?.payload).success).toBe(true);
  });

  it('emits a social.capture.status envelope correlated by task id', () => {
    const sent: MessageEnvelope[] = [];
    const client = {
      send: (envelope: MessageEnvelope) => {
        sent.push(envelope);
      },
    } as unknown as ChannelClient;
    const messenger = new OutboundMessenger(client, () => TIMESTAMP);

    messenger.socialStatus({
      taskId: 'task-1',
      status: 'running',
      progress: { posts: 3, comments: 1, pages: 1 },
    });

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      type: 'social.capture.status',
      source: 'extension',
      target: 'desktop',
      correlationId: 'task-1',
      payload: {
        taskId: 'task-1',
        status: 'running',
        progress: { posts: 3, comments: 1, pages: 1 },
      },
    });
    expect(MessageEnvelopeSchema.safeParse(sent[0]).success).toBe(true);
  });

  it('rejects an invalid social batch before sending', () => {
    const sent: MessageEnvelope[] = [];
    const client = {
      send: (envelope: MessageEnvelope) => {
        sent.push(envelope);
      },
    } as unknown as ChannelClient;
    const messenger = new OutboundMessenger(client, () => TIMESTAMP);

    expect(() =>
      messenger.socialBatch({
        batchId: 'batch-1',
        taskId: 'task-1',
        platform: 'reddit',
        mode: 'task',
        batchIndex: 0,
        records: [],
        done: false,
        warnings: [],
        capturedAt: TIMESTAMP,
      }),
    ).toThrow(SocialWireValidationError);
    expect(sent).toHaveLength(0);
  });
});
