/// <reference path="./jsdom.d.ts" />
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';

import {
  ListingDetailSchema,
  NormalizedListingSchema,
  NormalizedReviewSchema,
  SellerDetailSchema,
  type NormalizedListing,
} from '@openscout/contracts';

import { EtsyAdapter } from '../../../../apps/extension/src/platforms/etsy/adapter.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const SEARCH_URL = 'https://www.etsy.com/search?q=wall+art+print';
const LISTING_URL = 'https://www.etsy.com/listing/8123456001/botanical-wall-art-print';
const V2_SEARCH_URL = 'https://www.etsy.com/sg-en/search?q=ceramic+mug';
const V2_LISTING_URL = 'https://www.etsy.com/sg-en/listing/9100000001/handmade-ceramic-mug';
/** Captured from the live listing on 2026-12-13; scripts and account ids removed. */
const CAPTURED_LISTING_URL =
  'https://www.etsy.com/sg-en/listing/4365102303/handmade-ceramic-sponge-holder-soap-dish';
const CAPTURED_LISTING_FILE = 'captured-listing-4365102303.html';
/** Captured from the live shop page on 2026-12-13; only JSON-LD scripts remain. */
const CAPTURED_SHOP_URL = 'https://www.etsy.com/sg-en/shop/BZceramics';
const CAPTURED_SHOP_FILE = 'captured-shop-BZceramics.html';

function fixture(name: string, url: string): Document {
  return new JSDOM(readFileSync(join(HERE, name), 'utf8'), { url }).window.document;
}

function fixtureDocument(name: string, url = SEARCH_URL): Document {
  return fixture(name, url);
}

describe('EtsyAdapter page detection', () => {
  const adapter = new EtsyAdapter();

  it('classifies search, listing, shop and review URLs with document evidence', () => {
    expect(adapter.detectPage(SEARCH_URL, fixtureDocument('search.html')).pageType).toBe('search');
    expect(
      adapter.detectPage(LISTING_URL, fixtureDocument('listing.html', LISTING_URL)).pageType,
    ).toBe('listing');
    expect(
      adapter.detectPage('https://www.etsy.com/shop/FernAndInkStudio', fixtureDocument('shop.html'))
        .pageType,
    ).toBe('seller');
    expect(
      adapter.detectPage(
        `${LISTING_URL}/reviews`,
        fixtureDocument('reviews.html', `${LISTING_URL}/reviews`),
      ).pageType,
    ).toBe('reviews');
  });

  it('falls back to document markers when the URL path is not decisive', () => {
    expect(
      adapter.detectPage('https://www.etsy.com/', fixtureDocument('search.html')).pageType,
    ).toBe('search');
    expect(
      adapter.detectPage('https://www.etsy.com/', fixtureDocument('reviews.html', LISTING_URL))
        .pageType,
    ).toBe('reviews');
    expect(adapter.detectPage('https://www.etsy.com/', fixtureDocument('shop.html')).pageType).toBe(
      'seller',
    );
  });

  it('rejects lookalike hosts and pages without recognisable markers', () => {
    expect(
      adapter.detectPage('https://not-etsy.example/search', fixtureDocument('search.html'))
        .pageType,
    ).toBe('unknown');

    const blank = new JSDOM('<html><body><p>Loading</p></body></html>', {
      url: 'https://www.etsy.com/',
    }).window.document;
    expect(adapter.detectPage('https://www.etsy.com/', blank).pageType).toBe('unknown');
  });

  it('records the platform, URL and detection timestamp', () => {
    const context = adapter.detectPage(SEARCH_URL, fixtureDocument('search.html'));
    expect(context.platform).toBe('etsy');
    expect(context.url).toBe(SEARCH_URL);
    expect(Number.isNaN(Date.parse(context.detectedAt))).toBe(false);
  });

  it('classifies regional Etsy URL prefixes', () => {
    expect(
      adapter.detectPage(
        'https://www.etsy.com/uk/search?q=wall+art',
        fixtureDocument('search.html'),
      ).pageType,
    ).toBe('search');
    expect(
      adapter.detectPage(
        'https://www.etsy.com/de/shop/FernAndInkStudio',
        fixtureDocument('shop.html'),
      ).pageType,
    ).toBe('seller');
    expect(
      adapter.detectPage(
        'https://www.etsy.com/fr/listing/8123456001/x/reviews',
        fixtureDocument('reviews.html'),
      ).pageType,
    ).toBe('reviews');
  });
});

