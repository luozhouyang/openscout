import { AppError } from '@product-scout/shared';
import { describe, expect, it } from 'vitest';

import type { PageContext, PageType, PlatformAdapter } from '@product-scout/contracts';
import { adapterRegistry } from '../../../adapters/base/registry';
import type { AdapterRegistry } from '../../../adapters/base/registry';
import {
  isPlatformProbeMessage,
  isPlatformProbeResponse,
  PLATFORM_PROBE_MAX_ITEMS,
  PLATFORM_PROBE_MESSAGE,
  probeCurrentPage,
} from './page-probe.ts';

const ETSY_SEARCH_URL = 'https://www.etsy.com/search?q=mug';
const ETSY_LISTING_URL = 'https://www.etsy.com/listing/123/mug';

function adapter(overrides: Partial<PlatformAdapter> = {}): PlatformAdapter {
  return {
    platform: 'etsy',
    detectPage: (url: string): PageContext => ({
      platform: 'etsy',
      url,
      pageType: 'search',
      detectedAt: '2026-12-12T00:00:00.000Z',
    }),
    extractSearchResults: async () => ({
      data: [],
      sourceUrl: ETSY_SEARCH_URL,
      extractedAt: '2026-12-12T00:00:00.000Z',
      completeness: 0,
      warnings: [],
    }),
    extractListingDetail: async () => ({
      data: [],
      sourceUrl: ETSY_LISTING_URL,
      extractedAt: '2026-12-12T00:00:00.000Z',
      completeness: 0,
      warnings: [],
    }),
    ...overrides,
  };
}

function registry(
  detection: { adapter: PlatformAdapter; page: PageContext } | undefined,
): AdapterRegistry {
  return {
    detect: () => detection,
    list: () => (detection === undefined ? [] : [detection.adapter]),
    get: () => detection?.adapter,
    require: () => {
      if (detection === undefined) throw new Error('no adapter');
      return detection.adapter;
    },
    register: () => undefined,
    unregister: () => undefined,
  } as unknown as AdapterRegistry;
}

function page(pageType: PageType, platform = 'etsy'): PageContext {
  return {
    platform,
    url: ETSY_SEARCH_URL,
    pageType,
    detectedAt: '2026-12-12T00:00:00.000Z',
  };
}

function listing(index: number, withSeller = true) {
  return {
    platform: 'etsy',
    externalId: `listing-${index}`,
    title: `Mug ${index}`,
    description: 'this full record field must never be returned',
    url: `https://www.etsy.com/listing/${index}/mug`,
    price: { amount: 10 + index, currency: 'USD' },
    rating: 4.5,
    reviewCount: 12,
    seller: withSeller ? { externalId: 'shop-1', name: 'Mug Shop' } : undefined,
    images: ['https://i.etsystatic.com/mug.jpg'],
    attributes: {},
    source: {
      sourceUrl: ETSY_SEARCH_URL,
      collectedAt: '2026-12-12T00:00:00.000Z',
      extractionMethod: 'dom-selector',
    },
  };
}

function documentWith(html = '<main></main>'): Document {
  document.body.innerHTML = html;
  return document;
}

