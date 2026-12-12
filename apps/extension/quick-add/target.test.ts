import { describe, expect, it } from 'vitest';

import { resolveQuickTarget } from './target.ts';

const NOW = 1_000_000;
const CARD = 'https://www.etsy.com/listing/123/wall-art?ref=share';
const AMAZON = 'https://www.amazon.com/NOVA-CERAMICS-Coffee-Tumbler/dp/B0DCGLKZCQ/ref=sr_1_1';

describe('resolveQuickTarget', () => {
  it('prefers a valid link URL', () => {
    expect(
      resolveQuickTarget({
        linkUrl: CARD,
        documentUrl: 'https://www.etsy.com/search?q=x',
        now: NOW,
      }),
    ).toEqual({ platform: 'etsy', url: 'https://www.etsy.com/listing/123', externalId: '123' });
  });

  it('canonicalizes Amazon product URLs and uppercases the ASIN', () => {
    expect(resolveQuickTarget({ linkUrl: AMAZON, documentUrl: AMAZON, now: NOW })).toEqual({
      platform: 'amazon',
      url: 'https://www.amazon.com/dp/B0DCGLKZCQ',
      externalId: 'B0DCGLKZCQ',
    });
    expect(
      resolveQuickTarget({
        linkUrl: 'https://www.amazon.com/gp/product/b0dcglkzcq?th=1',
        documentUrl: 'https://www.amazon.com/s?k=mug',
        now: NOW,
      }),
    ).toMatchObject({ platform: 'amazon', externalId: 'B0DCGLKZCQ' });
    expect(
      resolveQuickTarget({
        linkUrl: 'https://www.amazon.com/-/zh/gp/aw/d/B0DCGLKZCQ',
        documentUrl: 'https://www.amazon.com/s?k=mug',
        now: NOW,
      }),
    ).toMatchObject({ platform: 'amazon', externalId: 'B0DCGLKZCQ' });
  });

  it('does not treat an Amazon search page as a quick target', () => {
    expect(
      resolveQuickTarget({
        linkUrl: 'https://www.amazon.com/s?k=ceramic+mug',
        documentUrl: 'https://www.amazon.com/s?k=ceramic+mug',
        now: NOW,
      }),
    ).toBeUndefined();
  });

  it('falls back to a fresh cached target', () => {
    expect(
      resolveQuickTarget({
        linkUrl: 'https://www.etsy.com/shop/foo',
        cached: { url: CARD, capturedAt: NOW - 1_000 },
        documentUrl: 'https://www.etsy.com/search?q=x',
        now: NOW,
      }),
    ).toMatchObject({ externalId: '123' });
  });

  it('honours the freshness window and the maxAgeMs override', () => {
    const stale = { url: CARD, capturedAt: NOW - 60_001 };
    expect(
      resolveQuickTarget({
        cached: stale,
        documentUrl: 'https://www.etsy.com/search?q=x',
        now: NOW,
      }),
    ).toBeUndefined();
    expect(
      resolveQuickTarget({
        cached: stale,
        documentUrl: 'https://www.etsy.com/search?q=x',
        now: NOW,
        maxAgeMs: 120_000,
      }),
    ).toMatchObject({ externalId: '123' });
  });

  it('falls back to the document when it is a listing page', () => {
    expect(resolveQuickTarget({ documentUrl: CARD, now: NOW })).toMatchObject({
      externalId: '123',
    });
  });

  it.each([
    [
      {
        linkUrl: 'https://www.etsy.com/shop/foo',
        documentUrl: 'https://www.etsy.com/search?q=x',
        now: NOW,
      },
      undefined,
    ],
    [
      {
        cached: { url: CARD, capturedAt: NOW - 120_000 },
        documentUrl: 'https://www.etsy.com/search?q=x',
        now: NOW,
      },
      undefined,
    ],
    [
      { linkUrl: 'javascript:alert(1)', documentUrl: 'https://www.etsy.com/search?q=x', now: NOW },
      undefined,
    ],
  ])('returns undefined for %o', (input, expected) => {
    expect(resolveQuickTarget(input)).toEqual(expected);
  });
});