describe('EtsyAdapter block detection', () => {
  const adapter = new EtsyAdapter();

  it('classifies a genuine 403 page as a non-retryable FORBIDDEN block', async () => {
    const document = fixtureDocument('forbidden.html');

    expect(adapter.detectBlock?.(document)).toEqual({
      code: 'FORBIDDEN',
      reason: 'access_denied',
      message: 'Etsy blocked access to the page',
    });
    expect(adapter.detectPage(SEARCH_URL, document)).toMatchObject({
      pageType: 'unknown',
      blockedReason: 'access_denied',
      blocked: { code: 'FORBIDDEN', reason: 'access_denied' },
    });
    await expect(adapter.extractSearchResults(document)).rejects.toMatchObject({
      code: 'FORBIDDEN',
      retryable: false,
    });
  });

  it('classifies a 429 page as RATE_LIMITED and non-retryable', async () => {
    const document = fixtureDocument('rate-limited.html');

    expect(adapter.detectBlock?.(document)).toMatchObject({
      code: 'RATE_LIMITED',
      reason: 'rate_limited',
    });
    await expect(adapter.extractSearchResults(document)).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      retryable: false,
    });
  });

  it('classifies a captcha page as CAPTCHA and non-retryable', async () => {
    const document = fixtureDocument('captcha.html');

    expect(adapter.detectBlock?.(document)).toMatchObject({
      code: 'CAPTCHA',
      reason: 'captcha',
    });
    await expect(adapter.extractSearchResults(document)).rejects.toMatchObject({
      code: 'CAPTCHA',
      retryable: false,
    });
  });

  it('classifies a login wall as a non-retryable BLOCKED page', async () => {
    const document = fixture('login.html', 'https://www.etsy.com/signin');

    expect(adapter.detectBlock?.(document)).toMatchObject({ code: 'BLOCKED' });
    expect(adapter.detectPage('https://www.etsy.com/signin', document)).toMatchObject({
      pageType: 'unknown',
      blocked: { code: 'BLOCKED' },
    });
    await expect(adapter.extractSearchResults(document)).rejects.toMatchObject({
      code: 'BLOCKED',
      retryable: false,
    });
  });

  it('does not block a collectable listing titled "Access Denied"', async () => {
    const document = fixture('listing.html', LISTING_URL);
    document.title = 'Access Denied | Etsy';
    const heading = document.querySelector('h1');
    if (heading !== null) {
      heading.textContent = 'Access Denied';
    }

    expect(adapter.detectBlock?.(document)).toBeUndefined();
    expect(adapter.detectPage(LISTING_URL, document).blockedReason).toBeUndefined();

    const result = await adapter.extractListingDetail(document);
    expect(result.data).toHaveLength(1);
    expect(result.data[0]?.title).toBe('Access Denied');
  });

  it('recognizes a listing from detail fields when canonical tags are absent', async () => {
    const document = fixture('listing.html', LISTING_URL);
    document.querySelector('link[rel="canonical"]')?.remove();
    document.querySelector('[data-listing-id]')?.removeAttribute('data-listing-id');
    document.title = 'Access Denied | Etsy';
    const heading = document.querySelector('h1');
    if (heading !== null) {
      heading.textContent = 'Access Denied';
    }

    expect(adapter.detectBlock?.(document)).toBeUndefined();
    const result = await adapter.extractListingDetail(document);
    expect(result.data).toHaveLength(1);
  });

  it('does not block a collectable search page whose title says "Too Many Requests"', async () => {
    const document = fixtureDocument('search.html');
    document.title = 'Too Many Requests - Etsy';

    expect(adapter.detectBlock?.(document)).toBeUndefined();
    const result = await adapter.extractSearchResults(document);
    expect(result.data).toHaveLength(6);
  });

  it('still detects a challenge form when stale result markup remains', () => {
    const document = fixtureDocument('search.html');
    document.body.insertAdjacentHTML('afterbegin', '<form action="/captcha/verify"></form>');

    expect(adapter.detectBlock?.(document)).toMatchObject({ code: 'CAPTCHA' });
  });

  it('treats a normal empty search page as collectable, not blocked', async () => {
    const document = fixtureDocument('empty.html');

    expect(adapter.detectBlock?.(document)).toBeUndefined();
    const result = await adapter.extractSearchResults(document);
    expect(result.data).toEqual([]);
    expect(result.warnings.length).toBeGreaterThan(0);
  });
});

