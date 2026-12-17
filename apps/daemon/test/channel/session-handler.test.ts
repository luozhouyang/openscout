import {
  SESSION_COLLECT_ENVELOPE_TYPE,
  type MessageEnvelope,
  type SessionCollectAckPayload,
} from '@openscout/contracts';
import { CollectionServiceError } from '@openscout/core';
import { describe, expect, it, vi } from 'vitest';

import { createSessionHandler } from '../../src/ws/handlers/session-collect.ts';

const SESSION_ID = 'session:00000000-0000-4000-8000-000000000000';
const OTHER_SESSION_ID = 'session:11111111-1111-4111-8111-111111111111';
const NOW = '2026-12-11T00:00:00.000Z';

function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    sessionId: SESSION_ID,
    platform: 'etsy',
    query: 'wall art',
    pageUrl: 'https://www.etsy.com/search?q=wall+art',
    batchIndex: 0,
    records: [
      {
        platform: 'etsy',
        externalId: '123',
        title: 'Wall art',
        url: 'https://www.etsy.com/listing/123',
      },
    ],
    extractedAt: NOW,
    warnings: [],
    completeness: 1,
    done: false,
    ...overrides,
  };
}

function envelope(overrides: Record<string, unknown> = {}): MessageEnvelope {
  return {
    id: 'message-1',
    version: '1',
    type: SESSION_COLLECT_ENVELOPE_TYPE,
    timestamp: NOW,
    source: 'extension',
    target: 'desktop',
    payload: payload(overrides),
  };
}

function harness(
  options: {
    ingest?: () => Promise<unknown>;
    now?: () => number;
    burst?: number;
    refillPerMinute?: number;
  } = {},
) {
  const acks: SessionCollectAckPayload[] = [];
  const ingest = vi.fn(options.ingest ?? (async () => ({ status: 'accepted' })));
  const handler = createSessionHandler({
    ingest: ingest as never,
    sendAck: (ack) => acks.push(ack),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.burst === undefined ? {} : { burst: options.burst }),
    ...(options.refillPerMinute === undefined ? {} : { refillPerMinute: options.refillPerMinute }),
  });
  return { handler, acks, ingest };
}

describe('createSessionHandler', () => {
  it('sends an accepted ack after ingestion', async () => {
    const { handler, acks, ingest } = harness();
    await handler.handle(envelope());

    expect(ingest).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: SESSION_ID, batchIndex: 0 }),
    );
    expect(acks).toEqual([
      { sessionId: SESSION_ID, batchIndex: 0, status: 'accepted', retryable: false },
    ]);
  });

  it('accepts a done marker without records', async () => {
    const { handler, acks } = harness();
    await handler.handle(envelope({ records: [], batchIndex: 3, done: true }));

    expect(acks[0]).toMatchObject({ status: 'accepted', batchIndex: 3 });
  });

  it('rejects invalid payloads permanently without ingesting', async () => {
    const { handler, acks, ingest } = harness();
    await handler.handle(envelope({ platform: 'walmart' }));
    expect(ingest).not.toHaveBeenCalled();
    expect(acks[0]).toMatchObject({
      status: 'rejected',
      retryable: false,
      errorCode: 'INVALID_DATA',
    });

    await handler.handle(envelope({ records: [], done: false }));
    expect(acks.at(-1)).toMatchObject({ errorCode: 'INVALID_DATA' });
  });

  it('stays silent when an invalid payload has no correlatable session id', async () => {
    const { handler, acks } = harness();
    await handler.handle(envelope({ sessionId: 'quick:1' }));
    expect(acks).toEqual([]);
  });

  it('rate limits one session through a token bucket that refills', async () => {
    let now = 0;
    const { handler, acks } = harness({ now: () => now, burst: 2, refillPerMinute: 60 });

    await handler.handle(envelope({ batchIndex: 0 }));
    await handler.handle(envelope({ batchIndex: 1 }));
    await handler.handle(envelope({ batchIndex: 2 }));
    expect(acks.at(-1)).toMatchObject({
      status: 'rejected',
      retryable: true,
      errorCode: 'RATE_LIMITED',
    });

    now += 1_000;
    await handler.handle(envelope({ batchIndex: 3 }));
    expect(acks.at(-1)).toMatchObject({ status: 'accepted' });

    await handler.handle(envelope({ batchIndex: 4 }));
    expect(acks.at(-1)).toMatchObject({ errorCode: 'RATE_LIMITED' });
  });

  it('keeps token buckets separate per session', async () => {
    let now = 0;
    const { handler, acks } = harness({ now: () => now, burst: 1 });

    await handler.handle(envelope());
    await handler.handle(envelope({ batchIndex: 1 }));
    expect(acks.at(-1)).toMatchObject({ errorCode: 'RATE_LIMITED' });

    await handler.handle(envelope({ sessionId: OTHER_SESSION_ID, batchIndex: 0 }));
    expect(acks.at(-1)).toMatchObject({
      status: 'accepted',
      sessionId: OTHER_SESSION_ID,
    });
  });

  it('accepts normal 600 ms debounced batches beyond the old window', async () => {
    let now = 0;
    const { handler, acks } = harness({ now: () => now });

    for (let index = 0; index < 150; index += 1) {
      await handler.handle(envelope({ batchIndex: index }));
      now += 400;
    }

    expect(acks).toHaveLength(150);
    expect(acks.every((ack) => ack.status === 'accepted')).toBe(true);
  });

  it('maps a platform mismatch to a permanent INVALID_DATA rejection', async () => {
    const { handler, acks } = harness({
      ingest: async () => {
        throw new CollectionServiceError('INVALID_PAYLOAD', 'session platform mismatch');
      },
    });
    await handler.handle(envelope());
    expect(acks[0]).toMatchObject({
      status: 'rejected',
      retryable: false,
      errorCode: 'INVALID_DATA',
      message: 'session platform mismatch',
    });
  });

  it('returns a retryable failure when ingestion throws', async () => {
    const { handler, acks } = harness({
      ingest: async () => {
        throw new Error('database busy');
      },
    });
    await handler.handle(envelope());
    expect(acks[0]).toMatchObject({
      status: 'rejected',
      retryable: true,
      errorCode: 'INTERNAL_ERROR',
      message: 'database busy',
    });
  });

  it('ignores other envelope types', async () => {
    const { handler, acks, ingest } = harness();
    await handler.handle({ ...envelope(), type: 'collect.result' });
    expect(ingest).not.toHaveBeenCalled();
    expect(acks).toEqual([]);
  });
});
