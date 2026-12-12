import { describe, expect, it } from 'vitest';

import { COLLECT_PLATFORMS, buildSearchUrl } from './platforms.ts';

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
});
