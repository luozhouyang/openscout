import { describe, expect, it } from 'vitest';

import { COLLECT_PLATFORMS, buildSearchUrl, platformForCollectUrl } from './platforms.ts';

describe('platform catalog', () => {
  it('lists the supported platforms', () => {
    expect(COLLECT_PLATFORMS).toEqual(['etsy', 'temu', 'amazon']);
  });

  it('builds encoded search URLs', () => {
    expect(buildSearchUrl('etsy', 'handmade mug')).toBe(
      'https://www.etsy.com/search?q=handmade%20mug',
    );
    expect(buildSearchUrl('temu', 'handmade mug')).toBe(
      'https://www.temu.com/search_result.html?search_key=handmade%20mug',
    );
    expect(buildSearchUrl('amazon', 'handmade mug')).toBe(
      'https://www.amazon.com/s?k=handmade%20mug',
    );
  });

  it('trims the query before encoding it', () => {
    expect(buildSearchUrl('etsy', '  ceramic vase  ')).toBe(
      'https://www.etsy.com/search?q=ceramic%20vase',
    );
  });

  it('rejects unknown platforms at runtime', () => {
    expect(() => buildSearchUrl('walmart' as never, 'mug')).toThrow(
      /Unsupported collection platform/,
    );
  });

  it('maps a listing URL to its platform', () => {
    expect(platformForCollectUrl('https://www.etsy.com/listing/1')).toBe('etsy');
    expect(platformForCollectUrl('https://etsy.com/listing/1')).toBe('etsy');
    expect(platformForCollectUrl('https://www.temu.com/goods.html?goods_id=1')).toBe('temu');
    expect(platformForCollectUrl('https://temu.com/goods.html?goods_id=1')).toBe('temu');
    expect(platformForCollectUrl('https://amazon.com/dp/B000000000')).toBe('amazon');
    expect(platformForCollectUrl('https://www.amazon.com/dp/B000000000')).toBe('amazon');
    expect(platformForCollectUrl('https://smile.amazon.com/dp/B000000000')).toBe('amazon');
    expect(platformForCollectUrl('https://amazon.co.uk/dp/B000000000')).toBe('amazon');
    expect(platformForCollectUrl('https://www.amazon.co.uk/dp/B000000000')).toBe('amazon');
    expect(platformForCollectUrl('https://amazon.de/dp/B000000000')).toBe('amazon');
    expect(platformForCollectUrl('https://www.amazon.de/dp/B000000000')).toBe('amazon');
    expect(platformForCollectUrl('https://amazon.fr/dp/B000000000')).toBe('amazon');
  });

  it('returns undefined for unknown or malformed hosts', () => {
    expect(platformForCollectUrl('https://example.com/listing/1')).toBeUndefined();
    expect(platformForCollectUrl('https://walmart.com/ip/1')).toBeUndefined();
    expect(platformForCollectUrl('https://amazon.evil.com/dp/B000000000')).toBeUndefined();
    expect(platformForCollectUrl('https://amazon.com.evil.example/dp/1')).toBeUndefined();
    expect(platformForCollectUrl('not a url')).toBeUndefined();
    expect(platformForCollectUrl('')).toBeUndefined();
  });
});