describe('EtsyAdapter search extraction', () => {
  const adapter = new EtsyAdapter();

  it('extracts all six cards with complete normalized fields', async () => {
    const result = await adapter.extractSearchResults(fixtureDocument('search.html'));

    expect(result.data).toHaveLength(6);
    expect(result.completeness).toBeGreaterThan(0.8);
    expect(result.warnings).toEqual([]);
    expect(result.sourceUrl).toBe(SEARCH_URL);
    expect(Number.isNaN(Date.parse(result.extractedAt))).toBe(false);
    for (const listing of result.data) {
      expect(NormalizedListingSchema.safeParse(listing).success).toBe(true);
    }

    expect(result.data[0]).toMatchObject({
      platform: 'etsy',
      externalId: '8123456001',
      title: 'Botanical Wall Art Print',
      url: 'https://www.etsy.com/listing/8123456001',
      price: { amount: 24, currency: 'USD' },
      rating: 4.9,
      reviewCount: 1284,
      seller: { externalId: 'FernAndInkStudio', name: 'Fern & Ink Studio' },
    });
    expect(result.data[0]?.images).toEqual([
      'https://i.etsystatic.com/100/r/il/aa11bb/8123456001/il_794xN.8123456001_aa11.jpg',
    ]);
    expect(result.data[0]?.source).toMatchObject({
      sourceUrl: SEARCH_URL,
      extractionMethod: 'dom-selector',
    });
    expect(result.data.map((listing: NormalizedListing) => listing.searchPosition)).toEqual([
      1, 2, 3, 4, 5, 6,
    ]);
    expect(result.data.map((listing: NormalizedListing) => listing.rankKind)).toEqual([
      'search_position',
      'search_position',
      'search_position',
      'search_position',
      'search_position',
      'search_position',
    ]);
    expect(
      result.data.every((listing: NormalizedListing) => listing.searchResultType === 'unknown'),
    ).toBe(true);
  });

  it('captures sponsored cards with their page slot and keeps the first duplicate slot', async () => {
    const document = fixture('search-v2.html', V2_SEARCH_URL);
    const cards = Array.from(document.querySelectorAll('[data-listing-card-v2]'));
    const second = cards[1];
    if (second === null || second === undefined) {
      throw new Error('Expected a second search card');
    }
    second.setAttribute('data-ad-click', 'true');
    const duplicate = cards[0]?.cloneNode(true);
    if (duplicate !== null && duplicate !== undefined) {
      second.parentNode?.appendChild(duplicate);
    }

    const result = await adapter.extractSearchResults(document);
    expect(result.data.map((listing: NormalizedListing) => listing.externalId)).toEqual([
      '9100000001',
      '9100000002',
      '9100000003',
    ]);
    expect(result.data.map((listing: NormalizedListing) => listing.searchPosition)).toEqual([
      1, 2, 3,
    ]);
    expect(result.data.map((listing: NormalizedListing) => listing.searchResultType)).toEqual([
      'unknown',
      'sponsored',
      'unknown',
    ]);
    expect(result.warnings).toEqual([]);
  });

  it('ignores promo copy and uses the current price node', async () => {
    const result = await adapter.extractSearchResults(
      fixture('promo-search.html', 'https://www.etsy.com/search?q=promo+prints'),
    );

    expect(result.data).toHaveLength(2);
    expect(result.data[0]?.price).toEqual({ amount: 24, currency: 'USD' });
    // "20% off $24.00" has a percent sign and two numeric runs; it must not be
    // turned into 2024 USD.
    expect(result.data[1]?.price).toBeUndefined();
    // "1,284 reviews, 4.9 out of 5 stars" must yield 4.9, not 1.3.
    expect(result.data[1]?.rating).toBe(4.9);
    expect(result.warnings.some((warning: string) => warning.includes('price'))).toBe(true);
  });

  it('reads the current price and ignores the compare-at price', async () => {
    const result = await adapter.extractSearchResults(
      fixture('sale-search.html', 'https://www.etsy.com/search?q=sale+prints'),
    );

    expect(result.data[0]?.price).toEqual({ amount: 24, currency: 'USD' });
    expect(result.data[0]?.price?.amount).not.toBe(32);
  });

  it('derives the seller id from the shop link, not the display name', async () => {
    const result = await adapter.extractSearchResults(fixtureDocument('search.html'));
    expect(result.data[0]?.seller).toEqual({
      externalId: 'FernAndInkStudio',
      name: 'Fern & Ink Studio',
    });
  });

  it('omits seller identity when no shop link exists and keeps the name in attributes', async () => {
    const document = fixtureDocument('search.html');
    const shopAnchor = document.querySelector('.v2-listing-card__shop a');
    shopAnchor?.replaceWith('Fern & Ink Studio');

    const result = await adapter.extractSearchResults(document);
    expect(result.data[0]?.seller).toBeUndefined();
    expect(result.data[0]?.attributes).toEqual({ shopName: 'Fern & Ink Studio' });
    expect(result.warnings.some((warning: string) => warning.includes('seller id'))).toBe(true);
  });

  it('falls back to data-src for lazy images', async () => {
    const document = fixtureDocument('search.html');
    const image = document.querySelector('img.wt-image');
    const src = image?.getAttribute('src');
    image?.removeAttribute('src');
    if (image !== null && image !== undefined && src !== null && src !== undefined) {
      image.setAttribute('data-src', src);
    }

    const result = await adapter.extractSearchResults(document);
    expect(result.data[0]?.images[0]).toBe(src);
  });

  it('returns empty data with completeness 0 when markup drifts', async () => {
    const result = await adapter.extractSearchResults(fixtureDocument('markup-drift.html'));

    expect(result.data).toEqual([]);
    expect(result.completeness).toBe(0);
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it('never invents a price or count for an incomplete card', async () => {
    const result = await adapter.extractSearchResults(fixtureDocument('partial-search.html'));

    expect(result.data).toHaveLength(2);
    expect(result.completeness).toBeLessThan(1);
    expect(result.warnings.some((warning: string) => warning.includes('price'))).toBe(true);
    expect(result.warnings.some((warning: string) => warning.includes('image'))).toBe(true);

    const incomplete = result.data[1];
    expect(incomplete?.title).toBe('Oak Leaf Print');
    expect(incomplete?.price).toBeUndefined();
    expect(incomplete?.reviewCount).toBeUndefined();
    expect(incomplete?.images).toEqual([]);
  });

  it('reports the next search page URL', () => {
    expect(adapter.searchPagination?.(fixtureDocument('search.html'))).toEqual({
      mode: 'next',
      nextUrl: 'https://www.etsy.com/search?q=wall+art+print&page=2',
    });
    expect(adapter.searchPagination?.(fixtureDocument('empty.html'))).toEqual({ mode: 'none' });
  });

  it('returns nextUrl from extraction and marks a final page done', async () => {
    const first = await adapter.extractSearchResults(fixtureDocument('search.html'));
    expect(first.nextUrl).toBe('https://www.etsy.com/search?q=wall+art+print&page=2');
    expect(first.done).toBeUndefined();

    const empty = await adapter.extractSearchResults(fixtureDocument('empty.html'));
    expect(empty.done).toBe(true);
  });

  it('returns an empty partial result for a structurally empty page', async () => {
    const result = await adapter.extractSearchResults(fixtureDocument('empty.html'));

    expect(result.data).toEqual([]);
    expect(result.completeness).toBe(0);
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it('raises typed CAPTCHA and FORBIDDEN errors for interstitials', async () => {
    await expect(
      adapter.extractSearchResults(fixtureDocument('captcha.html')),
    ).rejects.toMatchObject({ code: 'CAPTCHA', retryable: false });

    await expect(
      adapter.extractSearchResults(fixtureDocument('forbidden.html')),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', retryable: false });
  });
});

describe('EtsyAdapter live search markup', () => {
  const adapter = new EtsyAdapter();

  it('extracts [data-listing-card-v2] cards without counting nested preload nodes', async () => {
    const result = await adapter.extractSearchResults(fixture('search-v2.html', V2_SEARCH_URL));

    expect(result.data).toHaveLength(3);
    expect(result.data[0]).toMatchObject({
      platform: 'etsy',
      externalId: '9100000001',
      title: 'Handmade Ceramic Mug',
      url: 'https://www.etsy.com/listing/9100000001',
      price: { amount: 52, currency: 'SGD' },
      rating: 4.9,
      reviewCount: 1600,
      seller: { externalId: 'TestShop', name: 'TestShop' },
    });
    expect(result.data[0]?.images).toEqual([
      'https://i.etsystatic.com/000/r/il/aa01/9100000001/il_794xN.9100000001_aa01.jpg',
    ]);
    expect(result.data.map((listing: NormalizedListing) => listing.externalId)).toEqual([
      '9100000001',
      '9100000002',
      '9100000003',
    ]);
  });

  it('reads the next page from [data-search-pagination]', () => {
    expect(adapter.searchPagination?.(fixture('search-v2.html', V2_SEARCH_URL))).toEqual({
      mode: 'next',
      nextUrl: 'https://www.etsy.com/sg-en/search?q=ceramic+mug&ref=pagination&page=2',
    });
  });
});

describe('EtsyAdapter live detail markup', () => {
  const adapter = new EtsyAdapter();

  it('extracts the real title, price, seller, rating, count and breadcrumb hooks', async () => {
    const result = await adapter.extractListingDetail(fixture('detail-v2.html', V2_LISTING_URL));

    expect(result.data).toHaveLength(1);
    expect(result.completeness).toBe(1);
    const listing = result.data[0];
    expect(listing).toMatchObject({
      platformId: 'etsy',
      externalId: '9100000001',
      title: 'Handmade Ceramic Mug',
      url: 'https://www.etsy.com/listing/9100000001',
      price: 52,
      currency: 'SGD',
      rating: 4.9,
      reviewCount: 259,
      seller: { externalId: 'TestShop', name: 'TestShop' },
      category: 'Mugs',
    });
    expect(listing?.description).toContain('speckled glaze');
    expect(listing?.images).toHaveLength(3);
    expect(ListingDetailSchema.safeParse(listing).success).toBe(true);
  });

  it('reads a real captured page without turning gallery thumbnails into images', async () => {
    const result = await adapter.extractListingDetail(
      fixture(CAPTURED_LISTING_FILE, CAPTURED_LISTING_URL),
    );

    expect(result.data).toHaveLength(1);
    const listing = result.data[0];
    expect(listing).toMatchObject({
      platformId: 'etsy',
      externalId: '4365102303',
      title: 'Handmade Ceramic Sponge Holder, Soap Dish with Drain Holes',
      price: 56.8,
      currency: 'SGD',
      rating: 4.9,
      reviewCount: 13,
      seller: { externalId: 'BZceramics', name: 'BZceramics' },
      category: 'Kitchen Decor',
    });
    expect(listing?.images).toHaveLength(11);
    expect(
      listing?.images.some((url: string) => /il_75x75|^https:\/\/v\.etsystatic\.com/u.test(url)),
    ).toBe(false);
    // The captured page only carries a shop-level histogram (1.6k ratings), so
    // it must never be reported as this listing's product-level distribution.
    expect(listing?.ratingDistribution).toBeUndefined();
    expect(ListingDetailSchema.safeParse(listing).success).toBe(true);
  });

  it('extracts inline reviews keyed to the listing id', async () => {
    const result = await adapter.extractReviews?.(fixture('reviews-inline.html', V2_LISTING_URL));

    expect(result?.data).toHaveLength(2);
    expect(result?.completeness).toBe(1);
    expect(result?.data[0]).toMatchObject({
      id: 'etsy-review-9200000101',
      listingId: '9100000001',
      externalId: '9200000101',
      rating: 5,
      content: 'Lovely mug, exactly as pictured.',
    });
    expect(result?.data[0]?.createdAt).toBe('2025-12-02T12:00:00.000Z');
    expect(result?.data[1]).toMatchObject({
      externalId: '9200000102',
      rating: 4,
      content: 'Nice weight and a good size.',
    });
    expect(result?.data[1]?.createdAt).toBe('2025-11-28T12:00:00.000Z');
    for (const review of result?.data ?? []) {
      expect(NormalizedReviewSchema.safeParse(review).success).toBe(true);
    }
  });

  it('waits for a hydrated inline review module before returning an empty sample', async () => {
    const document = fixture('reviews-inline.html', V2_LISTING_URL);
    const reviews = document.querySelector('[data-reviews]');
    expect(reviews).not.toBeNull();
    if (reviews === null) {
      return;
    }
    const cards = [...reviews.querySelectorAll('.review-card[data-review-region]')];
    for (const card of cards) {
      card.remove();
    }

    setTimeout(() => {
      for (const card of cards) {
        reviews.append(card);
      }
    }, 50);

    const result = await adapter.extractReviews?.(document);
    expect(result?.data.map((review: { externalId: string }) => review.externalId)).toEqual([
      '9200000101',
      '9200000102',
    ]);
  });

  it('switches the inline review order to most recent before extracting', async () => {
    const document = fixture('reviews-inline.html', V2_LISTING_URL);
    const reviews = document.querySelector('[data-reviews]');
    expect(reviews).not.toBeNull();

    reviews?.insertAdjacentHTML(
      'beforeend',
      `<div id="sort-reviews-menu" data-wt-menu>
        <button data-wt-menu-trigger aria-expanded="false">Suggested</button>
        <div data-wt-menu-body>
          <button data-sort-option="Relevancy" aria-checked="true">Suggested</button>
          <button data-sort-option="Recency" aria-checked="false">Most recent</button>
        </div>
      </div>`,
    );

    const recent = document.querySelector('[data-sort-option="Recency"]');
    const firstCard = document.querySelector('[data-reviews] .review-card');
    recent?.addEventListener('click', () => {
      recent.setAttribute('aria-checked', 'true');
      const cards = document.querySelectorAll('[data-reviews] .review-card');
      const last = cards[cards.length - 1];
      if (last !== undefined && firstCard !== null) {
        reviews?.insertBefore(last, firstCard);
      }
    });

    const result = await adapter.extractReviews?.(document);
    expect(result?.data.map((review: { externalId: string }) => review.externalId)).toEqual([
      '9200000102',
      '9200000101',
    ]);
  });
});

describe('EtsyAdapter listing extraction', () => {
  const adapter = new EtsyAdapter();

  it('extracts title, price, description, gallery, seller, rating and category', async () => {
    const result = await adapter.extractListingDetail(fixtureDocument('listing.html', LISTING_URL));

    expect(result.data).toHaveLength(1);
    expect(result.completeness).toBe(1);
    expect(result.warnings).toEqual([]);

    const listing = result.data[0];
    expect(ListingDetailSchema.safeParse(listing).success).toBe(true);
    expect(listing?.title).toContain('Wall Art');
    expect(listing?.externalId).toBe('8123456001');
    expect(listing?.price).toBeGreaterThan(0);
    expect(listing?.price).toBe(32);
    expect(listing?.currency).toBe('USD');
    expect(listing?.description).toContain('hand-drawn botanical');
    expect(listing?.images.length).toBeGreaterThanOrEqual(4);
    expect(listing?.imageUrls).toEqual(listing?.images);
    expect(listing?.seller).toEqual({
      externalId: 'FernAndInkStudio',
      name: 'FernAndInkStudio',
    });
    expect(listing?.rating).toBe(4.9);
    expect(listing?.reviewCount).toBe(1284);
    expect(listing?.category).toBe('Prints');
    expect(listing?.attributes).toEqual({});
    expect(listing?.firstSeenAt).toBe(result.extractedAt);
    expect(listing?.lastSeenAt).toBe(result.extractedAt);
  });

  it('prefers the authoritative listing_rating_count over the visible fallback', async () => {
    const document = fixtureDocument('listing.html', LISTING_URL);
    const marker = document.createElement('div');
    marker.setAttribute(
      'data-appears-event-data',
      '{"listing_rating_count":7,"shop_rating_count":99999}',
    );
    document.body.append(marker);

    const result = await adapter.extractListingDetail(document);

    expect(result.data[0]?.reviewCount).toBe(7);
  });

  it('keeps an authoritative zero review count instead of falling back', async () => {
    const document = fixtureDocument('listing.html', LISTING_URL);
    const marker = document.createElement('div');
    marker.setAttribute(
      'data-appears-event-data',
      '{"listing_rating_count":0,"shop_rating_count":99999}',
    );
    document.body.append(marker);

    const result = await adapter.extractListingDetail(document);

    expect(result.data[0]?.reviewCount).toBe(0);
  });

  it('uses the current buy-box price and ignores strikethrough pricing', async () => {
    const result = await adapter.extractListingDetail(
      fixture('sale-listing.html', 'https://www.etsy.com/listing/8123456201/sale-botanical-print'),
    );

    expect(result.data[0]?.price).toBe(24);
    expect(result.data[0]?.price).not.toBe(32);
    expect(result.data[0]?.currency).toBe('USD');
  });

  it('does not treat blocked-page words inside a description as an error page', async () => {
    const document = fixture('listing.html', LISTING_URL);
    const description = document.querySelector('[data-product-details-description-text-content]');
    if (description !== null) {
      description.textContent = 'Access denied is printed on this artwork as a joke.';
    }

    const result = await adapter.extractListingDetail(document);
    expect(result.data).toHaveLength(1);
    expect(result.data[0]?.title).toContain('Wall Art');
  });

  it('de-duplicates repeated gallery images', async () => {
    const document = fixture('listing.html', LISTING_URL);
    const gallery = document.querySelector('ul[data-palette-data]');
    const first = gallery?.querySelector('li');
    if (gallery !== null && gallery !== undefined && first !== null && first !== undefined) {
      gallery.appendChild(first.cloneNode(true));
    }

    const result = await adapter.extractListingDetail(document);
    const images = result.data[0]?.images ?? [];
    expect(images.length).toBe(new Set(images).size);
  });

  it('returns a partial result with warnings when the listing shell is missing', async () => {
    const result = await adapter.extractListingDetail(fixtureDocument('empty.html'));

    expect(result.data).toEqual([]);
    expect(result.completeness).toBe(0);
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it('raises the typed CAPTCHA block instead of fabricating data', async () => {
    await expect(
      adapter.extractListingDetail(fixtureDocument('captcha.html', LISTING_URL)),
    ).rejects.toMatchObject({ code: 'CAPTCHA', retryable: false });
  });
});

describe('EtsyAdapter shop extraction', () => {
  const adapter = new EtsyAdapter();

  it('extracts shop name, country, listing count, rating and shop URL', async () => {
    const result = await adapter.extractSellerDetail?.(
      fixtureDocument('shop.html', 'https://www.etsy.com/shop/FernAndInkStudio'),
    );

    expect(result).toBeDefined();
    expect(result?.data).toHaveLength(1);
    expect(SellerDetailSchema.safeParse(result?.data[0]).success).toBe(true);
    expect(result?.completeness).toBe(1);
    expect(result?.warnings).toEqual([]);
    expect(result?.data[0]).toMatchObject({
      platformId: 'etsy',
      externalId: 'FernAndInkStudio',
      name: 'FernAndInkStudio',
      country: 'United States',
      shopUrl: 'https://www.etsy.com/shop/FernAndInkStudio',
      listingCount: 128,
      rating: 4.9,
      metadata: {},
    });
  });

  it('extracts the real shop profile from JSON-LD and live stats hooks', async () => {
    const result = await adapter.extractSellerDetail?.(
      fixture(CAPTURED_SHOP_FILE, CAPTURED_SHOP_URL),
    );

    expect(result).toBeDefined();
    expect(result?.data).toHaveLength(1);
    const seller = result?.data[0];

    expect(seller).toMatchObject({
      platformId: 'etsy',
      externalId: 'BZceramics',
      name: 'BZceramics',
      shopUrl: 'https://www.etsy.com/shop/BZceramics',
      logoUrl:
        'https://i.etsystatic.com/18265806/c/1167/1167/56/52/isla/6ed806/85283344/isla_500x500.85283344_fb1s3ri2.jpg',
      bannerUrl:
        'https://i.etsystatic.com/18265806/r/isbl/68a0ff/44465220/isbl_fullxfull.44465220_kcdkapuu.jpg',
      country: 'Australia',
      rating: 4.9,
      reviewCount: 1649,
      salesCount: 6700,
      followerCount: 4259,
      listingCount: 9,
      joinedYear: 2018,
    });
    expect(seller?.location).toContain('Gold Coast, Australia');
    expect(seller?.description).toContain('handmade ceramics');
    expect(seller?.profileUpdatedAt).toBe(result?.extractedAt);
    expect(seller?.metadata).toMatchObject({
      joinedLabel: '8 years on Etsy',
      ratingSource: 'json-ld',
      slogan: 'All about handmade ceramics',
    });
    expect(SellerDetailSchema.safeParse(seller).success).toBe(true);
  });

  it('omits optional shop fields without warning or lowering completeness', async () => {
    const document = fixtureDocument('shop.html', 'https://www.etsy.com/shop/FernAndInkStudio');
    document.querySelector('[data-listing-count]')?.remove();

    const result = await adapter.extractSellerDetail?.(document);
    expect(result?.data).toHaveLength(1);
    expect(result?.data[0]?.listingCount).toBeUndefined();
    expect(result?.completeness).toBe(1);
    // Only name/shopUrl/externalId are identity; optional profile fields never
    // make a sparse shop page look broken.
    expect(result?.warnings).toEqual([]);
  });

  it('reads data-* attributes when the visible text is empty', async () => {
    const document = fixtureDocument('shop.html', 'https://www.etsy.com/shop/FernAndInkStudio');
    const count = document.querySelector('[data-listing-count]');
    if (count !== null) {
      count.textContent = '';
    }

    const result = await adapter.extractSellerDetail?.(document);
    expect(result?.data[0]?.listingCount).toBe(128);
  });
});

describe('EtsyAdapter review extraction', () => {
  const adapter = new EtsyAdapter();

  it('extracts the four inline reviews from the real captured listing', async () => {
    const document = fixture(CAPTURED_LISTING_FILE, CAPTURED_LISTING_URL);
    // Skip the sort click: this test covers the live review-card markup, not
    // the DOM interaction (which has its own fixture-based test).
    document.querySelector('[data-sort-option="Recency"]')?.setAttribute('aria-checked', 'true');

    const result = await adapter.extractReviews?.(document);
    expect(result?.data).toHaveLength(4);
    expect(result?.completeness).toBe(1);
    for (const review of result?.data ?? []) {
      expect(NormalizedReviewSchema.safeParse(review).success).toBe(true);
      expect(review).toMatchObject({ listingId: '4365102303' });
    }
    expect(
      result?.data.some((review: { content: string }) => review.content.includes('drain hole')),
    ).toBe(true);
  });

  it('returns a valid empty result when the listing has no reviews', async () => {
    const result = await adapter.extractReviews?.(
      fixtureDocument('reviews-empty.html', `${LISTING_URL}/reviews`),
    );

    expect(result?.data).toEqual([]);
    expect(result?.warnings).toEqual([]);
    expect(result?.completeness).toBe(0);
  });

  it('extracts five reviews with rating, content and ISO date', async () => {
    const result = await adapter.extractReviews?.(
      fixtureDocument('reviews.html', `${LISTING_URL}/reviews`),
    );

    expect(result).toBeDefined();
    expect(result?.data).toHaveLength(5);
    expect(result?.completeness).toBe(1);
    expect(result?.warnings).toEqual([]);
    for (const review of result?.data ?? []) {
      expect(NormalizedReviewSchema.safeParse(review).success).toBe(true);
    }

    expect(result?.data[0]).toMatchObject({
      id: 'etsy-review-review-9001',
      listingId: '8123456001',
      externalId: 'review-9001',
      rating: 5,
      createdAt: '2025-12-02T00:00:00.000Z',
    });
    expect(result?.data[0]?.content).toContain('colors are even richer');
    expect(result?.data[0]?.collectedAt).toBe(result?.extractedAt);
    expect(result?.data[3]?.rating).toBe(3);
  });

  it('mints deterministic fallback ids when Etsy omits data-review-id', async () => {
    const document = fixture('reviews.html', `${LISTING_URL}/reviews`);
    for (const item of document.querySelectorAll('[data-review-id]')) {
      item.removeAttribute('data-review-id');
    }

    const first = await adapter.extractReviews?.(document);
    const second = await adapter.extractReviews?.(document);

    expect(first?.data).toHaveLength(5);
    expect(first?.completeness).toBe(1);
    expect(first?.data[0]?.externalId).toMatch(/^fallback-[0-9a-f]{8}$/);
    expect(first?.data.map((review: { externalId: string }) => review.externalId)).toEqual(
      second?.data.map((review: { externalId: string }) => review.externalId),
    );
  });

  it('returns an empty partial result when the review list is missing', async () => {
    const result = await adapter.extractReviews?.(fixtureDocument('listing.html', LISTING_URL));

    expect(result?.data).toEqual([]);
    expect(result?.completeness).toBe(0);
    expect(result?.warnings.length).toBeGreaterThan(0);
  });

  it('returns an empty partial result when reviews cannot be tied to a listing', async () => {
    const document = fixture('reviews.html', 'https://www.etsy.com/');
    document.querySelector('link[rel="canonical"]')?.remove();
    document.querySelector('[data-listing-id]')?.removeAttribute('data-listing-id');

    const result = await adapter.extractReviews?.(document);
    expect(result?.data).toEqual([]);
    expect(result?.warnings.some((warning: string) => warning.includes('listing'))).toBe(true);
  });
});
