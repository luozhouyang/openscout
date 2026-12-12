import { describe, expect, it } from 'vitest';

import { ListingUrlSchema, MarketplaceUrlSchema, parseMarketplaceListing } from './quick.ts';

describe('parseMarketplaceListing', () => {
  it.each([
    [
      'https://www.etsy.com/listing/123/wall-art?ref=share',
      { platform: 'etsy', externalId: '123', canonicalUrl: 'https://www.etsy.com/listing/123' },
    ],
    [
      'https://www.etsy.com/uk/listing/456/wall-art',
      { platform: 'etsy', externalId: '456', canonicalUrl: 'https://www.etsy.com/listing/456' },
    ],
    [
      'https://www.temu.com/goods.html?goods_id=abc-1',
      {
        platform: 'temu',
        externalId: 'abc-1',
        canonicalUrl: 'https://www.temu.com/goods.html?goods_id=abc-1',
      },
    ],
    [
      'https://m.temu.com/goods/xyz_2.html?ref=share',
      {
        platform: 'temu',
        externalId: 'xyz_2',
        canonicalUrl: 'https://www.temu.com/goods.html?goods_id=xyz_2',
      },
    ],
    [
      'https://www.temu.com/abc-9-g-987.html',
      {
        platform: 'temu',
        externalId: '987',
        canonicalUrl: 'https://www.temu.com/goods.html?goods_id=987',
      },
    ],
    [
      'https://www.amazon.com/dp/B0DCGLKZCQ',
      {
        platform: 'amazon',
        externalId: 'B0DCGLKZCQ',
        canonicalUrl: 'https://www.amazon.com/dp/B0DCGLKZCQ',
      },
    ],
    [
      'https://www.amazon.com/Ceramic-Mug-12oz/dp/B0DCGLKZCQ/ref=sr_1_1?keywords=mug',
      {
        platform: 'amazon',
        externalId: 'B0DCGLKZCQ',
        canonicalUrl: 'https://www.amazon.com/dp/B0DCGLKZCQ',
      },
    ],
    [
      'https://amazon.com/gp/product/B0DCGLKZCQ/ref=ppx_yo_dt_b_asin_title_o00_s00',
      {
        platform: 'amazon',
        externalId: 'B0DCGLKZCQ',
        canonicalUrl: 'https://www.amazon.com/dp/B0DCGLKZCQ',
      },
    ],
    [
      'https://www.amazon.com/gp/aw/d/B0DCGLKZCQ?ref=share',
      {
        platform: 'amazon',
        externalId: 'B0DCGLKZCQ',
        canonicalUrl: 'https://www.amazon.com/dp/B0DCGLKZCQ',
      },
    ],
    [
      'https://www.amazon.com/-/zh/dp/b0dcglkzcq',
      {
        platform: 'amazon',
        externalId: 'B0DCGLKZCQ',
        canonicalUrl: 'https://www.amazon.com/dp/B0DCGLKZCQ',
      },
    ],
  ])('parses %s', (raw, expected) => {
    expect(parseMarketplaceListing(raw)).toEqual(expected);
  });

  it.each([
    'javascript:alert(1)',
    'data:text/html,hello',
    'http://www.etsy.com/listing/1',
    'https://www.etsy.com.evil.com/listing/1',
    'https://www.etsy.com./listing/1',
    'https://user:x@www.etsy.com/listing/1',
    'https://www.etsy.com/search?q=wall+art',
    'https://example.com/listing/1',
    'https://www.amazon.com/s?k=mug',
    'https://www.amazon.com/product-reviews/B0DCGLKZCQ',
    'https://www.amazon.com/dp/B0DCGLKZC',
    'https://www.amazon.com/dp/B0DCGLKZCQQ',
    'https://www.amazon.com.evil.com/dp/B0DCGLKZCQ',
    'https://www.amazon.com.example.net/dp/B0DCGLKZCQ',
    'https://smile.amazon.com/dp/B0DCGLKZCQ',
    'https://www.amazon.co.jp/dp/B0DCGLKZCQ',
    'https://www.amazon.com./dp/B0DCGLKZCQ',
    'https://user@www.amazon.com/dp/B0DCGLKZCQ',
  ])('rejects %s', (raw) => {
    expect(parseMarketplaceListing(raw)).toBeUndefined();
  });
});

describe('URL schemas', () => {
  it('accepts marketplace hosts and rejects lookalikes', () => {
    expect(MarketplaceUrlSchema.safeParse('https://www.etsy.com/listing/1').success).toBe(true);
    expect(MarketplaceUrlSchema.safeParse('https://www.etsy.com.evil.com/listing/1').success).toBe(
      false,
    );
    expect(MarketplaceUrlSchema.safeParse('javascript:alert(1)').success).toBe(false);
    expect(MarketplaceUrlSchema.safeParse('https://www.amazon.com/s?k=mug').success).toBe(true);
    expect(MarketplaceUrlSchema.safeParse('https://amazon.com/dp/B0DCGLKZCQ').success).toBe(true);
    expect(MarketplaceUrlSchema.safeParse('https://www.amazon.com.example.net/dp/1').success).toBe(
      false,
    );
    expect(MarketplaceUrlSchema.safeParse('https://smile.amazon.com/dp/B0DCGLKZCQ').success).toBe(
      false,
    );
  });

  it('requires a listing shape for ListingUrlSchema', () => {
    expect(ListingUrlSchema.safeParse('https://www.etsy.com/listing/1').success).toBe(true);
    expect(ListingUrlSchema.safeParse('https://www.etsy.com/search?q=x').success).toBe(false);
    expect(ListingUrlSchema.safeParse('https://www.temu.com/goods.html?goods_id=1').success).toBe(
      true,
    );
    expect(ListingUrlSchema.safeParse('https://www.amazon.com/dp/B0DCGLKZCQ').success).toBe(true);
    expect(ListingUrlSchema.safeParse('https://www.amazon.com/gp/product/B0DCGLKZCQ').success).toBe(
      true,
    );
    expect(ListingUrlSchema.safeParse('https://www.amazon.com/s?k=mug').success).toBe(false);
    expect(
      ListingUrlSchema.safeParse('https://www.amazon.com/product-reviews/B0DCGLKZCQ').success,
    ).toBe(false);
  });
});
