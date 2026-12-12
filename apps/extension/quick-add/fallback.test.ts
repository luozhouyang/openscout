import { QuickCollectPayloadSchema } from '@product-scout/contracts';
import { describe, expect, it } from 'vitest';

import { buildFallbackQuickRecord, QUICK_FALLBACK_WARNING } from './fallback.ts';

const URL = 'https://www.etsy.com/listing/1206372009/bee-gardening-gloves-hand-screen-printed';

describe('buildFallbackQuickRecord', () => {
  it('prefers a real title and strips the marketplace suffix', () => {
    const { record } = buildFallbackQuickRecord({
      platform: 'etsy',
      externalId: '1206372009',
      url: URL,
      candidates: [
        { title: 'Bee Gardening Gloves — Etsy' },
        { title: 'document title should lose' },
      ],
    });

    expect(record).toEqual({
      platform: 'etsy',
      externalId: '1206372009',
      url: 'https://www.etsy.com/listing/1206372009',
      title: 'Bee Gardening Gloves',
    });
  });

  it('ignores generic app or challenge titles and derives one from the URL slug', () => {
    const { record } = buildFallbackQuickRecord({
      platform: 'etsy',
      externalId: '1206372009',
      url: URL,
      candidates: [{ title: 'etsy.com' }, { title: 'Access denied' }],
    });

    expect(record.title).toBe('Bee gardening gloves hand screen printed');
  });

  it('falls back to the external id when the URL has no slug', () => {
    const { record } = buildFallbackQuickRecord({
      platform: 'temu',
      externalId: '601099abc',
      url: 'https://www.temu.com/goods.html?goods_id=601099abc',
      candidates: [{ title: 'temu.com' }],
    });

    expect(record.title).toBe('Listing 601099abc');
    expect(record.url).toBe('https://www.temu.com/goods.html?goods_id=601099abc');
  });

  it('keeps only https images', () => {
    const first = buildFallbackQuickRecord({
      platform: 'etsy',
      externalId: '1206372009',
      url: URL,
      candidates: [{ imageUrl: 'data:image/png;base64,AAAA' }],
    });
    const second = buildFallbackQuickRecord({
      platform: 'etsy',
      externalId: '1206372009',
      url: URL,
      candidates: [{ imageUrl: 'https://i.etsystatic.com/1.jpg' }],
    });

    expect(first.record.images).toBeUndefined();
    expect(second.record.images).toEqual(['https://i.etsystatic.com/1.jpg']);
  });

  it('produces a record the quick collect schema accepts', () => {
    const { record, warning } = buildFallbackQuickRecord({
      platform: 'etsy',
      externalId: '1206372009',
      url: URL,
      candidates: [{ title: 'Bee Gardening Gloves' }],
    });

    const payload = QuickCollectPayloadSchema.parse({
      quickId: 'quick:9f4c1a2b-3d4e-4f50-8a9b-0c1d2e3f4a5b',
      platform: 'etsy',
      action: 'listing_detail',
      targetKind: 'listing',
      url: record.url,
      pageUrl:
        'https://www.etsy.com/sg-en/listing/1206372009/bee-gardening-gloves-hand-screen-printed',
      records: [record],
      extractedAt: '2026-12-11T08:00:00.000Z',
      warnings: [warning],
      completeness: 0.25,
    });

    expect(payload.records[0]?.title).toBe('Bee Gardening Gloves');
    expect(payload.warnings).toEqual([QUICK_FALLBACK_WARNING]);
  });

  it('cleans Amazon document titles and keeps real product subtitles', () => {
    const documentTitle = buildFallbackQuickRecord({
      platform: 'amazon',
      externalId: 'B0DCGLKZCQ',
      url: 'https://www.amazon.com/dp/B0DCGLKZCQ',
      candidates: [
        {
          title: 'Amazon.com | NOVA CERAMICS Coffee Tumbler – Travel Mug: Coffee Cups & Mugs',
        },
      ],
    });
    expect(documentTitle.record).toEqual({
      platform: 'amazon',
      externalId: 'B0DCGLKZCQ',
      url: 'https://www.amazon.com/dp/B0DCGLKZCQ',
      title: 'NOVA CERAMICS Coffee Tumbler – Travel Mug',
    });

    const productTitle = buildFallbackQuickRecord({
      platform: 'amazon',
      externalId: 'B0DCGLKZCQ',
      url: 'https://www.amazon.com/dp/B0DCGLKZCQ',
      candidates: [
        {
          title: 'NOVA CERAMICS Coffee Tumbler – Travel Mug - Gift Set: Monsoon Edition',
        },
      ],
    });
    expect(productTitle.record.title).toBe(
      'NOVA CERAMICS Coffee Tumbler – Travel Mug - Gift Set: Monsoon Edition',
    );
  });

  it('derives an Amazon title from the slug before /dp/', () => {
    const { record } = buildFallbackQuickRecord({
      platform: 'amazon',
      externalId: 'B0DCGLKZCQ',
      url: 'https://www.amazon.com/dp/B0DCGLKZCQ',
      candidates: [{ title: 'Amazon.com' }, { title: 'Robot Check' }],
    });
    expect(record.title).toBe('Listing B0DCGLKZCQ');

    const slugged = buildFallbackQuickRecord({
      platform: 'amazon',
      externalId: 'B0DCGLKZCQ',
      url: 'https://www.amazon.com/NOVA-CERAMICS-Coffee-Tumbler/dp/B0DCGLKZCQ',
      candidates: [{ title: 'amazon.com' }],
    });
    expect(slugged.record.title).toBe('NOVA CERAMICS Coffee Tumbler');
  });

  it('produces an Amazon record the quick collect schema accepts', () => {
    const { record, warning } = buildFallbackQuickRecord({
      platform: 'amazon',
      externalId: 'B0DCGLKZCQ',
      url: 'https://www.amazon.com/dp/B0DCGLKZCQ',
      candidates: [{ title: 'Amazon.com | Ceramic Mug: Home & Kitchen' }],
    });

    const payload = QuickCollectPayloadSchema.parse({
      quickId: 'quick:9f4c1a2b-3d4e-4f50-8a9b-0c1d2e3f4a5b',
      platform: 'amazon',
      action: 'listing_detail',
      targetKind: 'listing',
      url: record.url,
      pageUrl: 'https://www.amazon.com/dp/B0DCGLKZCQ',
      records: [record],
      extractedAt: '2026-12-12T08:00:00.000Z',
      warnings: [warning],
      completeness: 0.25,
    });

    expect(payload.records[0]?.title).toBe('Ceramic Mug');
    expect(payload.warnings).toEqual([QUICK_FALLBACK_WARNING]);
  });

  it('rejects a non-listing URL instead of inventing an identity', () => {
    expect(() =>
      buildFallbackQuickRecord({
        platform: 'etsy',
        externalId: '1206372009',
        url: 'https://www.etsy.com/sg-en/r/curated/fresh-garden-finds',
        candidates: [{ title: 'Bee Gardening Gloves' }],
      }),
    ).toThrow(/canonical marketplace listing URL/);
  });
});
