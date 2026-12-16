import { describe, expect, it } from 'vitest';

import { ChannelPairedSchema, ChannelReadySchema } from './channel.ts';
import { CollectMessageTypeSchema } from './collect.ts';
import {
  QUICK_CAPTURE_REQUEST_ENVELOPE_TYPE,
  QuickCaptureRequestSchema,
  QuickCollectAckPayloadSchema,
  QuickCollectPayloadSchema,
  QuickRecordSchema,
  validateQuickCollectConsistency,
} from './quick.ts';

export const QUICK_ID = 'quick:9f4c1a2b-3d4e-4f50-8a9b-0c1d2e3f4a5b';
export const EXTRACTED_AT = '2026-12-09T00:00:00.000Z';

export function record(overrides: Record<string, unknown> = {}) {
  return {
    platform: 'etsy',
    externalId: '123',
    title: 'Wall art',
    url: 'https://www.etsy.com/listing/123',
    price: { amount: 24, currency: 'USD' },
    images: ['https://i.etsystatic.com/1.jpg'],
    ...overrides,
  };
}

export function payload(overrides: Record<string, unknown> = {}) {
  return {
    quickId: QUICK_ID,
    platform: 'etsy',
    action: 'listing_detail',
    targetKind: 'listing',
    url: 'https://www.etsy.com/listing/123',
    pageUrl: 'https://www.etsy.com/listing/123',
    records: [record()],
    extractedAt: EXTRACTED_AT,
    warnings: [],
    completeness: 0.9,
    ...overrides,
  };
}

describe('QuickCaptureRequestSchema', () => {
  const request = (overrides: Record<string, unknown> = {}) => ({
    quickId: QUICK_ID,
    platform: 'etsy',
    url: 'https://www.etsy.com/listing/123',
    pageUrl: 'https://www.etsy.com/listing/123',
    targetKind: 'listing',
    ...overrides,
  });

  it('accepts a minimal request and an optional title', () => {
    expect(QuickCaptureRequestSchema.safeParse(request()).success).toBe(true);
    expect(
      QuickCaptureRequestSchema.parse(request({ title: 'Wall art', targetKind: 'card' })),
    ).toMatchObject({ quickId: QUICK_ID, targetKind: 'card', title: 'Wall art' });
    expect(QUICK_CAPTURE_REQUEST_ENVELOPE_TYPE).toBe('collect.quick.request');
  });

  it('rejects a bad id, title, platform, listing URL and page URL', () => {
    expect(QuickCaptureRequestSchema.safeParse(request({ quickId: 'task-1' })).success).toBe(false);
    expect(QuickCaptureRequestSchema.safeParse(request({ title: 'x'.repeat(501) })).success).toBe(
      false,
    );
    expect(QuickCaptureRequestSchema.safeParse(request({ platform: 'walmart' })).success).toBe(
      false,
    );
    expect(
      QuickCaptureRequestSchema.safeParse(request({ url: 'https://www.etsy.com/search?q=x' }))
        .success,
    ).toBe(false);
    expect(
      QuickCaptureRequestSchema.safeParse(request({ pageUrl: 'https://example.com/listing/1' }))
        .success,
    ).toBe(false);
    expect(QuickCaptureRequestSchema.safeParse(request({ targetKind: 'search' })).success).toBe(
      false,
    );
  });
});

