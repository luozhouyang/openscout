import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  ListingDetailSchema,
  NormalizedListingSchema,
  NormalizedReviewSchema,
  SellerDetailSchema,
  type ListingDetail,
  type NormalizedListing,
  type NormalizedReview,
  type SellerDetail,
} from '@product-scout/contracts';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';

import type { ExtractionResult } from '../../../../apps/extension/adapters/base/adapter.ts';
import {
  TEMU_CAPABILITIES,
  TemuAdapter,
  detectTemuBlockReason,
  detectTemuPageType,
  parseTemuGoodsId,
  parseTemuPrice,
  temuAdapter,
} from '../../../../apps/extension/src/platforms/temu/adapter.ts';

type SearchResult = ExtractionResult<NormalizedListing>;
type DetailResult = ExtractionResult<ListingDetail>;
type ReviewResult = ExtractionResult<NormalizedReview>;
type SellerResult = ExtractionResult<SellerDetail>;

const SEARCH_URL = 'https://www.temu.com/search_result.html?search_key=ceramic+mug';
const PRODUCT_URL = 'https://www.temu.com/goods/601099500002.html';
const REVIEWS_URL = 'https://www.temu.com/reviews/601099500002.html';
const CAPTCHA_URL = 'https://www.temu.com/goods/601099500003.html';
const FORBIDDEN_URL = 'https://www.temu.com/search_result.html?search_key=blocked';
const LOGIN_URL = 'https://www.temu.com/login.html?from=reviews';
const RATE_LIMITED_URL = 'https://www.temu.com/search_result.html?search_key=rate-limited';
const EMPTY_URL = 'https://www.temu.com/search_result.html?search_key=no-such-product';
const SEARCH_V2_URL = 'https://www.temu.com/search_result.html?search_key=ceramic%20mug';
const DETAIL_EMPTY_URL = 'https://www.temu.com/sg/test-ceramic-cup-g-9100000009.html';
const SELLER_URL = 'https://www.temu.com/mall.html?mall_id=634418221025002';
const SELLER_ID = '634418221025002';

function fixture(name: string, url: string): Document {
  // The suite runs both from the repo root (`vp test --project node`) and from
  // `apps/extension` (package-scoped test command), so resolve the fixture
  // directory from either working directory.
  const roots = [process.cwd(), resolve(process.cwd(), '../..')];
  const path = roots
    .map((root) => resolve(root, 'tests/fixtures/marketplace/temu', name))
    .find((candidate) => existsSync(candidate));

  if (path === undefined) {
    throw new Error(`Temu fixture not found: ${name}`);
  }

  return new JSDOM(readFileSync(path, 'utf8'), { url }).window.document;
}

function searchFixture(): Document {
  return fixture('search.html', SEARCH_URL);
}

function productFixture(): Document {
  return fixture('product.html', PRODUCT_URL);
}

function reviewsFixture(): Document {
  return fixture('reviews.html', REVIEWS_URL);
}

function sellerFixture(url = SELLER_URL): Document {
  return fixture('seller.html', url);
}

describe('TemuAdapter capabilities', () => {
  it('declares exactly the supported marketplace capabilities', () => {
    expect(TEMU_CAPABILITIES).toEqual({
      searchProducts: true,
      getProductDetail: true,
      getSellerDetail: true,
      getReviews: true,
      getSearchMetrics: false,
      getSalesMetrics: false,
    });
    expect(temuAdapter.capabilities).toEqual(TEMU_CAPABILITIES);
  });
});

