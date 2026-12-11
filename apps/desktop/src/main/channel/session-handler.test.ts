import {
  SESSION_COLLECT_ENVELOPE_TYPE,
  type MessageEnvelope,
  type SessionCollectAckPayload,
} from '@product-scout/contracts';
import { describe, expect, it, vi } from 'vitest';

import { createSessionHandler } from './session-handler.ts';

const SESSION_ID = 'session:00000000-0000-4000-8000-000000000000';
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

function harness(options: { ingest?: () => Promise<unknown>; now?: () => number } = {}) {
  const acks: SessionCollectAckPayload[] = [];
  const ingest = vi.fn(options.ingest ?? (async () => ({ status: 'accepted' })));
  const handler = createSessionHandler({
    ingest: ingest as never,
    sendAck: (ack) => acks.push(ack),
    ...(options.now === undefined ? {} : { now: options.now }),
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
    await handler.handle(envelope({ platform: 'amazon' }));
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

  it('returns a retryable rate limit that resets with the window', async () => {
    let now = 0;
    const { handler, acks } = harness({ now: () => now });

    for (let index = 0; index < 120; index += 1) {
      await handler.handle(envelope({ batchIndex: index }));
    }
    await handler.handle(envelope({ batchIndex: 120 }));
    expect(acks.at(-1)).toMatchObject({
      status: 'rejected',
      retryable: true,
      errorCode: 'RATE_LIMITED',
    });

    now += 61_000;
    await handler.handle(envelope({ batchIndex: 121 }));
    expect(acks.at(-1)).toMatchObject({ status: 'accepted' });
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
