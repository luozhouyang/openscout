import { describe, expect, it, vi } from 'vitest';
import type { MessageEnvelope, QuickCollectAckPayload } from '@openscout/contracts';
import {
  QUICK_CAPTURE_REQUEST_ENVELOPE_TYPE,
  QUICK_COLLECT_ENVELOPE_TYPE,
} from '@openscout/contracts';

import { createQuickHandler } from '../../src/ws/handlers/quick-collect.ts';

const QUICK_ID = 'quick:9f4c1a2b-3d4e-4f50-8a9b-0c1d2e3f4a5b';
const NOW = '2026-12-09T00:00:00.000Z';

function baseEnvelope(type: string, payload: Record<string, unknown>): MessageEnvelope {
  return {
    id: 'message-1',
    version: '1',
    type,
    timestamp: NOW,
    source: 'extension',
    target: 'desktop',
    payload,
  };
}

function envelope(payload: Record<string, unknown> = {}): MessageEnvelope {
  return baseEnvelope(QUICK_COLLECT_ENVELOPE_TYPE, {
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
  });
}

function requestEnvelope(payload: Record<string, unknown> = {}): MessageEnvelope {
  return baseEnvelope(QUICK_CAPTURE_REQUEST_ENVELOPE_TYPE, {
    quickId: QUICK_ID,
    platform: 'etsy',
    url: 'https://www.etsy.com/listing/123',
    pageUrl: 'https://www.etsy.com/listing/123',
    targetKind: 'listing',
    title: 'Wall art',
    ...payload,
  });
}

function harness(
  options: {
    ingest?: () => Promise<unknown>;
    schedule?: () => Promise<unknown>;
    now?: () => number;
  } = {},
) {
  const acks: QuickCollectAckPayload[] = [];
  const ingest = vi.fn(options.ingest ?? (async () => ({ status: 'accepted', taskId: QUICK_ID })));
  const schedule = vi.fn(
    options.schedule ?? (async () => ({ status: 'accepted', taskId: QUICK_ID })),
  );
  const handler = createQuickHandler({
    ingest: ingest as never,
    schedule: schedule as never,
    sendAck: (ack) => acks.push(ack),
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  return { handler, acks, ingest, schedule };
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
    expect(acks[0]).toMatchObject({ quickId: QUICK_ID, status: 'rejected', retryable: false });
  });

  it('schedules a quick capture request and sends an accepted ack', async () => {
    const { handler, acks, ingest, schedule } = harness();
    await handler.handle(requestEnvelope());

    expect(schedule).toHaveBeenCalledTimes(1);
    expect(schedule).toHaveBeenCalledWith({
      quickId: QUICK_ID,
      platform: 'etsy',
      url: 'https://www.etsy.com/listing/123',
      pageUrl: 'https://www.etsy.com/listing/123',
      targetKind: 'listing',
      title: 'Wall art',
    });
    expect(ingest).not.toHaveBeenCalled();
    expect(acks).toEqual([{ quickId: QUICK_ID, status: 'accepted', retryable: false }]);
  });

  it('rejects an invalid capture request without scheduling', async () => {
    const { handler, acks, schedule } = harness();
    await handler.handle(requestEnvelope({ platform: 'walmart' }));

    expect(schedule).not.toHaveBeenCalled();
    expect(acks[0]).toMatchObject({
      quickId: QUICK_ID,
      status: 'rejected',
      retryable: false,
      errorCode: 'INVALID_DATA',
    });
  });

  it('rejects a capture request whose platform does not match the listing URL', async () => {
    const { handler, acks, schedule } = harness();
    await handler.handle(requestEnvelope({ platform: 'temu' }));

    expect(schedule).not.toHaveBeenCalled();
    expect(acks[0]).toMatchObject({
      quickId: QUICK_ID,
      status: 'rejected',
      retryable: false,
      errorCode: 'INVALID_DATA',
    });
  });

  it('maps an already completed scheduled replay to an accepted ack', async () => {
    const { handler, acks } = harness({
      schedule: async () => ({ status: 'already_completed', taskId: QUICK_ID }),
    });
    await handler.handle(requestEnvelope());
    expect(acks).toEqual([{ quickId: QUICK_ID, status: 'accepted', retryable: false }]);
  });

  it('rejects a terminal scheduled task permanently', async () => {
    const { handler, acks } = harness({
      schedule: async () => ({ status: 'rejected', taskId: QUICK_ID, message: 'task failed' }),
    });
    await handler.handle(requestEnvelope());
    expect(acks[0]).toMatchObject({
      quickId: QUICK_ID,
      status: 'rejected',
      retryable: false,
      message: 'task failed',
    });
  });

  it('marks a transient scheduling failure retryable', async () => {
    const { handler, acks } = harness({
      schedule: async () => {
        throw new Error('database busy');
      },
    });
    await handler.handle(requestEnvelope());
    expect(acks[0]).toMatchObject({
      quickId: QUICK_ID,
      status: 'rejected',
      retryable: true,
      errorCode: 'INTERNAL_ERROR',
    });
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

  it('shares the quota window across legacy payloads and capture requests', async () => {
    let now = 0;
    const { handler, acks, ingest, schedule } = harness({ now: () => now });

    for (let index = 0; index < 30; index += 1) {
      await handler.handle(envelope());
    }
    for (let index = 0; index < 30; index += 1) {
      await handler.handle(requestEnvelope());
    }
    await handler.handle(requestEnvelope());
    expect(acks.at(-1)).toMatchObject({
      status: 'rejected',
      retryable: true,
      errorCode: 'RATE_LIMITED',
    });
    expect(ingest).toHaveBeenCalledTimes(30);
    expect(schedule).toHaveBeenCalledTimes(30);

    now += 61_000;
    await handler.handle(requestEnvelope());
    expect(acks.at(-1)).toMatchObject({ status: 'accepted' });
    expect(schedule).toHaveBeenCalledTimes(31);
  });

  it('rejects a terminal legacy task permanently', async () => {
    const { handler, acks } = harness({
      ingest: async () => ({ status: 'rejected', taskId: QUICK_ID, message: 'task failed' }),
    });
    await handler.handle(envelope());
    expect(acks[0]).toMatchObject({ status: 'rejected', retryable: false });
  });

  it('maps an already completed legacy replay to an accepted ack', async () => {
    const { handler, acks } = harness({
      ingest: async () => ({ status: 'already_completed', taskId: QUICK_ID }),
    });
    await handler.handle(envelope());
    expect(acks).toEqual([{ quickId: QUICK_ID, status: 'accepted', retryable: false }]);
  });
});