describe('TemuAdapter page detection', () => {
  it('classifies search, product and review URLs', () => {
    expect(detectTemuPageType(SEARCH_URL)).toBe('search');
    expect(detectTemuPageType(PRODUCT_URL)).toBe('listing');
    expect(detectTemuPageType(REVIEWS_URL)).toBe('reviews');
    expect(detectTemuPageType('https://www.temu.com/store/7788.html')).toBe('seller');
    expect(detectTemuPageType(SELLER_URL)).toBe('seller');
    expect(detectTemuPageType('https://www.temu.com/sg/tg-speakerpop-m-634418221025002.html')).toBe(
      'seller',
    );
    expect(detectTemuPageType('https://www.temu.com/mall.html?mall_id=634418221025002')).toBe(
      'seller',
    );
    expect(detectTemuPageType('https://www.temu.com/')).toBe('unknown');
    expect(detectTemuPageType('https://not-temu.com/goods/1.html')).toBe('unknown');
    expect(detectTemuPageType('https://www.temu.com/goods/123.html?q=mug')).toBe('listing');
    expect(detectTemuPageType('https://www.temu.com/?goods_id=123&q=mug')).toBe('listing');

    expect(temuAdapter.detectPage(SEARCH_URL, searchFixture()).pageType).toBe('search');
    expect(temuAdapter.detectPage(PRODUCT_URL, productFixture()).pageType).toBe('listing');
    expect(temuAdapter.detectPage(REVIEWS_URL, reviewsFixture()).pageType).toBe('reviews');
    expect(temuAdapter.detectPage(SELLER_URL, sellerFixture()).pageType).toBe('seller');
  });

  it('detects the page type from the rendered DOM when the URL is ambiguous', () => {
    expect(detectTemuPageType('https://www.temu.com/', searchFixture())).toBe('search');
    expect(detectTemuPageType('https://www.temu.com/', productFixture())).toBe('listing');
    expect(detectTemuPageType('https://www.temu.com/', reviewsFixture())).toBe('reviews');
  });

  it('flags captcha and forbidden pages instead of reporting a product page', () => {
    const adapter = new TemuAdapter();

    const captcha = adapter.detectPage(CAPTCHA_URL, fixture('captcha.html', CAPTCHA_URL));
    expect(captcha.pageType).toBe('unknown');
    expect(captcha.blockedReason).toBe('captcha');

    const forbidden = adapter.detectPage(FORBIDDEN_URL, fixture('forbidden.html', FORBIDDEN_URL));
    expect(forbidden.pageType).toBe('unknown');
    expect(forbidden.blockedReason).toBe('forbidden');
  });

  it('still blocks a login wall instead of treating it as an empty product', () => {
    const adapter = new TemuAdapter();
    const login = fixture('login.html', LOGIN_URL);

    expect(detectTemuBlockReason(login)).toBe('login');
    expect(adapter.detectPage(LOGIN_URL, login)).toMatchObject({
      pageType: 'unknown',
      blockedReason: 'login',
      blocked: { code: 'BLOCKED' },
    });
  });

  it('classifies a 429 page as rate limiting', () => {
    const adapter = new TemuAdapter();
    const document = fixture('forbidden.html', RATE_LIMITED_URL);
    document.title = '429 Too Many Requests | Temu';
    document.querySelector('h1')?.replaceChildren('Too Many Requests');

    expect(detectTemuBlockReason(document)).toBe('rate_limited');
    expect(adapter.detectPage(RATE_LIMITED_URL, document)).toMatchObject({
      blockedReason: 'rate_limited',
      blocked: { code: 'RATE_LIMITED' },
    });
  });

  it('does not block a valid product whose title reads like a block message', async () => {
    const document = productFixture();
    document.title = 'Access Denied | Temu';
    const heading = document.querySelector('h1');
    if (heading !== null) {
      heading.textContent = 'Access Denied';
    }

    expect(detectTemuBlockReason(document)).toBeUndefined();
    expect(temuAdapter.detectPage(PRODUCT_URL, document).blockedReason).toBeUndefined();

    const result = await temuAdapter.extractListingDetail(document);
    expect(result.data).toHaveLength(1);
    expect(result.data[0]?.title).toBe('Access Denied');
  });

  it('does not block a valid search page whose cards say "Rate Limit"', async () => {
    const document = searchFixture();
    const title = document.querySelector('[data-testid="goods-title"]');
    title?.replaceChildren('Rate Limit Ceramic Mug');
    document.title = 'Too Many Requests | Temu';

    expect(detectTemuBlockReason(document)).toBeUndefined();
    const result = await temuAdapter.extractSearchResults(document);
    expect(result.data.length).toBeGreaterThanOrEqual(4);
  });
});

