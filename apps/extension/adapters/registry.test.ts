import { describe, expect, it } from 'vitest';

import type { PageType, PlatformAdapter } from '@product-scout/contracts';
import { AdapterRegistry } from '../src/runtime/page/registry.ts';
import { EtsyAdapter } from '../src/platforms/etsy/adapter.ts';

const DETECTED_AT = '2026-12-07T00:00:00.000Z';

/** Minimal adapter that recognizes one hostname as a search page. */
function adapterFor(platform: string, recognizedHost: string): PlatformAdapter {
  return {
    platform,
    detectPage(url: string, _document: Document) {
      let pageType: PageType = 'unknown';
      try {
        if (new URL(url).hostname === recognizedHost) {
          pageType = 'search';
        }
      } catch {
        pageType = 'unknown';
      }

      return { platform, url, pageType, detectedAt: DETECTED_AT };
    },
    async extractSearchResults(_document: Document) {
      return {
        data: [],
        sourceUrl: '',
        extractedAt: DETECTED_AT,
        completeness: 0,
        warnings: [],
      };
    },
    async extractListingDetail(_document: Document) {
      return {
        data: [],
        sourceUrl: '',
        extractedAt: DETECTED_AT,
        completeness: 0,
        warnings: [],
      };
    },
  };
}

describe('AdapterRegistry', () => {
  it('resolves etsy URLs to the Etsy adapter', () => {
    const registry = new AdapterRegistry();
    registry.register(new EtsyAdapter());
    const adapter = registry.resolve('https://www.etsy.com/search?q=art', document);
    expect(adapter?.platform).toBe('etsy');
  });

  it('returns undefined for unsupported platforms', () => {
    const registry = new AdapterRegistry();
    expect(registry.resolve('https://www.walmart.com/ip/1', document)).toBeUndefined();
  });

  it('detects the page type together with the adapter', () => {
    const registry = new AdapterRegistry();
    registry.register(new EtsyAdapter());

    expect(registry.detect('https://www.etsy.com/listing/123/mug', document)).toMatchObject({
      adapter: { platform: 'etsy' },
      page: { platform: 'etsy', pageType: 'listing' },
    });
  });

  it('keeps insertion order and replaces registrations in place', () => {
    const registry = new AdapterRegistry();
    const zeta = adapterFor('zeta', 'zeta.test');
    const alpha = adapterFor('alpha', 'alpha.test');
    const beta = adapterFor('beta', 'beta.test');

    registry.register(zeta);
    registry.register(alpha);
    registry.register(beta);
    expect(registry.list().map((adapter) => adapter.platform)).toEqual(['zeta', 'alpha', 'beta']);

    const replacement = adapterFor('zeta', 'other.test');
    registry.register(replacement);
    expect(registry.list().map((adapter) => adapter.platform)).toEqual(['zeta', 'alpha', 'beta']);
    expect(registry.get('zeta')).toBe(replacement);
  });

  it('resolves overlapping adapters in registration order', () => {
    const registry = new AdapterRegistry();
    const first = adapterFor('first', 'shop.test');
    const second = adapterFor('second', 'shop.test');
    registry.register(first);
    registry.register(second);

    expect(registry.resolve('https://shop.test/search', document)).toBe(first);
  });

  it('requires a registered adapter by platform name', () => {
    const registry = new AdapterRegistry();
    registry.register(new EtsyAdapter());

    expect(registry.require('etsy').platform).toBe('etsy');
    expect(() => registry.require('amazon')).toThrow(/No adapter registered/);
  });
});
