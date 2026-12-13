import { describe, expect, it } from 'vitest';

import { buildQuickCollectPayload, selectCardRecord } from './payload.ts';

const CARD = {
  platform: 'etsy',
  externalId: '123',
  title: 'Wall art',
  url: 'https://www.etsy.com/listing/123/wall-art',
  images: [],
};
const OTHER = { ...CARD, externalId: '999', url: 'https://www.etsy.com/listing/999' };

describe('selectCardRecord', () => {
  it('selects by parsed listing id, ignoring slug and query', () => {
    expect(selectCardRecord([OTHER, CARD], '123')).toEqual(CARD);
  });

  it('returns undefined when no card matches', () => {
    expect(selectCardRecord([OTHER], '123')).toBeUndefined();
  });

  it('ignores records without a parseable listing url', () => {
    expect(
      selectCardRecord([null, { url: 'https://example.com/listing/123' }, CARD], '123'),
    ).toEqual(CARD);
  });
});

describe('buildQuickCollectPayload', () => {
  it('builds and validates a detail payload', () => {
    const payload = buildQuickCollectPayload({
      quickId: 'quick:9f4c1a2b-3d4e-4f50-8a9b-0c1d2e3f4a5b',
      target: { platform: 'etsy', url: 'https://www.etsy.com/listing/123', externalId: '123' },
      action: 'listing_detail',
      targetKind: 'listing',
      pageUrl: 'https://www.etsy.com/listing/123?utm_source=share',
      records: [CARD],
      extractedAt: '2026-12-09T00:00:00.000Z',
      warnings: [],
      completeness: 0.9,
      title: 'Wall art',
    });

    expect(payload.records).toHaveLength(1);
    expect(payload.pageUrl).toBe('https://www.etsy.com/listing/123');
  });

  it('fits a real captured listing into the quick contract bounds', () => {
    const images = Array.from(
      { length: 23 },
      (_, index) => `https://i.etsystatic.com/asset/il_794xN.${8100000000 + index}_aa.jpg`,
    );
    const record = {
      platform: 'etsy',
      externalId: '4365102303',
      url: 'https://www.etsy.com/listing/4365102303',
      title: 'x'.repeat(600),
      description: 'x'.repeat(20_500),
      category: 'y'.repeat(250),
      price: 56.8,
      currency: 'SGD',
      images,
      imageUrls: images,
      attributes: {},
    };

    const payload = buildQuickCollectPayload({
      quickId: 'quick:9f4c1a2b-3d4e-4f50-8a9b-0c1d2e3f4a5b',
      target: {
        platform: 'etsy',
        url: 'https://www.etsy.com/listing/4365102303',
        externalId: '4365102303',
      },
      action: 'listing_detail',
      targetKind: 'listing',
      pageUrl:
        'https://www.etsy.com/sg-en/listing/4365102303/handmade-ceramic-sponge-holder-soap-dish',
      records: [record],
      extractedAt: '2026-12-09T00:00:00.000Z',
      warnings: ['w'.repeat(600)],
      completeness: 1,
      title: 't'.repeat(600),
    });

    expect(payload.title).toHaveLength(500);
    expect(payload.records[0].title).toHaveLength(500);
    expect(payload.warnings[0]).toHaveLength(500);
    expect(payload.records[0].images).toHaveLength(20);
    expect(payload.records[0].imageUrls).toEqual(payload.records[0].images);
    expect(payload.records[0].description).toHaveLength(20_000);
    expect(payload.records[0].category).toHaveLength(200);
  });

  it('rejects a card record for a different listing', () => {
    expect(() =>
      buildQuickCollectPayload({
        quickId: 'quick:9f4c1a2b-3d4e-4f50-8a9b-0c1d2e3f4a5b',
        target: { platform: 'etsy', url: 'https://www.etsy.com/listing/123', externalId: '123' },
        action: 'search',
        targetKind: 'card',
        pageUrl: 'https://www.etsy.com/search?q=x',
        records: [OTHER],
        extractedAt: '2026-12-09T00:00:00.000Z',
        warnings: [],
        completeness: 0.5,
      }),
    ).toThrow();
  });
});