describe('TemuAdapter search extraction', () => {
  it('extracts at least four search results with prices, ratings and images', async () => {
    const result: SearchResult = await temuAdapter.extractSearchResults(searchFixture());

    expect(result.data.length).toBeGreaterThanOrEqual(4);
    expect(result.sourceUrl).toBe(SEARCH_URL);
    expect(result.extractedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(result.completeness).toBeGreaterThan(0);

    const mug = result.data.find((item) => item.externalId === '601099500001');
    expect(mug).toMatchObject({
      platform: 'temu',
      title: 'Handmade Speckled Ceramic Mug, 12 oz',
      url: 'https://www.temu.com/goods/601099500001.html',
      price: { amount: 12.99, currency: 'USD' },
      rating: 4.7,
      reviewCount: 1284,
      seller: { externalId: 'seller-clay-co', name: 'Clay & Co' },
    });
    expect(mug?.images).toContain('https://img.kwcdn.com/product/fancy/ceramic-mug-main.jpg');
    expect(mug?.images.some((image) => image.startsWith('data:'))).toBe(false);
    expect(mug?.source.sourceUrl).toBe(SEARCH_URL);
    expect(mug?.source.extractionMethod).toBe('dom');
    expect(NormalizedListingSchema.safeParse(mug).success).toBe(true);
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

  it('captures a positively marked sponsored card at its slot and keeps the first duplicate slot', async () => {
    const document = searchFixture();
    const cards = document.querySelectorAll('[data-testid="search-result"]');
    const second = cards[1];
    if (second === null || second === undefined) {
      throw new Error('Expected a second search card');
    }
    second.setAttribute('data-is-ad', 'true');
    const duplicate = cards[0]?.cloneNode(true);
    if (duplicate !== null && duplicate !== undefined) {
      second.parentNode?.appendChild(duplicate);
    }

    const result: SearchResult = await temuAdapter.extractSearchResults(document);
    expect(result.data.map((listing: NormalizedListing) => listing.externalId)).toEqual([
      '601099500001',
      '601099500011',
      '601099500021',
      '601099500031',
      '601099500041',
      '601099500051',
    ]);
    expect(result.data.map((listing: NormalizedListing) => listing.searchPosition)).toEqual([
      1, 2, 3, 4, 5, 6,
    ]);
    expect(result.data.map((listing: NormalizedListing) => listing.searchResultType)).toEqual([
      'unknown',
      'sponsored',
      'unknown',
      'unknown',
      'unknown',
      'unknown',
    ]);
  });

  it('parses locale prices and never inflates a three-decimal price', async () => {
    const result: SearchResult = await temuAdapter.extractSearchResults(searchFixture());

    const apron = result.data.find((item) => item.externalId === '601099500011');
    expect(apron?.price).toEqual({ amount: 24.5, currency: 'EUR' });

    const organizer = result.data.find((item) => item.externalId === '601099500021');
    expect(organizer?.price).toEqual({ amount: 31.75, currency: 'CAD' });
    expect(organizer?.reviewCount).toBe(2400);

    const bowls = result.data.find((item) => item.externalId === '601099500031');
    expect(bowls?.price).toEqual({ amount: 19.999, currency: 'USD' });

    // EU display treats the third digit after the decimal comma as fractional.
    expect(parseTemuPrice('€24,500')).toEqual({ amount: 24.5, currency: 'EUR' });
    expect(parseTemuPrice('US$24,500')).toEqual({ amount: 24500, currency: 'USD' });
  });

  it('warns about missing fields without inventing values', async () => {
    const result: SearchResult = await temuAdapter.extractSearchResults(searchFixture());

    const candle = result.data.find((item) => item.externalId === '601099500041');
    expect(candle).toBeDefined();
    expect(candle?.rating).toBeUndefined();
    expect(candle?.reviewCount).toBeUndefined();
    expect(result.warnings.join(' ')).toMatch(/rating/i);
    expect(result.warnings.join(' ')).toMatch(/review count/i);
    expect(result.completeness).toBeLessThan(1);
  });

  it('does not derive a review count from rating text alone', async () => {
    const result: SearchResult = await temuAdapter.extractSearchResults(searchFixture());

    const ratingOnly = result.data.find((item) => item.externalId === '601099500051');
    expect(ratingOnly).toBeDefined();
    expect(ratingOnly?.rating).toBe(4);
    expect(ratingOnly?.reviewCount).toBeUndefined();
    expect(result.warnings.join(' ')).toMatch(/Rating Without Count Mug: review count missing/i);
  });

  it('declares scroll pagination with the results container as target', () => {
    const pagination = temuAdapter.searchPagination?.(searchFixture());
    expect(pagination).toMatchObject({ mode: 'scroll' });
    expect(pagination?.scrollTarget).not.toBeNull();
    expect(temuAdapter.searchPagination?.(fixture('empty.html', EMPTY_URL))).toEqual({
      mode: 'none',
    });
  });

  it('prefers scroll pagination even when a next link is present', () => {
    const document = searchFixture();
    document.body.insertAdjacentHTML(
      'beforeend',
      '<a rel="next" href="/search_result.html?search_key=ceramic+mug&page=2">Next</a>',
    );

    expect(temuAdapter.searchPagination?.(document)).toMatchObject({ mode: 'scroll' });
  });

  it('returns done for an empty results page and leaves scroll batches to content', async () => {
    const result: SearchResult = await temuAdapter.extractSearchResults(searchFixture());
    expect(result.nextUrl).toBeUndefined();
    expect(result.nextCursor).toBeUndefined();

    const empty: SearchResult = await temuAdapter.extractSearchResults(
      fixture('empty.html', EMPTY_URL),
    );
    expect(empty.done).toBe(true);
  });

  it('returns an empty partial result with a warning for an empty results page', async () => {
    const result: SearchResult = await temuAdapter.extractSearchResults(
      fixture('empty.html', EMPTY_URL),
    );

    expect(result.data).toEqual([]);
    expect(result.completeness).toBe(0);
    expect(result.warnings.join(' ')).toMatch(/no search results/i);
  });
});

describe('TemuAdapter live search markup', () => {
  it('parses the locale -g- URL shape into a goods id', () => {
    expect(parseTemuGoodsId('https://www.temu.com/sg/test-ceramic-mug-g-9100000001.html')).toBe(
      '9100000001',
    );
    expect(parseTemuGoodsId('/sg/test-ceramic-mug-g-9100000001.html')).toBe('9100000001');
    expect(parseTemuGoodsId('test-ceramic-mug-g-9100000001')).toBe('9100000001');
    // The slug itself contains an earlier `-g-` fragment; only the last
    // `-g-<digits>` marker is the goods id.
    expect(parseTemuGoodsId('dog-g-toy-set-g-605687358823238.html')).toBe('605687358823238');
    expect(parseTemuGoodsId('/sg/dog-g-toy-set-g-605687358823238.html')).toBe('605687358823238');
    expect(parseTemuGoodsId('https://www.temu.com/sg/dog-g-toy-set-g-605687358823238.html')).toBe(
      '605687358823238',
    );
    expect(parseTemuGoodsId('dog-g-toy-set-g-abc.html')).toBeUndefined();
    expect(parseTemuGoodsId('https://www.temu.com/sg/dog-g-toy-set-g-abc.html')).toBeUndefined();
    expect(parseTemuGoodsId('https://www.temu.com/goods/9100000002.html')).toBe('9100000002');
    expect(parseTemuGoodsId('https://www.temu.com/goods.html?goods_id=9100000003')).toBe(
      '9100000003',
    );
    expect(
      parseTemuGoodsId('https://www.temu.com/search_result.html?search_key=ceramic%20mug'),
    ).toBeUndefined();
    expect(
      parseTemuGoodsId('https://www.temu.com/search_result.html?search_key=mug-g-123'),
    ).toBeUndefined();
  });

  it('extracts cards from the live container, h2 and data-sales hooks', async () => {
    const result: SearchResult = await temuAdapter.extractSearchResults(
      fixture('search-v2.html', SEARCH_V2_URL),
    );

    expect(result.data).toHaveLength(2);
    expect(result.data[0]).toMatchObject({
      platform: 'temu',
      externalId: '9100000001',
      title: 'Ceramic Mug',
      url: 'https://www.temu.com/sg/ceramic-mug-g-9100000001.html',
      price: { amount: 8.15, currency: 'SGD' },
    });
    expect(result.data[0]?.images).toEqual([
      'https://img.kwcdn.com/product/fancy/test-mug-main.jpg',
    ]);
    expect(result.data[1]?.externalId).toBe('9100000002');
    expect(result.data[1]?.price).toEqual({ amount: 12.99, currency: 'SGD' });
    expect(result.data.every((listing) => NormalizedListingSchema.safeParse(listing).success)).toBe(
      true,
    );
  });

  it('uses #main as the scroll container on the live shell', () => {
    const pagination = temuAdapter.searchPagination?.(fixture('search-v2.html', SEARCH_V2_URL));

    expect(pagination).toMatchObject({ mode: 'scroll' });
    expect(pagination?.scrollTarget?.id).toBe('main');
  });
});

describe('TemuAdapter empty detail shell', () => {
  it('fails with a typed extraction error instead of a metadata-only record', async () => {
    await expect(
      temuAdapter.extractListingDetail(fixture('detail-empty.html', DETAIL_EMPTY_URL)),
    ).rejects.toMatchObject({
      code: 'EXTRACTION_FAILED',
      retryable: false,
      context: { reason: 'empty_spa_shell' },
    });
  });
});

describe('TemuAdapter product detail extraction', () => {
  it('extracts title, price, images, rating and review count', async () => {
    const result: DetailResult = await temuAdapter.extractListingDetail(productFixture());

    expect(result.data).toHaveLength(1);
    const detail = result.data[0];
    expect(detail).toMatchObject({
      platform: 'temu',
      externalId: '601099500002',
      title: 'Handmade Speckled Ceramic Mug, 12 oz',
      url: 'https://www.temu.com/goods/601099500002.html',
      price: 24.5,
      currency: 'USD',
      rating: 4.6,
      reviewCount: 2341,
      seller: { externalId: 'store-7788', name: 'Clay & Co Studio' },
    });
    expect(detail?.description).toContain('stoneware mug');
    expect(detail?.description).toContain('403-B');
    expect(detail?.images).toEqual(
      expect.arrayContaining([
        'https://img.kwcdn.com/product/fancy/ceramic-mug-main.jpg',
        'https://img.kwcdn.com/product/fancy/ceramic-mug-side.jpg',
        'https://img.kwcdn.com/product/fancy/ceramic-mug-top.jpg',
      ]),
    );
    expect(detail?.attributes['goodsId']).toBe('601099500002');
    expect(ListingDetailSchema.safeParse(detail).success).toBe(true);
    expect(result.completeness).toBe(1);
    expect(result.warnings).toEqual([]);
  });

  it('does not treat a 403 model number in the body as a blocked page', async () => {
    const document = productFixture();

    expect(temuAdapter.detectPage(PRODUCT_URL, document).blockedReason).toBeUndefined();
    const result: DetailResult = await temuAdapter.extractListingDetail(document);
    expect(result.data).toHaveLength(1);
    expect(result.data[0]?.description).toContain('403-B');
  });
});

describe('TemuAdapter seller extraction', () => {
  it('extracts the store profile from the header without product-card leakage', async () => {
    const result: SellerResult = await temuAdapter.extractSellerDetail(sellerFixture());

    expect(result.data).toHaveLength(1);
    const seller = result.data[0];
    expect(seller).toMatchObject({
      id: `temu-seller-${SELLER_ID}`,
      platform: 'temu',
      externalId: SELLER_ID,
      name: 'TG SpeakerPop',
      shopUrl: 'https://www.temu.com/sg/tg-speakerpop-m-634418221025002.html',
      logoUrl:
        'https://img.kwcdn.com/supplier-public-tag/2079f65d25/e1aa0fa3-61b5-4407-8e9b-fd9000ffe8ba_300x300.jpeg',
      description: 'Portable audio and smart accessories from the TG SpeakerPop studio.',
      announcement: 'New season audio accessories are now available.',
      country: 'CN',
      location: "Bao'an District, Shenzhen, Guangdong, CN",
      rating: 4.7,
      reviewCount: 20411,
      salesCount: 350000,
      followerCount: 968,
      listingCount: 42,
      joinedYear: 2025,
    });
    expect(seller?.rating).not.toBe(3.2);
    expect(seller?.reviewCount).not.toBe(122);
    expect(seller?.metadata).toMatchObject({
      badges: ['Star store'],
      salesDisplay: '350K+ sold',
      joinedDisplay: 'Store joined Temu 1 year ago',
    });
    expect(SellerDetailSchema.safeParse(seller).success).toBe(true);
    expect(result.sourceUrl).toBe(SELLER_URL);
    expect(result.completeness).toBe(1);
    expect(result.warnings).toEqual([]);
  });

  it('reads the canonical -m- URL as the store identity and shop link', async () => {
    const result: SellerResult = await temuAdapter.extractSellerDetail(
      sellerFixture('https://www.temu.com/sg/tg-speakerpop-m-634418221025002.html'),
    );

    expect(result.data[0]).toMatchObject({
      externalId: SELLER_ID,
      shopUrl: 'https://www.temu.com/sg/tg-speakerpop-m-634418221025002.html',
    });
  });

  it('falls back to embedded JSON-LD when the store header has not hydrated', async () => {
    const document = sellerFixture();
    document.querySelector('[data-store-header]')?.removeAttribute('data-store-header');
    document.querySelector('[data-store-name]')?.remove();
    document.querySelector('[data-store-logo]')?.remove();
    document.querySelector('[data-store-rating]')?.remove();
    document.querySelector('[data-store-review-count]')?.remove();

    const result: SellerResult = await temuAdapter.extractSellerDetail(document);

    expect(result.data[0]).toMatchObject({
      externalId: SELLER_ID,
      name: 'TG SpeakerPop',
      rating: 4.7,
      reviewCount: 20411,
      location: "Bao'an District, Shenzhen, Guangdong, CN",
    });
    expect(result.data[0]?.logoUrl).toContain('img.kwcdn.com');
    expect(SellerDetailSchema.safeParse(result.data[0]).success).toBe(true);
  });

  it('returns an empty result with a warning when the store id cannot be proven', async () => {
    const document = sellerFixture('https://www.temu.com/mall.html');
    document.querySelector('[data-store-header]')?.removeAttribute('data-store-id');
    document.querySelector('link[rel="canonical"]')?.remove();
    document.querySelector('meta[property="og:url"]')?.remove();
    document.querySelector('script[type="application/ld+json"]')?.remove();

    const result: SellerResult = await temuAdapter.extractSellerDetail(document);

    expect(result.data).toEqual([]);
    expect(result.completeness).toBe(0);
    expect(result.warnings.join(' ')).toMatch(/store id/i);
  });
});

describe('TemuAdapter review extraction', () => {
  it('extracts ratings, content and dates from review cards', async () => {
    const result: ReviewResult = await temuAdapter.extractReviews(reviewsFixture());

    expect(result.data).toHaveLength(3);
    expect(result.data[0]).toMatchObject({
      listingId: '601099500002',
      externalId: 'rvw-1001',
      rating: 5,
      content: 'The glaze is beautiful and the mug feels sturdy in the hand.',
      country: 'US',
      createdAt: '2026-01-15T00:00:00.000Z',
    });
    expect(result.data[1]?.rating).toBe(4);
    expect(result.data[2]?.rating).toBe(5);
    expect(result.data[2]?.language).toBe('en');
    expect(result.data.every((review) => review.collectedAt.length > 0)).toBe(true);
    expect(result.data.every((review) => NormalizedReviewSchema.safeParse(review).success)).toBe(
      true,
    );
  });

  it('navigates a product page to its review document once', async () => {
    const result: ReviewResult = await temuAdapter.extractReviews(productFixture());

    expect(result.data).toEqual([]);
    expect(result.nextUrl).toBe('https://www.temu.com/goods/601099500002/reviews');
  });

  it('skips an incomplete review and records a warning', async () => {
    const result: ReviewResult = await temuAdapter.extractReviews(reviewsFixture());

    expect(result.data.some((review) => review.externalId === 'rvw-1004')).toBe(false);
    expect(result.warnings.join(' ')).toMatch(/rating/i);
    expect(result.data.every((review) => review.rating >= 0 && review.rating <= 5)).toBe(true);
    expect(result.completeness).toBeLessThan(1);
  });

  it('derives the listing id from the canonical product URL', async () => {
    const document = reviewsFixture();
    document.querySelector('[data-listing-id]')?.removeAttribute('data-listing-id');

    const result: ReviewResult = await temuAdapter.extractReviews(document);

    expect(result.data).toHaveLength(3);
    expect(result.data.every((review) => review.listingId === '601099500002')).toBe(true);
    expect(result.data.every((review) => !review.listingId.includes('http'))).toBe(true);
  });

  it('derives the listing id from a canonical -g- product URL', async () => {
    const document = reviewsFixture();
    document.querySelector('[data-listing-id]')?.removeAttribute('data-listing-id');
    document
      .querySelector('link[rel="canonical"]')
      ?.setAttribute('href', 'https://www.temu.com/sg/test-mug-g-9100000002.html');

    const result: ReviewResult = await temuAdapter.extractReviews(document);

    expect(result.data).toHaveLength(3);
    expect(result.data.every((review) => review.listingId === '9100000002')).toBe(true);
  });

  it('skips unjoinable reviews when no real product id can be proven', async () => {
    const document = reviewsFixture();
    document.querySelector('[data-listing-id]')?.removeAttribute('data-listing-id');
    document.querySelector('link[rel="canonical"]')?.remove();

    const result: ReviewResult = await temuAdapter.extractReviews(document);

    expect(result.data).toEqual([]);
    expect(result.completeness).toBe(0);
    expect(result.warnings.join(' ')).toMatch(/listing id/i);
    expect(result.warnings.join(' ')).toMatch(/skipping/i);
  });

  it('never emits a page URL as listingId even when the attribute is a URL', async () => {
    const document = reviewsFixture();
    document.querySelector('[data-listing-id]')?.setAttribute('data-listing-id', REVIEWS_URL);
    document.querySelector('link[rel="canonical"]')?.remove();

    const result: ReviewResult = await temuAdapter.extractReviews(document);

    expect(result.data).toEqual([]);
    expect(result.data.some((review) => review.listingId === REVIEWS_URL)).toBe(false);
    expect(result.warnings.join(' ')).toMatch(/listing id/i);
  });
});

describe('TemuAdapter error pages', () => {
  it('rejects a captcha page with a retryable CAPTCHA error', async () => {
    const captured = fixture('captcha.html', CAPTCHA_URL);

    await expect(temuAdapter.extractListingDetail(captured)).rejects.toMatchObject({
      code: 'CAPTCHA',
      retryable: true,
    });
  });

  it('rejects a forbidden page with a non-retryable FORBIDDEN error', async () => {
    const forbidden = fixture('forbidden.html', FORBIDDEN_URL);

    await expect(temuAdapter.extractSearchResults(forbidden)).rejects.toMatchObject({
      code: 'FORBIDDEN',
      retryable: false,
    });
  });

  it('rejects a login wall with a non-retryable BLOCKED error', async () => {
    const login = fixture('login.html', LOGIN_URL);

    await expect(temuAdapter.extractSearchResults(login)).rejects.toMatchObject({
      code: 'BLOCKED',
      retryable: false,
    });
  });

  it('rejects a rate-limited page with a non-retryable RATE_LIMITED error', async () => {
    const document = fixture('forbidden.html', RATE_LIMITED_URL);
    document.title = '429 Too Many Requests | Temu';
    document.querySelector('h1')?.replaceChildren('Too Many Requests');

    await expect(temuAdapter.extractSearchResults(document)).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      retryable: false,
    });
  });

  it('rejects reviews on a blocked page without fabricating records', async () => {
    const captured = fixture('captcha.html', CAPTCHA_URL);

    await expect(temuAdapter.extractReviews(captured)).rejects.toMatchObject({
      code: 'CAPTCHA',
    });
  });
});
