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
} from '@product-scout/contracts';

import { EtsyAdapter } from '../../../../apps/extension/adapters/etsy/index.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const SEARCH_URL = 'https://www.etsy.com/search?q=wall+art+print';
const LISTING_URL = 'https://www.etsy.com/listing/8123456001/botanical-wall-art-print';

function fixture(name: string, url: string): Document {
  return new JSDOM(readFileSync(join(HERE, name), 'utf8'), { url }).window.document;
}

function fixtureDocument(name: string, url = SEARCH_URL): Document {
  return fixture(name, url);
}

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code: unknown }).code)
    : undefined;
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

  it('raises EXTRACTION_FAILED for captcha and 403 interstitials', async () => {
    await expect(adapter.extractSearchResults(fixtureDocument('captcha.html'))).rejects.toSatisfy(
      (error: unknown) => errorCode(error) === 'EXTRACTION_FAILED',
    );

    await expect(adapter.extractSearchResults(fixtureDocument('forbidden.html'))).rejects.toSatisfy(
      (error: unknown) => errorCode(error) === 'EXTRACTION_FAILED',
    );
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

  it('raises EXTRACTION_FAILED instead of fabricating data on a blocked page', async () => {
    await expect(
      adapter.extractListingDetail(fixtureDocument('captcha.html', LISTING_URL)),
    ).rejects.toSatisfy((error: unknown) => errorCode(error) === 'EXTRACTION_FAILED');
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
      platform: 'etsy',
      externalId: 'FernAndInkStudio',
      name: 'FernAndInkStudio',
      country: 'United States',
      shopUrl: 'https://www.etsy.com/shop/FernAndInkStudio',
      listingCount: 128,
      rating: 4.9,
      metadata: {},
    });
  });

  it('reports a warning when optional shop fields are absent without lowering completeness', async () => {
    const document = fixtureDocument('shop.html', 'https://www.etsy.com/shop/FernAndInkStudio');
    document.querySelector('[data-listing-count]')?.remove();

    const result = await adapter.extractSellerDetail?.(document);
    expect(result?.data).toHaveLength(1);
    expect(result?.data[0]?.listingCount).toBeUndefined();
    expect(result?.completeness).toBe(1);
    expect(result?.warnings.some((warning: string) => warning.includes('listing count'))).toBe(
      true,
    );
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
