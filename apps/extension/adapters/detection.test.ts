import { describe, expect, it } from 'vitest';

import { detectAmazonPageType } from '../src/platforms/amazon/adapter.ts';
import { adapterRegistry } from '../src/runtime/page/registry.ts';
import { detectEtsyPageType } from '../src/platforms/etsy/adapter.ts';
import { detectTemuPageType } from '../src/platforms/temu/adapter.ts';

describe('adapter page detection', () => {
  it('classifies Etsy pages and ignores lookalike hosts', () => {
    expect(detectEtsyPageType('https://www.etsy.com/search?q=mug')).toBe('search');
    expect(detectEtsyPageType('https://www.etsy.com/listing/123/mug')).toBe('listing');
    expect(detectEtsyPageType('https://www.etsy.com/shop/SomeShop')).toBe('seller');
    expect(detectEtsyPageType('https://www.etsy.com/listing/123/mug/reviews')).toBe('reviews');
    expect(detectEtsyPageType('https://etsy.com/listing/123/mug')).toBe('unknown');
    expect(detectEtsyPageType('https://evil-etsy.com/search')).toBe('unknown');
  });

  it('classifies Temu pages and rejects suffix lookalikes', () => {
    expect(detectTemuPageType('https://www.temu.com/search_result.html?search_key=mug')).toBe(
      'search',
    );
    expect(detectTemuPageType('https://www.temu.com/goods/123.html')).toBe('listing');
    expect(detectTemuPageType('https://www.temu.com/store/123.html')).toBe('seller');
    expect(detectTemuPageType('https://www.temu.com/mall.html?mall_id=123')).toBe('seller');
    expect(detectTemuPageType('https://www.temu.com/sg/test-store-m-123.html')).toBe('seller');
    expect(detectTemuPageType('https://www.temu.com/reviews/123.html')).toBe('reviews');
    expect(detectTemuPageType('https://eviltemu.com/goods/1.html')).toBe('unknown');
    expect(detectTemuPageType('https://not-temu.com/search')).toBe('unknown');
  });

  it('classifies Amazon search, product and review paths and rejects unknown pages', () => {
    expect(detectAmazonPageType('https://www.amazon.com/s?k=ceramic+mug')).toBe('search');
    expect(detectAmazonPageType('https://www.amazon.com/-/zh/s?k=ceramic+mug')).toBe('search');
    expect(detectAmazonPageType('https://www.amazon.com/s?k=ceramic+mug&page=2')).toBe('search');
    expect(detectAmazonPageType('https://www.amazon.com/dp/B0DCGLKZCQ')).toBe('listing');
    expect(detectAmazonPageType('https://amazon.com/dp/B0DCGLKZCQ?th=1')).toBe('listing');
    expect(detectAmazonPageType('https://www.amazon.com/gp/product/B0DCGLKZCQ')).toBe('listing');
    expect(detectAmazonPageType('https://www.amazon.com/gp/aw/d/B0DCGLKZCQ')).toBe('listing');
    expect(
      detectAmazonPageType(
        'https://www.amazon.com/NOVA-CERAMICS-Coffee-Tumbler/dp/B0DCGLKZCQ/ref=sr_1_1',
      ),
    ).toBe('listing');
    expect(detectAmazonPageType('https://www.amazon.com/-/zh/dp/B0DCGLKZCQ')).toBe('listing');
    expect(detectAmazonPageType('https://www.amazon.com/product-reviews/B0DCGLKZCQ')).toBe(
      'reviews',
    );
    expect(detectAmazonPageType('https://www.amazon.com/gp/customer-reviews/R123')).toBe('reviews');
    expect(detectAmazonPageType('https://www.amazon.com/customer-reviews')).toBe('reviews');
    expect(detectAmazonPageType('https://www.amazon.com/sp?seller=A298HLTSQGKDEB')).toBe('seller');
    expect(detectAmazonPageType('https://www.amazon.com/stores/NOVA/page/1')).toBe('seller');
    expect(detectAmazonPageType('https://www.amazon.com/seller/A298HLTSQGKDEB')).toBe('seller');
    expect(detectAmazonPageType('https://www.amazon.co.jp/dp/B0DCGLKZCQ')).toBe('unknown');
    expect(detectAmazonPageType('https://www.amazon.com.example.net/dp/B0DCGLKZCQ')).toBe(
      'unknown',
    );
    expect(detectAmazonPageType('https://www.amazon.com/')).toBe('unknown');
  });

  it('registers all three built-in adapters', () => {
    expect(adapterRegistry.get('etsy')?.platform).toBe('etsy');
    expect(adapterRegistry.get('temu')?.platform).toBe('temu');
    expect(adapterRegistry.get('amazon')?.platform).toBe('amazon');
    expect(adapterRegistry.list()).toHaveLength(3);
  });
});