describe('QuickCollectPayloadSchema', () => {
  it('accepts a detail payload', () => {
    expect(QuickCollectPayloadSchema.safeParse(payload()).success).toBe(true);
  });

  it('accepts an Amazon detail payload and canonicalizes the ASIN', () => {
    const parsed = QuickCollectPayloadSchema.parse(
      payload({
        platform: 'amazon',
        url: 'https://www.amazon.com/dp/B0DCGLKZCQ',
        pageUrl: 'https://www.amazon.com/dp/B0DCGLKZCQ',
        records: [
          record({
            platform: 'amazon',
            externalId: 'B0DCGLKZCQ',
            title: 'Ceramic mug',
            url: 'https://www.amazon.com/dp/B0DCGLKZCQ',
            images: ['https://m.media-amazon.com/images/I/mug.jpg'],
          }),
        ],
      }),
    );

    expect(validateQuickCollectConsistency(parsed)).toEqual({ ok: true });
  });

  it('requires exactly one record', () => {
    expect(QuickCollectPayloadSchema.safeParse(payload({ records: [] })).success).toBe(false);
    expect(
      QuickCollectPayloadSchema.safeParse(payload({ records: [record(), record()] })).success,
    ).toBe(false);
  });

  it('rejects a bad quick id and a foreign URL', () => {
    expect(QuickCollectPayloadSchema.safeParse(payload({ quickId: 'task-1' })).success).toBe(false);
    expect(
      QuickCollectPayloadSchema.safeParse(payload({ url: 'https://example.com/listing/1' }))
        .success,
    ).toBe(false);
  });

  it('accepts all supported price shapes and rejects null', () => {
    for (const price of [24, '24.00', { amount: 24, currency: 'USD' }]) {
      expect(
        QuickCollectPayloadSchema.safeParse(payload({ records: [record({ price })] })).success,
      ).toBe(true);
    }
    expect(
      QuickCollectPayloadSchema.safeParse(payload({ records: [record({ price: null })] })).success,
    ).toBe(false);
  });

  it('rejects non-finite numeric prices', () => {
    for (const price of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(
        QuickCollectPayloadSchema.safeParse(payload({ records: [record({ price })] })).success,
      ).toBe(false);
    }
    expect(
      QuickCollectPayloadSchema.safeParse(
        payload({
          records: [record({ price: { amount: Number.POSITIVE_INFINITY, currency: 'USD' } })],
        }),
      ).success,
    ).toBe(false);
  });

  it('rejects dangerous attribute keys at any depth', () => {
    const attributes = JSON.parse('{"nested":{"__proto__":{"polluted":true}}}');
    expect(
      QuickCollectPayloadSchema.safeParse(payload({ records: [record({ attributes })] })).success,
    ).toBe(false);
  });

  it('strips unknown top-level record keys and top-level __proto__', () => {
    const parsed = QuickCollectPayloadSchema.parse(
      payload({ records: [record({ injected: { polluted: true } })] }),
    );
    expect(parsed.records[0]).not.toHaveProperty('injected');

    // JSON.parse keeps `__proto__` as an own enumerable key; stripping must not
    // carry it (or any other unknown key) onto the parsed record.
    const dangerous = JSON.parse('{"__proto__":{"polluted":true},"unknownField":1}');
    const safe = QuickRecordSchema.parse(record(dangerous));
    expect(Object.hasOwn(safe, '__proto__')).toBe(false);
    expect(Object.hasOwn(safe, 'unknownField')).toBe(false);
    expect(Object.getPrototypeOf(safe)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('validateQuickCollectConsistency', () => {
  it('accepts a matching payload', () => {
    const parsed = QuickCollectPayloadSchema.parse(payload());
    expect(validateQuickCollectConsistency(parsed)).toEqual({ ok: true });
  });

  it.each([
    [{ platform: 'temu' }, 'platform'],
    [{ records: [record({ url: 'https://www.etsy.com/listing/999' })] }, 'record URL'],
    [{ records: [record({ externalId: '999' })] }, 'external id'],
    [{ targetKind: 'card', action: 'listing_detail' }, 'targetKind'],
    [{ records: [record({ platform: 'temu' })] }, 'record platform'],
  ])('rejects %o', (overrides, hint) => {
    const parsed = QuickCollectPayloadSchema.parse(payload(overrides));
    const result = validateQuickCollectConsistency(parsed);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message.toLowerCase()).toContain(hint.toLowerCase());
    }
  });

  it('rejects a record URL on a different platform even when the ids match', () => {
    const parsed = QuickCollectPayloadSchema.parse(
      payload({ records: [record({ url: 'https://www.temu.com/goods.html?goods_id=123' })] }),
    );
    const result = validateQuickCollectConsistency(parsed);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const message = result.message.toLowerCase();
      expect(message).toContain('platform');
      expect(message).not.toContain('external id');
    }
  });
});

describe('ack and channel features', () => {
  it('parses an ack with a retryable flag', () => {
    expect(
      QuickCollectAckPayloadSchema.parse({
        quickId: QUICK_ID,
        status: 'rejected',
        retryable: true,
        errorCode: 'RATE_LIMITED',
      }),
    ).toMatchObject({ retryable: true });
  });

  it('advertises features on ready and paired frames', () => {
    expect(
      ChannelReadySchema.parse({
        type: 'channel.ready',
        protocolVersion: 1,
        features: ['collect.quick'],
      }).features,
    ).toEqual(['collect.quick']);
    expect(
      ChannelPairedSchema.parse({
        type: 'channel.paired',
        protocolVersion: 1,
        token: 'a'.repeat(64),
        features: ['collect.quick'],
      }).features,
    ).toEqual(['collect.quick']);
  });

  it('registers the new message types', () => {
    expect(CollectMessageTypeSchema.parse('collect.quick')).toBe('collect.quick');
    expect(CollectMessageTypeSchema.parse('collect.quick.ack')).toBe('collect.quick.ack');
  });
});
