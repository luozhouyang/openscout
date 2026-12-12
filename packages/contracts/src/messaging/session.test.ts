import { describe, expect, it } from 'vitest';

import { SessionCollectAckPayloadSchema, SessionCollectPayloadSchema } from './session.ts';

const SESSION_ID = 'session:00000000-0000-4000-8000-000000000000';

const record = {
  platform: 'etsy',
  externalId: '123',
  title: 'Handmade mug',
  url: 'https://www.etsy.com/listing/123',
  attributes: {},
  source: {
    sourceUrl: 'https://www.etsy.com/listing/123',
    collectedAt: '2026-12-11T00:00:00.000Z',
    extractionMethod: 'dom-scroll',
  },
};

describe('SessionCollectPayloadSchema', () => {
  it('accepts a non-empty batch', () => {
    const parsed = SessionCollectPayloadSchema.safeParse({
      sessionId: SESSION_ID,
      platform: 'etsy',
      query: 'mug',
      pageUrl: 'https://www.etsy.com/search?q=mug',
      batchIndex: 0,
      records: [record],
      extractedAt: '2026-12-11T00:00:00.000Z',
      warnings: [],
      completeness: 1,
      done: false,
    });
    expect(parsed.success).toBe(true);
  });

  it('accepts an optional authState without credentials', () => {
    const parsed = SessionCollectPayloadSchema.safeParse({
      sessionId: SESSION_ID,
      platform: 'etsy',
      pageUrl: 'https://www.etsy.com/search?q=mug',
      batchIndex: 1,
      records: [record],
      extractedAt: '2026-12-11T00:00:00.000Z',
      authState: 'anonymous',
      warnings: [],
      completeness: 1,
      done: false,
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.authState).toBe('anonymous');
  });

  it('rejects an empty batch unless it is a done marker', () => {
    const base = {
      sessionId: SESSION_ID,
      platform: 'etsy',
      pageUrl: 'https://www.etsy.com/search?q=mug',
      batchIndex: 0,
      extractedAt: '2026-12-11T00:00:00.000Z',
      warnings: [],
      completeness: 1,
    };
    expect(
      SessionCollectPayloadSchema.safeParse({ ...base, records: [], done: false }).success,
    ).toBe(false);
    expect(
      SessionCollectPayloadSchema.safeParse({ ...base, records: [], done: true }).success,
    ).toBe(true);
  });

  it('rejects records and page urls from another platform', () => {
    const temuRecord = {
      ...record,
      platform: 'temu',
      url: 'https://www.temu.com/goods.html?goods_id=123',
    };
    const base = {
      sessionId: SESSION_ID,
      platform: 'etsy',
      pageUrl: 'https://www.etsy.com/search?q=mug',
      batchIndex: 0,
      extractedAt: '2026-12-11T00:00:00.000Z',
      warnings: [],
      completeness: 1,
      done: false,
    };

    expect(SessionCollectPayloadSchema.safeParse({ ...base, records: [temuRecord] }).success).toBe(
      false,
    );
    expect(
      SessionCollectPayloadSchema.safeParse({
        ...base,
        records: [record],
        pageUrl: 'https://www.temu.com/search_result.html?search_key=mug',
      }).success,
    ).toBe(false);
    expect(
      SessionCollectPayloadSchema.safeParse({
        ...base,
        records: [
          {
            ...record,
            url: 'https://www.temu.com/goods.html?goods_id=123',
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      SessionCollectPayloadSchema.safeParse({
        ...base,
        records: [
          {
            ...record,
            source: {
              ...record.source,
              sourceUrl: 'https://www.temu.com/search_result.html?search_key=mug',
            },
          },
        ],
      }).success,
    ).toBe(false);
  });

  it('accepts a consistent temu batch', () => {
    const parsed = SessionCollectPayloadSchema.safeParse({
      sessionId: SESSION_ID,
      platform: 'temu',
      query: 'mug',
      pageUrl: 'https://www.temu.com/search_result.html?search_key=mug',
      batchIndex: 0,
      records: [
        {
          platform: 'temu',
          externalId: '456',
          title: 'Temu mug',
          url: 'https://www.temu.com/goods.html?goods_id=456',
        },
      ],
      extractedAt: '2026-12-11T00:00:00.000Z',
      warnings: [],
      completeness: 1,
      done: false,
    });
    expect(parsed.success).toBe(true);
  });

  it('accepts a consistent amazon batch', () => {
    const parsed = SessionCollectPayloadSchema.safeParse({
      sessionId: SESSION_ID,
      platform: 'amazon',
      query: 'ceramic mug',
      pageUrl: 'https://www.amazon.com/s?k=ceramic+mug',
      batchIndex: 0,
      records: [
        {
          platform: 'amazon',
          externalId: 'B0DCGLKZCQ',
          title: 'Ceramic mug',
          url: 'https://www.amazon.com/dp/B0DCGLKZCQ',
          source: {
            sourceUrl: 'https://www.amazon.com/s?k=ceramic+mug',
            collectedAt: '2026-12-11T00:00:00.000Z',
            extractionMethod: 'dom-selector',
          },
        },
      ],
      extractedAt: '2026-12-11T00:00:00.000Z',
      warnings: [],
      completeness: 1,
      done: false,
    });
    expect(parsed.success).toBe(true);
  });

  it('rejects a lookalike Amazon page url', () => {
    const parsed = SessionCollectPayloadSchema.safeParse({
      sessionId: SESSION_ID,
      platform: 'amazon',
      pageUrl: 'https://www.amazon.com.evil.com/s?k=ceramic+mug',
      batchIndex: 0,
      records: [
        {
          platform: 'amazon',
          externalId: 'B0DCGLKZCQ',
          title: 'Ceramic mug',
          url: 'https://www.amazon.com/dp/B0DCGLKZCQ',
        },
      ],
      extractedAt: '2026-12-11T00:00:00.000Z',
      warnings: [],
      completeness: 1,
      done: false,
    });
    expect(parsed.success).toBe(false);
  });

  it('rejects a non-session id, a foreign page url and an oversized batch', () => {
    const base = {
      sessionId: SESSION_ID,
      platform: 'etsy',
      pageUrl: 'https://www.etsy.com/search?q=mug',
      batchIndex: 0,
      extractedAt: '2026-12-11T00:00:00.000Z',
      warnings: [],
      completeness: 1,
      done: false,
    };
    expect(
      SessionCollectPayloadSchema.safeParse({ ...base, sessionId: 'quick:1', records: [record] })
        .success,
    ).toBe(false);
    expect(
      SessionCollectPayloadSchema.safeParse({
        ...base,
        pageUrl: 'https://example.com/search?q=mug',
        records: [record],
      }).success,
    ).toBe(false);
    expect(
      SessionCollectPayloadSchema.safeParse({
        ...base,
        records: Array.from({ length: 101 }, () => record),
      }).success,
    ).toBe(false);
  });
});

describe('SessionCollectAckPayloadSchema', () => {
  it('accepts an ack with a stable session id and defaults retryable', () => {
    const parsed = SessionCollectAckPayloadSchema.safeParse({
      sessionId: SESSION_ID,
      batchIndex: 0,
      status: 'accepted',
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.retryable).toBe(false);
  });

  it('rejects an ack for a non-session id', () => {
    expect(
      SessionCollectAckPayloadSchema.safeParse({
        sessionId: 'nope',
        batchIndex: 0,
        status: 'rejected',
      }).success,
    ).toBe(false);
  });
});