describe('probeCurrentPage', () => {
  it('summarizes and caps search results without returning full records', async () => {
    const data = Array.from({ length: 65 }, (_, index) => listing(index, index !== 59));
    const probeAdapter = adapter({
      extractSearchResults: async () => ({
        data,
        sourceUrl: ETSY_SEARCH_URL,
        extractedAt: '2026-12-12T00:00:00.000Z',
        completeness: 0.78,
        warnings: ['search: one card skipped'],
      }),
    });

    const result = await probeCurrentPage({
      registry: registry({ adapter: probeAdapter, page: page('search') }),
      document: documentWith(),
      url: ETSY_SEARCH_URL,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.platform).toBe('etsy');
    expect(result.pageType).toBe('search');
    expect(result.items).toHaveLength(PLATFORM_PROBE_MAX_ITEMS);
    expect(result.items[0]).toEqual({
      id: 'listing-0',
      title: 'Mug 0',
      price: 10,
      currency: 'USD',
      rating: 4.5,
      reviewCount: 12,
      image: true,
      url: 'https://www.etsy.com/listing/0/mug',
      seller: 'Mug Shop',
    });
    expect('description' in result.items[0]!).toBe(false);
    expect('attributes' in result.items[0]!).toBe(false);
    expect(result.items[59]?.seller).toBeNull();
    expect(result.completeness).toBe(0.78);
    expect(result.coverage).toEqual({
      id: 60,
      title: 60,
      price: 60,
      currency: 60,
      rating: 60,
      reviewCount: 60,
      image: 60,
      url: 60,
      seller: 59,
    });
    expect(result.warnings).toEqual(['search: one card skipped', 'probe: truncated to 60 items']);
  });

  it('summarizes a listing detail price number and seller reference', async () => {
    const probeAdapter = adapter({
      extractListingDetail: async () => ({
        data: [
          {
            id: 'listing-123',
            platform: 'etsy',
            externalId: '123',
            title: 'Handmade Mug',
            url: ETSY_LISTING_URL,
            price: 24.5,
            currency: 'eur',
            images: ['https://i.etsystatic.com/mug.jpg'],
            imageUrls: ['https://i.etsystatic.com/mug.jpg'],
            seller: { externalId: 'shop-1', name: 'Mug Shop' },
            rating: 4.8,
            reviewCount: 9,
            attributes: {},
            firstSeenAt: '2026-12-01T00:00:00.000Z',
            lastSeenAt: '2026-12-12T00:00:00.000Z',
          },
        ],
        sourceUrl: ETSY_LISTING_URL,
        extractedAt: '2026-12-12T00:00:00.000Z',
        completeness: 1,
        warnings: [],
      }),
    });

    const result = await probeCurrentPage({
      registry: registry({ adapter: probeAdapter, page: page('listing') }),
      document: documentWith(),
      url: ETSY_LISTING_URL,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.items[0]?.price).toBe(24.5);
    expect(result.items[0]?.currency).toBe('EUR');
    expect(result.items[0]?.seller).toBe('Mug Shop');
    expect(result.coverage).toEqual({
      id: 1,
      title: 1,
      price: 1,
      currency: 1,
      rating: 1,
      reviewCount: 1,
      image: 1,
      url: 1,
      seller: 1,
    });
  });

  it('returns a stable unsupported error for a host outside the catalog', async () => {
    const result = await probeCurrentPage({
      registry: registry(undefined),
      document: documentWith(),
      url: 'https://example.com/search?q=mug',
    });

    expect(result).toEqual({
      ok: false,
      errorCode: 'CONNECTOR_UNSUPPORTED',
      message: 'No collector recognizes https://example.com/search?q=mug',
      retryable: false,
      reason: 'unsupported_platform',
    });
  });

  it('distinguishes an unknown page type on a known marketplace host', async () => {
    const result = await probeCurrentPage({
      registry: registry(undefined),
      document: documentWith(),
      url: 'https://www.etsy.com/magazine/mugs',
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errorCode).toBe('EXTRACTION_FAILED');
    expect(result.reason).toBe('unknown_page');
    expect(result.retryable).toBe(true);
  });

  it('reports an unsupported marketplace host', async () => {
    const result = await probeCurrentPage({
      registry: registry(undefined),
      document: documentWith(),
      url: 'https://www.walmart.com/search?q=mug',
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errorCode).toBe('CONNECTOR_UNSUPPORTED');
    expect(result.reason).toBe('unsupported_platform');
  });

  it('distinguishes a known Amazon host with no registered adapter', async () => {
    const result = await probeCurrentPage({
      registry: registry(undefined),
      document: documentWith(),
      url: 'https://www.amazon.com/s?k=mug',
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errorCode).toBe('EXTRACTION_FAILED');
    expect(result.reason).toBe('unknown_page');
    expect(result.retryable).toBe(true);
  });

  it('rejects a blocked captcha page before adapter detection', async () => {
    const extract = async () => {
      throw new Error('must not run');
    };
    const probeAdapter = adapter({ extractSearchResults: extract });
    const result = await probeCurrentPage({
      registry: registry({ adapter: probeAdapter, page: page('search') }),
      document: documentWith('<div id="captcha-container"></div>'),
      url: ETSY_SEARCH_URL,
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errorCode).toBe('CAPTCHA');
    expect(result.reason).toBe('captcha');
    expect(result.blocked).toBe('captcha');
    expect(result.retryable).toBe(false);
  });

  it('reports a page type without an adapter method as not implemented', async () => {
    const temu = adapter({ platform: 'temu' });
    const result = await probeCurrentPage({
      registry: registry({ adapter: temu, page: page('seller', 'temu') }),
      document: documentWith(),
      url: 'https://www.temu.com/store/mug.html',
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errorCode).toBe('NOT_IMPLEMENTED');
    expect(result.reason).toBe('unsupported_page');
  });

  it('keeps an adapter blocked error code and reason', async () => {
    const probeAdapter = adapter({
      extractSearchResults: async () => {
        throw new AppError('FORBIDDEN', 'Etsy denied access', {
          retryable: false,
          context: { reason: 'access_denied' },
        });
      },
    });
    const result = await probeCurrentPage({
      registry: registry({ adapter: probeAdapter, page: page('search') }),
      document: documentWith(),
      url: ETSY_SEARCH_URL,
    });

    expect(result).toEqual({
      ok: false,
      errorCode: 'FORBIDDEN',
      message: 'Etsy denied access',
      retryable: false,
      reason: 'access_denied',
      blocked: 'access_denied',
    });
  });
});

describe('platform probe protocol', () => {
  it('recognizes only the probe request type', () => {
    expect(isPlatformProbeMessage({ type: PLATFORM_PROBE_MESSAGE })).toBe(true);
    expect(isPlatformProbeMessage({ type: 'platform.status.check' })).toBe(false);
    expect(isPlatformProbeMessage(null)).toBe(false);
  });

  it('validates success and failure responses', () => {
    expect(
      isPlatformProbeResponse({
        ok: true,
        platform: 'etsy',
        pageType: 'search',
        items: [],
        completeness: 0,
        coverage: {
          id: 0,
          title: 0,
          price: 0,
          currency: 0,
          rating: 0,
          reviewCount: 0,
          image: 0,
          url: 0,
          seller: 0,
        },
        warnings: [],
      }),
    ).toBe(true);
    expect(
      isPlatformProbeResponse({
        ok: false,
        errorCode: 'CONNECTOR_UNSUPPORTED',
        message: 'nope',
        retryable: false,
        reason: 'unsupported_platform',
      }),
    ).toBe(true);
    expect(
      isPlatformProbeResponse({
        ok: false,
        errorCode: 'CAPTCHA',
        message: 'blocked',
        retryable: false,
        blocked: 'captcha',
      }),
    ).toBe(true);
    expect(
      isPlatformProbeResponse({
        ok: false,
        errorCode: 'CAPTCHA',
        message: 'blocked',
        retryable: false,
        blocked: 'unknown-block',
      }),
    ).toBe(false);
    expect(isPlatformProbeResponse({ ok: true, platform: 'etsy' })).toBe(false);
  });
});

describe('probeCurrentPage with the real adapter registry', () => {
  function loadEtsySearchFixture(): Document {
    document.head.innerHTML = [
      '<link rel="canonical" href="https://www.etsy.com/search?q=mug" />',
      '<meta property="og:price:currency" content="USD" />',
    ].join('');
    document.body.innerHTML = `
      <div id="content" data-page="search">
        <main>
          <div data-search-results="">
            <ul>
              <li data-listing-id="8123456001">
                <div class="v2-listing-card">
                  <a class="listing-link" href="https://www.etsy.com/listing/8123456001/mug-one?ref=x">
                    <div class="v2-listing-card__img">
                      <img class="wt-image" src="https://i.etsystatic.com/mug-one.jpg" alt="Mug One" />
                    </div>
                    <h3 class="v2-listing-card__title">Mug One</h3>
                  </a>
                  <div class="v2-listing-card__shop">
                    <p><a href="https://www.etsy.com/shop/ShopOne?ref=x">Shop One</a></p>
                  </div>
                  <div class="v2-listing-card__price">
                    <p class="wt-text-title-03">
                      <span class="currency-symbol">$</span><span class="currency-value">12.00</span>
                    </p>
                  </div>
                  <div class="v2-listing-card__rating">
                    <span class="wt-screen-reader-only">4.5 out of 5 stars</span>
                    <span class="wt-text-body-01">(10)</span>
                  </div>
                </div>
              </li>
              <li data-listing-id="8123456002">
                <div class="v2-listing-card">
                  <a class="listing-link" href="https://www.etsy.com/listing/8123456002/mug-two?ref=x">
                    <div class="v2-listing-card__img">
                      <img class="wt-image" src="https://i.etsystatic.com/mug-two.jpg" alt="Mug Two" />
                    </div>
                    <h3 class="v2-listing-card__title">Mug Two</h3>
                  </a>
                  <div class="v2-listing-card__shop">
                    <p><a href="https://www.etsy.com/shop/ShopTwo?ref=x">Shop Two</a></p>
                  </div>
                  <div class="v2-listing-card__price">
                    <p class="wt-text-title-03">
                      <span class="currency-symbol">$</span><span class="currency-value">18.00</span>
                    </p>
                  </div>
                  <div class="v2-listing-card__rating">
                    <span class="wt-screen-reader-only">4.8 out of 5 stars</span>
                    <span class="wt-text-body-01">(22)</span>
                  </div>
                </div>
              </li>
            </ul>
          </div>
        </main>
      </div>
    `;
    return document;
  }

  it('extracts a live-like Etsy search page through the real adapters', async () => {
    const result = await probeCurrentPage({
      registry: adapterRegistry,
      document: loadEtsySearchFixture(),
      url: ETSY_SEARCH_URL,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.platform).toBe('etsy');
    expect(result.pageType).toBe('search');
    expect(result.items).toHaveLength(2);
    expect(result.items[0]).toEqual({
      id: '8123456001',
      title: 'Mug One',
      price: 12,
      currency: 'USD',
      rating: 4.5,
      reviewCount: 10,
      image: true,
      url: 'https://www.etsy.com/listing/8123456001',
      seller: 'Shop One',
    });
    expect(result.coverage).toEqual({
      id: 2,
      title: 2,
      price: 2,
      currency: 2,
      rating: 2,
      reviewCount: 2,
      image: 2,
      url: 2,
      seller: 2,
    });
    expect(result.completeness).toBe(1);
    expect(result.warnings).toEqual([]);

    // Only the summary fields cross the runtime boundary; no adapter record,
    // source object, attributes or description is returned.
    expect(Object.keys(result.items[0]!).sort()).toEqual(
      [
        'id',
        'title',
        'price',
        'currency',
        'rating',
        'reviewCount',
        'image',
        'url',
        'seller',
      ].sort(),
    );
    expect(result.items[0]).not.toHaveProperty('description');
    expect(result.items[0]).not.toHaveProperty('source');
    expect(result.items[0]).not.toHaveProperty('attributes');
  });
});
