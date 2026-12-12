import { describe, expect, it, vi } from 'vitest';
import type { MessageEnvelope, QuickCollectAckPayload } from '@product-scout/contracts';
import { QUICK_COLLECT_ENVELOPE_TYPE } from '@product-scout/contracts';

import { createQuickHandler } from './quick-handler.ts';

const QUICK_ID = 'quick:9f4c1a2b-3d4e-4f50-8a9b-0c1d2e3f4a5b';
const NOW = '2026-12-09T00:00:00.000Z';

function envelope(payload: Record<string, unknown> = {}): MessageEnvelope {
  return {
    id: 'message-1',
    version: '1',
    type: QUICK_COLLECT_ENVELOPE_TYPE,
    timestamp: NOW,
    source: 'extension',
    target: 'desktop',
    payload: {
      quickId: QUICK_ID,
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
      extractedAt: NOW,
      warnings: [],
      completeness: 0.9,
      ...payload,
    },
  };
}

function harness(options: { ingest?: () => Promise<unknown>; now?: () => number } = {}) {
  const acks: QuickCollectAckPayload[] = [];
  const ingest = vi.fn(options.ingest ?? (async () => ({ status: 'accepted', taskId: QUICK_ID })));
  const handler = createQuickHandler({
    ingest: ingest as never,
    sendAck: (ack) => acks.push(ack),
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  return { handler, acks, ingest };
}

describe('createQuickHandler', () => {
  it('sends an accepted ack after ingestion', async () => {
    const { handler, acks } = harness();
    await handler.handle(envelope());
    expect(acks).toEqual([{ quickId: QUICK_ID, status: 'accepted', retryable: false }]);
  });

  it('rejects invalid fields permanently without ingesting', async () => {
    const { handler, acks, ingest } = harness();
    await handler.handle(envelope({ platform: 'walmart' }));
    expect(ingest).not.toHaveBeenCalled();
    expect(acks[0]).toMatchObject({ status: 'rejected', retryable: false });
  });

  it('returns retryable for rate limits and transient failures', async () => {
    let now = 0;
    const { handler, acks, ingest } = harness({
      now: () => now,
      ingest: async () => {
        throw new Error('database busy');
      },
    });

    await handler.handle(envelope());
    expect(acks[0]).toMatchObject({ status: 'rejected', retryable: true });

    ingest.mockImplementation(async () => ({ status: 'accepted', taskId: QUICK_ID }));
    for (let index = 0; index < 59; index += 1) {
      await handler.handle(envelope());
    }
    await handler.handle(envelope());
    expect(acks.at(-1)).toMatchObject({
      status: 'rejected',
      retryable: true,
      errorCode: 'RATE_LIMITED',
    });

    now += 61_000;
    await handler.handle(envelope());
    expect(acks.at(-1)).toMatchObject({ status: 'accepted' });
  });

  it('rejects a terminal task permanently', async () => {
    const { handler, acks } = harness({
      ingest: async () => ({ status: 'rejected', taskId: QUICK_ID, message: 'task failed' }),
    });
    await handler.handle(envelope());
    expect(acks[0]).toMatchObject({ status: 'rejected', retryable: false });
  });

  it('maps an already completed replay to an accepted ack', async () => {
    const { handler, acks } = harness({
      ingest: async () => ({ status: 'already_completed', taskId: QUICK_ID }),
    });
    await handler.handle(envelope());
    expect(acks).toEqual([{ quickId: QUICK_ID, status: 'accepted', retryable: false }]);
  });
});
