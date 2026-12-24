/**
 * Amazon adapter parser and detection tests.
 *
 * The HTML fragments below are the real excerpts captured on 2026-12-12 from
 * `https://www.amazon.com/s?k=ceramic+mug` and
 * `https://www.amazon.com/dp/B0DCGLKZCQ` (recorded with the probe in
 * `.social-captures/amazon-dom.json`), plus the localized values the same
 * session rendered before the `lc-main=en_US` override. They are intentionally
 * not hand-drawn "happy path" fixtures: sponsored cards, duplicate price text,
 * `/clp/` canonicals and block pages are all represented.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  ListingDetailSchema,
  NormalizedListingSchema,
  NormalizedReviewSchema,
  SellerDetailSchema,
  type SellerDetail,
} from '@openscout/contracts';
import { isAppError } from '@openscout/shared';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { assertManifestConformance } from '../../runtime/kit/testing/index.ts';
import { AMAZON_MANIFEST } from './manifest.ts';

import {
  AMAZON_CAPABILITIES,
  AMAZON_MAX_SEARCH_ITEMS,
  AmazonAdapter,
  amazonAdapter,
  detectAmazonBlockReason,
  detectAmazonPageType,
  parseAmazonPrice,
  parseAmazonRating,
  parseAmazonReviewCount,
  parseAmazonReviewDate,
} from './page.ts';

const SEARCH_URL = 'https://www.amazon.com/s?k=ceramic+mug';
const SELLER_ID = 'A298HLTSQGKDEB';
const SELLER_URL = `https://www.amazon.com/sp?seller=${SELLER_ID}`;
const PRODUCT_URL = 'https://www.amazon.com/dp/B0DCGLKZCQ';
const ASIN = 'B0DCGLKZCQ';
const REVIEWS_ASIN = 'B0AMZREV01';
const REVIEWS_URL = `https://www.amazon.com/product-reviews/${REVIEWS_ASIN}`;
const REVIEWS_NEXT_URL = `https://www.amazon.com/product-reviews/${REVIEWS_ASIN}?pageNumber=2`;
const SIGNIN_URL =
  'https://www.amazon.com/ap/signin?openid.return_to=https%3A%2F%2Fwww.amazon.com%2Fproduct-reviews%2F' +
  REVIEWS_ASIN;
const PRODUCT_TITLE =
  'NOVA CERAMICS Coffee Tumbler – Travel Mug - On the Go Coffee Mug – Microwave & Dishwasher Safe Green Coffee Tumbler - Gifts For Women Men Him Her – 16oz – Monsoon';

function page(body: string, url: string, title = 'Amazon.com'): Document {
  return new JSDOM(
    `<!doctype html><html lang="en-us"><head><title>${title}</title><meta charset="utf-8"></head><body>${body}</body></html>`,
    { url },
  ).window.document;
}

/**
 * Loads the sanitized real reviews capture.
 *
 * The raw archived Amazon page lives under the gitignored
 * `.social-captures/amazon/` directory; the committed fixture keeps its card,
 * rating, date, title, body and pagination structure while replacing all
 * review text, reviewer names and URLs.
 */
function reviewFixture(url = REVIEWS_URL): Document {
  const path = [process.cwd(), resolve(process.cwd(), '../..')]
    .map((root) => resolve(root, 'tests/fixtures/marketplace/amazon/reviews.html'))
    .find((candidate) => existsSync(candidate));
  if (path === undefined) {
    throw new Error('Amazon reviews fixture is missing');
  }
  return new JSDOM(readFileSync(path, 'utf8'), { url }).window.document;
}

function sellerFixture(url = SELLER_URL): Document {
  const path = [process.cwd(), resolve(process.cwd(), '../..')]
    .map((root) => resolve(root, 'tests/fixtures/marketplace/amazon/seller.html'))
    .find((candidate) => existsSync(candidate));
  if (path === undefined) {
    throw new Error('Amazon seller fixture is missing');
  }
  return new JSDOM(readFileSync(path, 'utf8'), { url }).window.document;
}

function repoFile(path: string): string {
  const file = [process.cwd(), resolve(process.cwd(), '../..')]
    .map((root) => resolve(root, path))
    .find((candidate) => existsSync(candidate));
  if (file === undefined) {
    throw new Error(`Repository file is missing: ${path}`);
  }
  return readFileSync(file, 'utf8');
}

const CAPABILITY_KEYS = [
  'searchProducts',
  'getProductDetail',
  'getSellerDetail',
  'getReviews',
  'getSearchMetrics',
  'getSalesMetrics',
] as const;

function parseCapabilityBooleans(block: string): Record<string, boolean> {
  const parsed: Record<string, boolean> = {};
  for (const key of CAPABILITY_KEYS) {
    const match = new RegExp(`\\b${key}:\\s*(true|false)\\b`).exec(block);
    if (match?.[1] !== undefined) {
      parsed[key] = match[1] === 'true';
    }
  }
  return parsed;
}

function escaped(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const REAL_CARD_PRICE = `<span class="a-price" data-a-size="xl" data-a-color="base"><span class="a-offscreen">$34.99</span><span aria-hidden="true"><span class="a-price-symbol">$</span><span class="a-price-whole">34<span class="a-price-decimal">.</span></span><span class="a-price-fraction">99</span></span></span>`;

const REAL_REVIEWS_BLOCK = `<div data-cy="reviews-block" class="a-section a-spacing-none a-spacing-top-micro"><div class="a-row a-size-small"><span aria-hidden="true" class="a-size-small a-color-base">4.3</span><span class="a-declarative" data-action="a-popover"><a aria-label="4.3 out of 5 stars, rating details" href="javascript:void(0)" role="button" class="a-popover-trigger a-declarative mvt-review-star-mini-popover"><i data-cy="reviews-ratings-slot" aria-hidden="true" class="a-icon a-icon-star-mini a-star-mini-4-5"><span class="a-icon-alt">4.3 out of 5 stars</span></i></a></span> <a class="a-link-normal s-underline-text s-underline-link-text s-link-style" aria-label="3,457 ratings" href="#customerReviews"><span class="a-size-base">(3.4K)</span></a></div></div>`;

function titleRecipe(asin: string, title: string): string {
  return `<div data-cy="title-recipe"><a class="a-link-normal s-line-clamp-2" href="/NOVA-CERAMICS-Coffee-Tumbler-Dishwasher/dp/${asin}/ref=sr_1_1"><h2 class="a-size-base-plus a-spacing-none a-color-base a-text-normal"><span>${escaped(title)}</span></h2></a></div>`;
}

function card(asin: string, inner: string): string {
  return `<div role="listitem" data-asin="${asin}" data-index="2" data-component-type="s-search-result" class="sg-col-4-of-24 s-result-item s-asin"><div class="sg-col-inner"><div class="puis-card-container s-card-container">${inner}</div></div></div>`;
}

function searchCard(
  asin: string,
  title: string,
  price = REAL_CARD_PRICE,
  reviews = REAL_REVIEWS_BLOCK,
  image = 'https://m.media-amazon.com/images/I/71wbHduX9UL._AC_UL320_.jpg',
): string {
  return card(
    asin,
    `${titleRecipe(asin, title)}${price}${reviews}<img class="s-image" src="${image}" srcset="${image} 1x, ${image} 2x">`,
  );
}

function searchPage(cards: string[], nextHref?: string): Document {
  const next =
    nextHref === undefined
      ? '<span class="s-pagination-item s-pagination-next s-pagination-disabled">Next</span>'
      : `<a class="s-pagination-item s-pagination-next s-pagination-button" href="${nextHref}" aria-label="Go to next page">Next</a>`;
  return page(
    `<div data-component-type="s-search-results"><div class="s-main-slot s-result-list">${cards.join(
      '',
    )}</div><div class="s-pagination-container">${next}</div></div>`,
    SEARCH_URL,
    'Amazon.com : ceramic mug',
  );
}

const LOCALIZED_CARD = searchCard(
  'B0FR1FDNSV',
  'JMCRATE Espresso Porcelain Hand-Painted Dining Green',
  '<span class="a-price" data-a-size="xl"><span class="a-offscreen">JPY 5,659</span><span aria-hidden="true"><span class="a-price-symbol">JPY</span><span class="a-price-whole">5,659</span></span></span>',
  '<div data-cy="reviews-block"><i class="a-icon a-icon-star-mini"><span class="a-icon-alt">4.3 颗星，最多 5 颗星</span></i><a class="a-link-normal s-underline-text" aria-label="3,457 评论" href="#customerReviews"><span>(3.4K)</span></a></div>',
);

const SPONSORED_CARD = card(
  'B0TESTSPON',
  `<div data-cy="title-recipe"><a href="/Sponsored/dp/B0TESTSPON"><h2><span>Sponsored ceramic mug</span></h2></a></div><span class="puis-sponsored-label-text">Sponsored</span>`,
);

function baseDetailHtml(extra = '', productTitle = PRODUCT_TITLE): string {
  return `
    <link rel="canonical" href="https://www.amazon.com/clp/${ASIN}">
    <input type="hidden" id="ASIN" name="ASIN" value="${ASIN}">
    <input type="hidden" id="currencyOfPreference" name="currencyOfPreference" value="USD">
    <span id="productTitle" class="a-size-large product-title-word-break">        ${escaped(productTitle)}       </span>
    <div id="corePrice_feature_div">${REAL_CARD_PRICE}</div>
    <span id="acrPopover" class="reviewCountTextLinkedHistogram noUnderline" title="4.3 out of 5 stars"><span class="a-declarative"><a href="javascript:void(0)" role="button" class="a-popover-trigger"><span aria-hidden="true" class="a-size-small a-color-base"> 4.3 </span><i class="a-icon a-icon-star-mini a-star-mini-4-5"><span class="a-icon-alt">4.3 out of 5 stars</span></i></a></span></span>
    <span id="acrCustomerReviewText" aria-label="3,457 Reviews" class="a-size-small">(3,457)</span>
    <div id="merchantInfoFeature_feature_div"><div class="offer-display-feature-text"><div class="offer-display-feature-text a-spacing-none odf-truncation-popover"><a href="/gp/help/seller/at-a-glance.html/ref=dp_merchant_link?ie=UTF8&amp;seller=A298HLTSQGKDEB&amp;asin=${ASIN}&amp;ref_=dp_merchant_link&amp;isAmazonFulfilled=1" id="sellerProfileTriggerId" class="a-size-small a-link-normal offer-display-feature-text-message">Nova Blue</a></div><span class="a-declarative" data-action="a-popover">popover</span></div></div>
    <div id="fulfillerInfoFeature_feature_div"><div class="offer-display-feature-text"><div class="offer-display-feature-text a-spacing-none odf-truncation-popover"><span class="a-size-small offer-display-feature-text-message">Amazon</span></div><span class="a-declarative" data-action="a-popover">popover</span></div></div>
    <div id="availability" class="a-section"><span class="a-size-medium a-color-success primary-availability-message"> In Stock </span><br><script type="a-state">{"inStock":true}</script></div>
    <div id="pqv-price-coupon-message">Apply 5% coupon Shop items | Terms</div>
    <div id="imgTagWrapperId"><img id="landingImage" data-old-hires="https://m.media-amazon.com/images/I/71wbHduX9UL._AC_SL1500_.jpg" src="https://m.media-amazon.com/images/I/71wbHduX9UL._AC_SX679_.jpg"></div>
    <div id="altImages"><ul>
      <li class="imageThumbnail"><img src="https://m.media-amazon.com/images/I/71wbHduX9UL._AC_SR38,50_.jpg"></li>
      <li class="imageThumbnail"><img src="https://m.media-amazon.com/images/I/81abcSecond._AC_SR38,50_.jpg"></li>
      <li class="imageThumbnail"><img src="https://m.media-amazon.com/images/I/71Iipfwt51L._AC_SR38,50_.jpg"></li>
    </ul></div>
    <div id="feature-bullets"><ul>
      <li><span class="a-list-item">COMPROMISE FREE TASTE - Our top-grade ceramic travel mugs replicate the coffee shop feel. They keep your drink at the perfect temperature, preserving the pure flavor without any metallic or plastic undertones</span></li>
      <li><span class="a-list-item">CAPACITY &amp; DIMENSIONS - Measuring 5.7 x 3.2 inches / 14.5 x 8.1 cm and holding 16oz</span></li>
      <li><span class="a-list-item">Model 403-B is not a blocked page</span></li>
    </ul></div>
    <div id="wayfinding-breadcrumbs_feature_div"><ul class="a-unordered-list">
      <li><span class="a-list-item"><a class="a-link-normal a-color-tertiary" href="/b?node=1">Home &amp; Kitchen</a></span></li>
      <li><span class="a-list-item"><a class="a-link-normal a-color-tertiary" href="/b?node=2">Kitchen &amp; Dining</a></span></li>
      <li><span class="a-list-item"><a class="a-link-normal a-color-tertiary" href="/b?node=3">Dining &amp; Entertaining</a></span></li>
      <li><span class="a-list-item"><a class="a-link-normal a-color-tertiary" href="/b?node=4">Glassware &amp; Drinkware</a></span></li>
      <li><span class="a-list-item"><a class="a-link-normal a-color-tertiary" href="/b?node=5">Cups, Mugs, &amp; Saucers</a></span></li>
      <li><span class="a-list-item"><a class="a-link-normal a-color-tertiary" href="/b?node=6">Coffee Cups &amp; Mugs</a></span></li>
    </ul></div>
    ${extra}
  `;
}

function detailPage(extra = '', productTitle = PRODUCT_TITLE): Document {
  return page(
    baseDetailHtml(extra, productTitle),
    PRODUCT_URL,
    `Amazon.com | ${productTitle}: Coffee Cups & Mugs`,
  );
}

async function expectBlocked(
  document: Document,
  expected: { code: 'CAPTCHA' | 'FORBIDDEN' | 'RATE_LIMITED' | 'BLOCKED'; reason: string },
): Promise<void> {
  const error = await amazonAdapter.extractSearchResults(document).catch((value: unknown) => value);
  expect(isAppError(error)).toBe(true);
  if (!isAppError(error)) {
    return;
  }
  expect(error.code).toBe(expected.code);
  expect(error.retryable).toBe(false);
  expect(error.context?.['reason']).toBe(expected.reason);
}

describe('AmazonAdapter capabilities', () => {
  it('advertises seller and review extraction alongside search and detail', () => {
    expect(AMAZON_CAPABILITIES).toEqual({
      searchProducts: true,
      getProductDetail: true,
      getSellerDetail: true,
      getReviews: true,
      getSearchMetrics: false,
      getSalesMetrics: false,
    });
    expect(new AmazonAdapter().capabilities).toEqual(AMAZON_CAPABILITIES);
  });

  it('keeps the manifest and web capability copies in agreement', () => {
    expect(AMAZON_MANIFEST.capabilities).toEqual({
      'marketplace.search': true,
      'marketplace.productDetail': true,
      'marketplace.sellerDetail': true,
      'marketplace.reviews': true,
    });

    const web = repoFile('apps/desktop/frontend/src/features/settings/platform-settings.tsx');
    const amazon = web.indexOf("key: 'amazon'");
    const webStart = web.indexOf('capabilities: {', amazon);
    const webEnd = web.indexOf('}', webStart);
    expect(amazon).toBeGreaterThan(-1);
    expect(webStart).toBeGreaterThan(amazon);
    expect(webEnd).toBeGreaterThan(webStart);
    expect(parseCapabilityBooleans(web.slice(webStart, webEnd))).toEqual(AMAZON_CAPABILITIES);
  });
});

describe('Amazon price, rating and review-count parsers', () => {
  it('parses USD, JPY without a space, ￥ and comma-decimal prices', () => {
    expect(parseAmazonPrice('$34.99')).toEqual({ amount: 34.99, currency: 'USD' });
    expect(parseAmazonPrice('JPY5,659')).toEqual({ amount: 5659, currency: 'JPY' });
    expect(parseAmazonPrice('JPY 5,659')).toEqual({ amount: 5659, currency: 'JPY' });
    expect(parseAmazonPrice('￥5,659')).toEqual({ amount: 5659, currency: 'CNY' });
    expect(parseAmazonPrice('￥5,659', 'JPY')).toEqual({ amount: 5659, currency: 'JPY' });
    expect(parseAmazonPrice('€24,50')).toEqual({ amount: 24.5, currency: 'EUR' });
    expect(parseAmazonPrice('$1,234.56')).toEqual({ amount: 1234.56, currency: 'USD' });
    expect(parseAmazonPrice('US$19.999')).toEqual({ amount: 19.999, currency: 'USD' });
  });

  it('rejects ranges, percentages and text without a currency signal', () => {
    expect(parseAmazonPrice('$12.99 - $24.99')).toBeUndefined();
    expect(parseAmazonPrice('Save 20% off')).toBeUndefined();
    expect(parseAmazonPrice('34.99')).toBeUndefined();
    expect(parseAmazonPrice('')).toBeUndefined();
  });

  it('parses English and Chinese rating copy without taking review counts', () => {
    expect(parseAmazonRating('4.3 out of 5 stars')).toBe(4.3);
    expect(parseAmazonRating('4.3 out of 5 stars, rating details')).toBe(4.3);
    expect(parseAmazonRating('4.3 颗星，最多 5 颗星')).toBe(4.3);
    expect(parseAmazonRating('4.3 星')).toBe(4.3);
    expect(parseAmazonRating('4.3')).toBe(4.3);
    expect(parseAmazonRating('3,457 ratings')).toBeUndefined();
    expect(parseAmazonRating('4.3 out of 10')).toBeUndefined();
  });

  it('prefers explicit review counts over abbreviated text', () => {
    expect(parseAmazonReviewCount('3,457 ratings')).toBe(3457);
    expect(parseAmazonReviewCount('3,457 评论')).toBe(3457);
    expect(parseAmazonReviewCount('(3.4K)')).toBe(3400);
    expect(parseAmazonReviewCount('(250)')).toBe(250);
    expect(parseAmazonReviewCount('4.3 out of 5 stars, rating details')).toBeUndefined();
    expect(parseAmazonReviewCount('5 stars')).toBeUndefined();
  });
});

describe('Amazon page detection', () => {
  it('classifies search and product paths, including locale and slug forms', () => {
    expect(detectAmazonPageType(SEARCH_URL)).toBe('search');
    expect(detectAmazonPageType('https://www.amazon.com/-/zh/s?k=ceramic+mug')).toBe('search');
    expect(detectAmazonPageType(PRODUCT_URL)).toBe('listing');
    expect(detectAmazonPageType('https://amazon.com/gp/product/B0DCGLKZCQ')).toBe('listing');
    expect(detectAmazonPageType('https://www.amazon.com/gp/aw/d/B0DCGLKZCQ')).toBe('listing');
    expect(detectAmazonPageType('https://www.amazon.com/-/zh/dp/B0DCGLKZCQ')).toBe('listing');
    expect(
      detectAmazonPageType('https://www.amazon.com/Slug-Before-ASIN/dp/B0DCGLKZCQ/ref=x'),
    ).toBe('listing');
  });

  it('classifies dedicated review paths without stealing search or detail', () => {
    expect(detectAmazonPageType(`https://www.amazon.com/product-reviews/${REVIEWS_ASIN}`)).toBe(
      'reviews',
    );
    expect(detectAmazonPageType(`https://www.amazon.com/gp/customer-reviews/${REVIEWS_ASIN}`)).toBe(
      'reviews',
    );
    expect(detectAmazonPageType('https://www.amazon.com/customer-reviews')).toBe('reviews');
    expect(
      detectAmazonPageType(
        `https://www.amazon.com/Echo-Dot/product-reviews/${REVIEWS_ASIN}/ref=cm_cr_arp_d_paging_btm`,
      ),
    ).toBe('reviews');
    expect(
      detectAmazonPageType(
        `https://www.amazon.com/gp/customer-reviews/R1AMZTEST001?ASIN=${REVIEWS_ASIN}`,
      ),
    ).toBe('reviews');
    expect(
      detectAmazonPageType(`https://www.amazon.com/-/zh/product-reviews/${REVIEWS_ASIN}`),
    ).toBe('reviews');

    // Review pages have their own page type; they must not leak into the
    // search or detail selectors.
    expect(detectAmazonPageType(SEARCH_URL)).toBe('search');
    expect(detectAmazonPageType(PRODUCT_URL)).toBe('listing');
  });

  it('classifies /sp, /stores and /seller storefronts as seller', () => {
    expect(detectAmazonPageType(SELLER_URL)).toBe('seller');
    expect(detectAmazonPageType('https://www.amazon.com/sp')).toBe('seller');
    expect(detectAmazonPageType('https://www.amazon.com/seller/A298HLTSQGKDEB')).toBe('seller');
    expect(detectAmazonPageType('https://www.amazon.com/stores/NOVA/page/1')).toBe('seller');
    expect(detectAmazonPageType('https://www.amazon.com/-/zh/sp?seller=A298HLTSQGKDEB')).toBe(
      'seller',
    );

    // Seller classification must not steal product, review or search pages.
    expect(detectAmazonPageType(PRODUCT_URL)).toBe('listing');
    expect(detectAmazonPageType(REVIEWS_URL)).toBe('reviews');
    expect(detectAmazonPageType(SEARCH_URL)).toBe('search');
  });

  it('stays unknown for ccTLD, lookalike and unsupported paths', () => {
    expect(detectAmazonPageType('https://www.amazon.co.jp/dp/B0DCGLKZCQ')).toBe('unknown');
    expect(detectAmazonPageType('https://www.amazon.co.jp/product-reviews/B0CX1J2WGV')).toBe(
      'unknown',
    );
    expect(detectAmazonPageType('https://not-amazon.com/dp/B0DCGLKZCQ')).toBe('unknown');
    expect(detectAmazonPageType('https://www.amazon.com/')).toBe('unknown');
  });

  it('falls back to rendered landmarks when the URL is ambiguous', () => {
    const search = searchPage([searchCard(ASIN, PRODUCT_TITLE)]);
    const detail = detailPage();
    const seller = sellerFixture();
    expect(detectAmazonPageType('https://www.amazon.com/', search)).toBe('search');
    expect(detectAmazonPageType('https://www.amazon.com/', detail)).toBe('listing');
    expect(detectAmazonPageType('https://www.amazon.com/stores/NOVA/page/1', seller)).toBe(
      'seller',
    );
  });
});

describe('Amazon search extraction', () => {
  it('extracts organic/unknown and sponsored cards with page slot positions and canonical /dp/ URLs', async () => {
    const document = searchPage(
      [
        searchCard(ASIN, PRODUCT_TITLE),
        SPONSORED_CARD,
        searchCard('B0D8LJBR3G', '15.5oz Large Heavyweight Ceramic Mug, Reactive (Light Green)'),
      ],
      '/s?k=ceramic+mug&page=2&xpid=oiYs3NNbTtL7E&qid=1797090586&ref=sr_pg_1',
    );

    const result = await amazonAdapter.extractSearchResults(document);
    expect(result.sourceUrl).toBe(SEARCH_URL);
    expect(result.data).toHaveLength(3);
    expect(result.data.map((item) => item.externalId)).toEqual([ASIN, 'B0TESTSPON', 'B0D8LJBR3G']);
    expect(result.data.map((item) => item.searchPosition)).toEqual([1, 2, 3]);
    expect(result.data.map((item) => item.searchResultType)).toEqual([
      'unknown',
      'sponsored',
      'unknown',
    ]);
    expect(result.data.map((item) => item.rankKind)).toEqual([
      'search_position',
      'search_position',
      'search_position',
    ]);
    expect(result.nextUrl).toBe(
      'https://www.amazon.com/s?k=ceramic+mug&page=2&xpid=oiYs3NNbTtL7E&qid=1797090586&ref=sr_pg_1',
    );

    const mug = result.data[0];
    expect(mug).toMatchObject({
      platform: 'amazon',
      title: PRODUCT_TITLE,
      url: `https://www.amazon.com/dp/${ASIN}`,
      price: { amount: 34.99, currency: 'USD' },
      rating: 4.3,
      reviewCount: 3457,
      searchPosition: 1,
      searchResultType: 'unknown',
    });
    expect(mug?.images).toEqual(['https://m.media-amazon.com/images/I/71wbHduX9UL._AC_UL320_.jpg']);
    expect(mug?.attributes).toEqual({ asin: ASIN });
    expect(mug?.source.sourceUrl).toBe(SEARCH_URL);
    expect(NormalizedListingSchema.safeParse(mug).success).toBe(true);

    const sponsored = result.data[1];
    expect(sponsored).toMatchObject({
      platform: 'amazon',
      externalId: 'B0TESTSPON',
      title: 'Sponsored ceramic mug',
      url: 'https://www.amazon.com/dp/B0TESTSPON',
      searchPosition: 2,
      searchResultType: 'sponsored',
    });
    expect(NormalizedListingSchema.safeParse(sponsored).success).toBe(true);
    expect(result.data[2]?.url).toBe('https://www.amazon.com/dp/B0D8LJBR3G');
    expect(result.completeness).toBeGreaterThan(0.8);
    expect(amazonAdapter.searchPagination?.(document)).toMatchObject({
      mode: 'next',
      nextUrl: expect.stringContaining('page=2'),
    });
  });

  it('keeps the first observed slot when a duplicate card is skipped', async () => {
    const document = searchPage([
      searchCard(ASIN, PRODUCT_TITLE),
      searchCard(ASIN, PRODUCT_TITLE),
      SPONSORED_CARD,
    ]);

    const result = await amazonAdapter.extractSearchResults(document);
    expect(result.data.map((item) => item.externalId)).toEqual([ASIN, 'B0TESTSPON']);
    expect(result.data.map((item) => item.searchPosition)).toEqual([1, 3]);
    expect(result.data.map((item) => item.searchResultType)).toEqual(['unknown', 'sponsored']);
  });

  it('omits a price range instead of picking one end', async () => {
    const rangeCard = searchCard(
      'B0RANGE123',
      'Range priced mug',
      '<span class="a-price"><span class="a-offscreen">$12.99 - $24.99</span><span aria-hidden="true"><span class="a-price-symbol">$</span><span class="a-price-whole">12<span class="a-price-decimal">.</span></span><span class="a-price-fraction">99</span></span></span>',
    );
    const result = await amazonAdapter.extractSearchResults(searchPage([rangeCard]));

    expect(result.data[0]?.price).toBeUndefined();
    expect(result.warnings.join(' ')).toMatch(/price/i);
  });

  it('parses localized JPY and Chinese review copy on a search card', async () => {
    const result = await amazonAdapter.extractSearchResults(searchPage([LOCALIZED_CARD]));

    const card = result.data[0];
    expect(card).toMatchObject({
      externalId: 'B0FR1FDNSV',
      price: { amount: 5659, currency: 'JPY' },
      rating: 4.3,
      reviewCount: 3457,
      url: 'https://www.amazon.com/dp/B0FR1FDNSV',
    });
  });

  it('reports an explicit empty-results page as a valid empty search', async () => {
    const document = page(
      `<div data-component-type="s-search-results"><div class="s-main-slot"><div class="s-result-item s-flex-full-width">No results for your search query. Try checking your spelling or use more general terms</div></div></div>`,
      'https://www.amazon.com/s?k=zzzzqqqqxxxxnonexistentproduct',
      'Amazon.com : zzzzqqqqxxxxnonexistentproduct',
    );

    const result = await amazonAdapter.extractSearchResults(document);
    expect(result.data).toEqual([]);
    expect(result.completeness).toBe(0);
    expect(result.warnings).toEqual([]);
    expect(result.done).toBe(true);
    expect(amazonAdapter.searchPagination?.(document)).toEqual({ mode: 'none' });
  });

  it('caps a search at 60 organic cards and warns', async () => {
    const cards = Array.from({ length: 65 }, (_, index) =>
      searchCard(`B${String(index).padStart(9, '0')}`, `Ceramic mug ${index}`),
    );
    const result = await amazonAdapter.extractSearchResults(searchPage(cards));

    expect(result.data).toHaveLength(AMAZON_MAX_SEARCH_ITEMS);
    expect(result.warnings).toContain(`search: capped at ${AMAZON_MAX_SEARCH_ITEMS} results`);
  });

  it('drops foreign pagination links instead of navigating off Amazon', () => {
    const document = searchPage([searchCard(ASIN, PRODUCT_TITLE)], 'https://evil.example/s?page=2');
    expect(amazonAdapter.searchPagination?.(document)).toEqual({ mode: 'none' });
  });
});

describe('Amazon review date parser', () => {
  it('reads the explicit country and normalizes English dates to UTC noon', () => {
    expect(parseAmazonReviewDate('Reviewed in the United States 🇺🇸 on December 13, 2022')).toEqual({
      createdAt: '2022-12-13T12:00:00.000Z',
      country: 'United States',
    });
    expect(parseAmazonReviewDate('Reviewed in Canada on November 2, 2023')).toEqual({
      createdAt: '2023-11-02T12:00:00.000Z',
      country: 'Canada',
    });
    expect(parseAmazonReviewDate('Reviewed in the United Kingdom 🇬🇧 on January 18, 2024')).toEqual({
      createdAt: '2024-01-18T12:00:00.000Z',
      country: 'United Kingdom',
    });
  });

  it('reads Chinese, bare and ISO dates without requiring "Reviewed in"', () => {
    expect(parseAmazonReviewDate('2022年12月13日在美国评论')).toEqual({
      createdAt: '2022-12-13T12:00:00.000Z',
      country: '美国',
    });
    expect(parseAmazonReviewDate('2022年12月13日')).toEqual({
      createdAt: '2022-12-13T12:00:00.000Z',
    });
    expect(parseAmazonReviewDate('December 13, 2022')).toEqual({
      createdAt: '2022-12-13T12:00:00.000Z',
    });
    expect(parseAmazonReviewDate('2022-12-13')).toEqual({
      createdAt: '2022-12-13T12:00:00.000Z',
    });
  });

  it('never invents a date from missing or impossible input', () => {
    expect(parseAmazonReviewDate(undefined)).toBeUndefined();
    expect(parseAmazonReviewDate('')).toBeUndefined();
    expect(
      parseAmazonReviewDate('Reviewed in the United States on February 31, 2022'),
    ).toBeUndefined();
    expect(parseAmazonReviewDate('2022年2月31日')).toBeUndefined();
  });
});

describe('Amazon seller extraction', () => {
  it('extracts the seller profile, feedback, about and business address', async () => {
    const result = await amazonAdapter.extractSellerDetail(sellerFixture());

    expect(result.data).toHaveLength(1);
    const seller: SellerDetail | undefined = result.data[0];
    expect(seller).toMatchObject({
      id: `amazon-seller-${SELLER_ID}`,
      platformId: 'amazon',
      externalId: SELLER_ID,
      name: 'Nova Blue',
      shopUrl: `https://www.amazon.com/sp?seller=${SELLER_ID}`,
      description: 'Nova Blue 竭诚为每位买家提供高标准的客户服务。',
      location: 'Shelton Street, 71-75, LONDON, London, WC2H 9JQ, GB',
      country: 'GB',
      rating: 4.8,
      reviewCount: 78,
    });
    expect(seller?.metadata).toMatchObject({
      positiveFeedbackPercent: 96,
      ratingPeriod: '12 个月',
      businessName: 'Novax Systems Limited',
      businessAddress: 'Shelton Street, 71-75, LONDON, London, WC2H 9JQ, GB',
    });
    expect(seller?.logoUrl).toBeUndefined();
    expect(SellerDetailSchema.safeParse(seller).success).toBe(true);
    expect(result.sourceUrl).toBe(SELLER_URL);
    expect(result.completeness).toBe(1);
    expect(result.warnings.join(' ')).toMatch(/logo/i);
    expect(result.warnings.join(' ')).not.toMatch(/rating|review count|location|description/i);
  });

  it('keeps a real seller logo when the header renders one', async () => {
    const document = sellerFixture();
    document
      .querySelector('#seller-info-card')
      ?.insertAdjacentHTML(
        'afterbegin',
        '<img class="seller-logo" src="https://m.media-amazon.com/images/I/seller-logo._AC_SL1500_.jpg" />',
      );

    const result = await amazonAdapter.extractSellerDetail(document);

    expect(result.data[0]?.logoUrl).toBe(
      'https://m.media-amazon.com/images/I/seller-logo._AC_SL1500_.jpg',
    );
    expect(result.warnings.join(' ')).not.toMatch(/logo/i);
  });

  it('reads English business labels and a VAT row when present', async () => {
    const document = sellerFixture();
    const details = document.querySelector('#page-section-detail-seller-info');
    details?.replaceChildren();
    details?.insertAdjacentHTML(
      'beforeend',
      `<div class="a-row"><span class="a-text-bold">Business Name:</span><span>Nova Blue Trading Ltd</span></div>
       <div class="a-row"><span class="a-text-bold">VAT Number:</span><span>GB123456789</span></div>
       <div class="a-row"><span class="a-text-bold">Business Address:</span></div>
       <div class="a-row indent-left"><span>10 Downing Street</span></div>
       <div class="a-row indent-left"><span>London</span></div>
       <div class="a-row indent-left"><span>GB</span></div>`,
    );

    const result = await amazonAdapter.extractSellerDetail(document);

    expect(result.data[0]).toMatchObject({
      location: '10 Downing Street, London, GB',
      country: 'GB',
    });
    expect(result.data[0]?.metadata).toMatchObject({
      businessName: 'Nova Blue Trading Ltd',
      vatNumber: 'GB123456789',
    });
  });

  it('still returns identity when optional profile sections are absent', async () => {
    const document = sellerFixture();
    document.querySelector('#seller-info-feedback-summary')?.remove();
    document.querySelector('#seller-feedback-summary-rating')?.remove();
    document.querySelector('#page-section-about-seller')?.remove();
    document.querySelector('#page-section-detail-seller-info')?.remove();

    const result = await amazonAdapter.extractSellerDetail(document);

    expect(result.data).toHaveLength(1);
    expect(result.data[0]).toMatchObject({
      externalId: SELLER_ID,
      name: 'Nova Blue',
      shopUrl: `https://www.amazon.com/sp?seller=${SELLER_ID}`,
    });
    expect(result.data[0]?.rating).toBeUndefined();
    expect(result.data[0]?.reviewCount).toBeUndefined();
    expect(result.data[0]?.description).toBeUndefined();
    expect(result.data[0]?.location).toBeUndefined();
    expect(result.warnings.join(' ')).toMatch(/rating/i);
    expect(result.warnings.join(' ')).toMatch(/location/i);
  });

  it('falls back to a data-seller-id hook when no link carries the id', async () => {
    const document = sellerFixture('https://www.amazon.com/stores/NOVA/page/1');
    document.querySelector('#seller-info-storefront-link')?.remove();
    document.querySelector('#seller-info-card')?.setAttribute('data-seller-id', SELLER_ID);

    const result = await amazonAdapter.extractSellerDetail(document);

    expect(result.data[0]).toMatchObject({
      externalId: SELLER_ID,
      shopUrl: `https://www.amazon.com/sp?seller=${SELLER_ID}`,
    });
  });

  it('returns an empty result with a warning when the seller id cannot be proven', async () => {
    const document = sellerFixture('https://www.amazon.com/stores/NOVA/page/1');
    document.querySelector('#seller-info-storefront-link')?.remove();
    document.querySelector('#seller-info-card')?.removeAttribute('data-seller-id');

    const result = await amazonAdapter.extractSellerDetail(document);

    expect(result.data).toEqual([]);
    expect(result.completeness).toBe(0);
    expect(result.warnings.join(' ')).toMatch(/seller id/i);
  });

  it('does not treat the seller page as a blocked page', () => {
    expect(detectAmazonBlockReason(sellerFixture())).toBeUndefined();
  });
});

describe('Amazon reviews extraction', () => {
  it('replays the sanitized real reviews page with ASIN identity and pagination', async () => {
    const adapter = new AmazonAdapter();
    const document = reviewFixture();

    expect(detectAmazonPageType(REVIEWS_URL)).toBe('reviews');
    expect(detectAmazonPageType('https://www.amazon.com/', document)).toBe('reviews');
    expect(adapter.detectPage(REVIEWS_URL, document).pageType).toBe('reviews');

    const result = await adapter.extractReviews(document);
    expect(result.sourceUrl).toBe(REVIEWS_URL);
    expect(result.data).toHaveLength(3);
    expect(result.data.map((review) => review.listingId)).toEqual([
      REVIEWS_ASIN,
      REVIEWS_ASIN,
      REVIEWS_ASIN,
    ]);

    const [first, second, third] = result.data;
    expect(first).toMatchObject({
      externalId: 'R1AMZTEST001',
      rating: 5,
      country: 'United States',
      createdAt: '2022-12-13T12:00:00.000Z',
    });
    expect(first?.content).toContain('Great everyday mug');
    expect(first?.content).toContain('Holds heat well and the handle is comfortable.');

    expect(second).toMatchObject({
      externalId: 'R2AMZTEST002',
      rating: 4,
      country: 'Canada',
      createdAt: '2023-11-02T12:00:00.000Z',
    });
    expect(second?.content).toContain('Nice glaze');
    expect(second?.content).toContain('The color matches the photos');

    expect(third).toMatchObject({
      rating: 3,
      country: 'United Kingdom',
      createdAt: '2024-01-18T12:00:00.000Z',
    });
    // No review id in the container: a deterministic hash replaces it and
    // never becomes the review URL.
    expect(third?.externalId).toMatch(/^review-[0-9a-f]{8}$/);
    expect(third?.content).toContain('Smaller than expected');
    expect(third?.content).toContain('It holds less coffee than I hoped.');

    // The fallback id is derived from ASIN + date + author text, so a fresh
    // replay of the same DOM must mint the same id.
    const replay = await adapter.extractReviews(reviewFixture());
    expect(replay.data[2]?.externalId).toBe(third?.externalId);

    for (const review of result.data) {
      expect(NormalizedReviewSchema.safeParse(review).success).toBe(true);
    }

    expect(result.nextUrl).toBe(REVIEWS_NEXT_URL);
    expect(result.done).toBeUndefined();
    expect(result.warnings.join(' ')).toMatch(/review 4: .*missing rating/);
    expect(result.warnings.join(' ')).toMatch(/review 5: .*missing content/);
    expect(result.warnings.join(' ')).toMatch(/reviews: skipped 2 incomplete review/);
    expect(result.warnings.length).toBeLessThanOrEqual(4);
    expect(result.completeness).toBe(1);
  });

  it('navigates a listing detail to the recent review document before reporting empty', async () => {
    const adapter = new AmazonAdapter();
    const document = detailPage();

    const result = await adapter.extractReviews(document);

    expect(result.data).toEqual([]);
    expect(result.done).toBeUndefined();
    expect(result.nextUrl).toBe(`https://www.amazon.com/product-reviews/${ASIN}?sortBy=recent`);
  });

  it('extracts zh-CN cards with Chinese dates and a class-only rating fallback', async () => {
    const adapter = new AmazonAdapter();
    const document = page(
      `<div id="cm_cr-review_list">
        <div data-hook="review" id="RZH123456789" class="a-section review aok-relative">
          <div data-hook="genome-widget"><span class="a-profile-name">买家甲</span></div>
          <div class="a-row">
            <a class="a-link-normal"><i data-hook="review-star-rating" class="a-icon a-icon-star a-star-5 review-rating"><span class="a-icon-alt">5 颗星，最多 5 颗星</span></i></a>
            <a data-hook="review-title" class="a-size-base a-link-normal review-title"><span>保温很好</span></a>
          </div>
          <span data-hook="review-date" class="a-size-base a-color-secondary review-date">2022年12月13日在美国评论</span>
          <span data-hook="review-body" class="a-size-base review-text review-text-content"><span>手柄握着舒服，早上咖啡还是热的。</span></span>
        </div>
        <div data-hook="review" id="RZH987654321" class="a-section review aok-relative">
          <div data-hook="genome-widget"><span class="a-profile-name">买家乙</span></div>
          <div class="a-row">
            <a class="a-link-normal"><i data-hook="review-star-rating" class="a-icon a-icon-star a-star-4 review-rating" aria-hidden="true"></i></a>
            <a data-hook="review-title" class="a-size-base a-link-normal review-title"><span>一般</span></a>
          </div>
          <span data-hook="review-date" class="a-size-base a-color-secondary review-date">2023年1月5日在日本评论</span>
          <span data-hook="review-body" class="a-size-base review-text review-text-content"><span>容量有点小。</span></span>
        </div>
        <div data-hook="review" id="RZH112233445" class="a-section review aok-relative">
          <div data-hook="genome-widget"><span class="a-profile-name">买家丙</span></div>
          <div class="a-row">
            <a class="a-link-normal"><i data-hook="review-star-rating" class="a-icon a-icon-star a-star-5 review-rating" aria-hidden="true"></i></a>
            <a data-hook="review-title" class="a-size-base a-link-normal review-title"><span>很好</span></a>
          </div>
          <span data-hook="review-date" class="a-size-base a-color-secondary review-date">2023年2月1日在加拿大评论</span>
          <span data-hook="review-body" class="a-size-base review-text review-text-content"><span>第二次购买。</span></span>
        </div>
        <div data-hook="review" id="RZH556677889" class="a-section review aok-relative">
          <div data-hook="genome-widget"><span class="a-profile-name">买家丁</span></div>
          <div class="a-row">
            <a class="a-link-normal"><i data-hook="review-star-rating" class="a-icon a-icon-star a-star-4-5 review-rating" aria-hidden="true"></i></a>
            <a data-hook="review-title" class="a-size-base a-link-normal review-title"><span>不错</span></a>
          </div>
          <span data-hook="review-date" class="a-size-base a-color-secondary review-date">2023年3月1日在英国评论</span>
          <span data-hook="review-body" class="a-size-base review-text review-text-content"><span>价格合适。</span></span>
        </div>
      </div>`,
      REVIEWS_URL,
      '亚马逊：客户评论',
    );

    const result = await adapter.extractReviews(document);
    expect(result.data).toHaveLength(4);
    expect(result.data[0]).toMatchObject({
      externalId: 'RZH123456789',
      listingId: REVIEWS_ASIN,
      rating: 5,
      country: '美国',
      createdAt: '2022-12-13T12:00:00.000Z',
    });
    expect(result.data[0]?.content).toContain('保温很好');
    expect(result.data[0]?.content).toContain('手柄握着舒服');
    expect(result.data[1]).toMatchObject({
      externalId: 'RZH987654321',
      listingId: REVIEWS_ASIN,
      // The icon has no aria/text rating; the stable a-star-4 class wins.
      rating: 4,
      country: '日本',
      createdAt: '2023-01-05T12:00:00.000Z',
    });
    expect(result.data[1]?.content).toContain('容量有点小');
    expect(result.data[2]).toMatchObject({
      externalId: 'RZH112233445',
      rating: 5,
      country: '加拿大',
      createdAt: '2023-02-01T12:00:00.000Z',
    });
    expect(result.data[3]).toMatchObject({
      externalId: 'RZH556677889',
      // `a-star-4-5` carries a half star in the class-only fallback.
      rating: 4.5,
      country: '英国',
      createdAt: '2023-03-01T12:00:00.000Z',
    });
    expect(result.warnings).toEqual([]);
    expect(result.done).toBe(true);
  });

  it('reads the listing ASIN from the product link when the URL has no ASIN segment', async () => {
    const adapter = new AmazonAdapter();
    const result = await adapter.extractReviews(
      reviewFixture('https://www.amazon.com/customer-reviews'),
    );

    expect(result.data).toHaveLength(3);
    expect(result.data.every((review) => review.listingId === REVIEWS_ASIN)).toBe(true);
  });

  it('returns no records when the listing ASIN cannot be determined', async () => {
    const adapter = new AmazonAdapter();
    const document = reviewFixture('https://www.amazon.com/customer-reviews');
    document.querySelector('#cm_cr-product-info')?.remove();

    const result = await adapter.extractReviews(document);
    expect(result.data).toEqual([]);
    expect(result.done).toBe(true);
    expect(result.warnings.join(' ')).toMatch(/cannot determine the listing ASIN/);
  });

  it('supports the newer cr-pagination hook', async () => {
    const adapter = new AmazonAdapter();
    const document = reviewFixture();
    const bar = document.querySelector('#cm_cr-pagination_bar');
    bar?.removeAttribute('id');
    bar?.setAttribute('data-hook', 'cr-pagination');

    const result = await adapter.extractReviews(document);
    expect(result.nextUrl).toBe(REVIEWS_NEXT_URL);
  });

  it('drops an off-host next-page link instead of navigating away', async () => {
    const adapter = new AmazonAdapter();
    const document = reviewFixture();
    document
      .querySelector('#cm_cr-pagination_bar li.a-last a')
      ?.setAttribute('href', 'https://evil.example/product-reviews/B0AMZREV01?pageNumber=2');

    const result = await adapter.extractReviews(document);
    expect(result.nextUrl).toBeUndefined();
    expect(result.done).toBe(true);
  });

  it('bounds warnings when many cards are incomplete', async () => {
    const adapter = new AmazonAdapter();
    const document = reviewFixture();
    const list = document.querySelector('#cm_cr-review_list');
    const template = document.querySelector('#cm_cr-review_list [data-hook="review"]');
    expect(list).not.toBeNull();
    expect(template).not.toBeNull();
    if (list === null || template === null) {
      return;
    }

    for (let index = 0; index < 30; index += 1) {
      const clone = template.cloneNode(true) as Element;
      clone.removeAttribute('id');
      clone.removeAttribute('data-review-id');
      clone.querySelector('[data-hook^="review-star-rating"]')?.closest('a')?.remove();
      clone.querySelector('[data-hook="review-body"]')?.remove();
      list.append(clone);
    }

    const result = await adapter.extractReviews(document);
    expect(result.data).toHaveLength(3);
    // 20 per-card warnings plus the suppression notice plus the summary.
    expect(result.warnings.length).toBeLessThanOrEqual(22);
    expect(result.warnings.join(' ')).toMatch(/further incomplete-review warnings suppressed/);
  });

  it('fails non-retryably on a captcha review page', async () => {
    const adapter = new AmazonAdapter();
    const document = page(
      '<form action="/errors/validateCaptcha"></form><div id="captcha-container">Enter the characters you see below</div>',
      REVIEWS_URL,
      'Robot Check',
    );

    expect(detectAmazonBlockReason(document)).toBe('captcha');
    await expect(adapter.extractReviews(document)).rejects.toMatchObject({
      code: 'CAPTCHA',
      retryable: false,
    });
  });

  it('refuses to extract a regional ccTLD review render as amazon.com', async () => {
    const adapter = new AmazonAdapter();
    const document = reviewFixture(`https://www.amazon.co.jp/product-reviews/${REVIEWS_ASIN}`);

    await expect(adapter.extractReviews(document)).rejects.toMatchObject({
      code: 'EXTRACTION_FAILED',
      retryable: false,
      context: { reason: 'unsupported_host' },
    });
  });
});

describe('Amazon product detail extraction', () => {
  it('extracts identity, media, description, seller and shipping details', async () => {
    const result = await amazonAdapter.extractListingDetail(detailPage());

    expect(result.data).toHaveLength(1);
    const detail = result.data[0];
    expect(detail).toMatchObject({
      id: `amazon-listing-${ASIN}`,
      platformId: 'amazon',
      externalId: ASIN,
      title: PRODUCT_TITLE,
      url: `https://www.amazon.com/dp/${ASIN}`,
      price: 34.99,
      currency: 'USD',
      rating: 4.3,
      reviewCount: 3457,
      seller: { externalId: 'A298HLTSQGKDEB', name: 'Nova Blue' },
      sellerId: 'amazon-seller-A298HLTSQGKDEB',
      category:
        'Home & Kitchen > Kitchen & Dining > Dining & Entertaining > Glassware & Drinkware > Cups, Mugs, & Saucers > Coffee Cups & Mugs',
    });
    expect(detail?.attributes).toMatchObject({
      asin: ASIN,
      availability: 'In Stock',
      soldBy: 'Nova Blue',
      shipsFrom: 'Amazon',
      coupon: 'Apply 5% coupon Shop items | Terms',
    });
    expect(detail?.attributes['primeEligible']).toBeUndefined();
    expect(detail?.description).toContain('COMPROMISE FREE TASTE');
    expect(detail?.images[0]).toBe(
      'https://m.media-amazon.com/images/I/71wbHduX9UL._AC_SL1500_.jpg',
    );
    expect(detail?.images.length).toBeLessThanOrEqual(8);
    expect(ListingDetailSchema.safeParse(detail).success).toBe(true);
    expect(result.completeness).toBe(1);
    expect(result.sourceUrl).toBe(PRODUCT_URL);
  });

  it('never trusts the /clp/ canonical and caps images and description', async () => {
    const longBullet = `Long ${'description '.repeat(2_000)}`;
    const extra = `<div id="imgTagWrapperId"></div>${Array.from(
      { length: 12 },
      (_, index) =>
        `<div id="altImages"><img src="https://m.media-amazon.com/images/I/extra${index}._AC_SR38,50_.jpg"></div>`,
    ).join('')}<div id="feature-bullets"><ul><li>${longBullet}</li></ul></div>`;
    const document = detailPage(extra);
    const result = await amazonAdapter.extractListingDetail(document);
    const detail = result.data[0];

    expect(document.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(
      `https://www.amazon.com/clp/${ASIN}`,
    );
    expect(detail?.url).toBe(`https://www.amazon.com/dp/${ASIN}`);
    expect(detail?.images.length).toBeLessThanOrEqual(8);
    expect(detail?.description?.length).toBe(20_000);
  });

  it('only reports primeEligible from a visible positive badge', async () => {
    const visible = detailPage('<i class="a-icon-prime" aria-label="Amazon Prime"></i>');
    const hidden = detailPage(
      '<span id="prime-badge" class="aok-hidden"><i class="a-icon-prime"></i>Prime</span>',
    );

    expect((await amazonAdapter.extractListingDetail(visible)).data[0]?.attributes).toMatchObject({
      primeEligible: true,
    });
    expect(
      (await amazonAdapter.extractListingDetail(hidden)).data[0]?.attributes,
    ).not.toHaveProperty('primeEligible');
  });

  it('extracts a product rating distribution when the histogram is rendered', async () => {
    const histogram = `
      <table id="histogramTable">
        <tr><td>5 star</td><td><div class="a-meter"><div class="a-meter-bar" style="width: 70%"></div></div></td><td>70%</td></tr>
        <tr><td>4 star</td><td><div class="a-meter"><div class="a-meter-bar" style="width: 20%"></div></div></td><td>20%</td></tr>
        <tr><td>3 star</td><td><div class="a-meter"><div class="a-meter-bar" style="width: 6%"></div></div></td><td>6%</td></tr>
        <tr><td>2 star</td><td><div class="a-meter"><div class="a-meter-bar" style="width: 2%"></div></div></td><td>2%</td></tr>
        <tr><td>1 star</td><td><div class="a-meter"><div class="a-meter-bar" style="width: 2%"></div></div></td><td>2%</td></tr>
      </table>
    `;
    const result = await amazonAdapter.extractListingDetail(detailPage(histogram));
    expect(result.data[0]?.ratingDistribution).toEqual([
      { rating: 5, ratio: 0.7 },
      { rating: 4, ratio: 0.2 },
      { rating: 3, ratio: 0.06 },
      { rating: 2, ratio: 0.02 },
      { rating: 1, ratio: 0.02 },
    ]);
    expect(ListingDetailSchema.safeParse(result.data[0]).success).toBe(true);
  });

  it('does not treat a 403-B model number in bullets as a blocked page', async () => {
    const result = await amazonAdapter.extractListingDetail(detailPage());
    expect(result.data[0]?.description).toContain('403-B');
  });
});

describe('Amazon block detection', () => {
  it('does not block search cards whose product titles look like block messages', async () => {
    const titles = [
      'Are You a Robot? Book',
      'Access Denied',
      'Service Unavailable',
      'Too Many Requests',
    ];
    const asins = ['B0ROBOT001', 'B0DENIED01', 'B0SERVICE1', 'B0LIMITS01'];
    const document = searchPage(
      titles.map((title, index) => searchCard(asins[index] as string, title)),
    );

    expect(detectAmazonBlockReason(document)).toBeUndefined();
    const result = await amazonAdapter.extractSearchResults(document);
    expect(result.data.map((item) => item.title)).toEqual(titles);
  });

  it('does not block a product detail page with a block-like title', async () => {
    for (const title of [
      'Are You a Robot? Book',
      'Access Denied',
      'Service Unavailable',
      'Too Many Requests',
    ]) {
      const document = detailPage('', title);
      expect(detectAmazonBlockReason(document)).toBeUndefined();
      const result = await amazonAdapter.extractListingDetail(document);
      expect(result.data[0]?.title).toBe(title);
    }
  });

  it('does not block a no-card page whose #g contains block-like recommendation titles', async () => {
    const document = page(
      '<div id="g"><h2>Access Denied: A Novel</h2><h2>Are You a Robot? Book</h2></div>',
      SEARCH_URL,
      'Amazon.com : ceramic mug',
    );

    expect(detectAmazonBlockReason(document)).toBeUndefined();
    const result = await amazonAdapter.extractSearchResults(document);
    expect(result.data).toEqual([]);
    expect(result.done).toBe(true);
  });

  it('still detects a real captcha container without a heading', () => {
    const document = page(
      '<form action="/errors/validateCaptcha"></form><div id="captcha-container">Enter the characters you see below</div>',
      'https://www.amazon.com/errors/validateCaptcha',
      'Robot Check',
    );

    expect(detectAmazonBlockReason(document)).toBe('captcha');
  });

  it('fails non-retryably on the captcha page', async () => {
    const document = page(
      '<form action="/errors/validateCaptcha"></form><div id="captcha-container"></div><h1>Enter the characters you see below</h1>',
      'https://www.amazon.com/errors/validateCaptcha',
      'Robot Check',
    );

    expect(detectAmazonBlockReason(document)).toBe('captcha');
    expect(new AmazonAdapter().detectPage(document.URL, document)).toMatchObject({
      pageType: 'unknown',
      blockedReason: 'captcha',
      blocked: { code: 'CAPTCHA', reason: 'captcha' },
    });
    await expectBlocked(document, { code: 'CAPTCHA', reason: 'captcha' });
    await expect(amazonAdapter.extractListingDetail(document)).rejects.toMatchObject({
      code: 'CAPTCHA',
      retryable: false,
    });
  });

  it('classifies the Amazon sign-in wall as a non-retryable BLOCKED page', async () => {
    const document = page(
      '<form name="signIn" action="/ap/signin"><h1>Sign in</h1><input id="ap_email" name="email" type="email"></form>',
      SIGNIN_URL,
      'Amazon Sign-In',
    );

    expect(detectAmazonBlockReason(document)).toBe('login_required');
    expect(new AmazonAdapter().detectPage(SIGNIN_URL, document)).toMatchObject({
      pageType: 'unknown',
      blockedReason: 'login_required',
      blocked: {
        code: 'BLOCKED',
        reason: 'access_denied',
        message: expect.stringMatching(/sign-in is required/i),
      },
    });
    await expectBlocked(document, { code: 'BLOCKED', reason: 'login_required' });
    await expect(new AmazonAdapter().extractReviews(document)).rejects.toMatchObject({
      code: 'BLOCKED',
      retryable: false,
      context: { reason: 'login_required' },
    });
  });

  it('detects a sign-in path even when the form did not render', () => {
    const document = page('', SIGNIN_URL, 'Amazon Sign-In');
    expect(detectAmazonBlockReason(document)).toBe('login_required');
  });

  it('does not claim a ccTLD sign-in page as an Amazon block', () => {
    const document = page(
      '<form name="signIn" action="/ap/signin"><input id="ap_email"></form>',
      'https://www.amazon.co.jp/ap/signin',
      'Amazon Sign-In',
    );
    expect(new AmazonAdapter().detectPage(document.URL, document)).toMatchObject({
      pageType: 'unknown',
    });
    expect(new AmazonAdapter().detectPage(document.URL, document).blocked).toBeUndefined();
  });

  it('fails non-retryably on the Amazon automated-access notice', async () => {
    const document = page(
      '<h1>To discuss automated access to Amazon data please contact api-services-support@amazon.com</h1>',
      'https://www.amazon.com/s?k=ceramic+mug',
      'Amazon.com',
    );
    expect(detectAmazonBlockReason(document)).toBe('access_denied');
    await expectBlocked(document, { code: 'FORBIDDEN', reason: 'access_denied' });
  });

  it('classifies 429/503 as rate limiting and 403 wording as access denied', async () => {
    await expectBlocked(page('<h1>503 Service Unavailable</h1>', SEARCH_URL, 'Amazon.com'), {
      code: 'RATE_LIMITED',
      reason: 'rate_limited',
    });
    await expectBlocked(page('<h1>429 Too Many Requests</h1>', SEARCH_URL, 'Amazon.com'), {
      code: 'RATE_LIMITED',
      reason: 'rate_limited',
    });
    await expectBlocked(page('<h1>Sorry! Something went wrong</h1>', SEARCH_URL, 'Amazon.com'), {
      code: 'FORBIDDEN',
      reason: 'access_denied',
    });
    await expectBlocked(
      page('<div data-error-code="403">Request blocked</div>', SEARCH_URL, 'Amazon.com'),
      { code: 'FORBIDDEN', reason: 'access_denied' },
    );
  });

  it('never classifies a normal detail page as blocked', () => {
    expect(detectAmazonBlockReason(detailPage())).toBeUndefined();
  });

  it('refuses to extract a regional ccTLD render as amazon.com', async () => {
    const document = page(
      searchCard(ASIN, PRODUCT_TITLE),
      'https://www.amazon.co.jp/s?k=ceramic+mug',
      'Amazon.co.jp : ceramic mug',
    );
    // Put the card inside the real results container so only the host guard
    // can be responsible for the failure.
    document.body.innerHTML = `<div data-component-type="s-search-results"><div class="s-main-slot">${searchCard(
      ASIN,
      PRODUCT_TITLE,
    )}</div></div>`;

    await expect(amazonAdapter.extractSearchResults(document)).rejects.toMatchObject({
      code: 'EXTRACTION_FAILED',
      retryable: false,
      context: { reason: 'unsupported_host' },
    });
  });
});

describe('AMAZON_MANIFEST conformance', () => {
  it('declares a page driver for every routed operation', () => {
    assertManifestConformance(AMAZON_MANIFEST, {
      operations: [
        'marketplace.search',
        'marketplace.productDetail',
        'marketplace.sellerDetail',
        'marketplace.reviews',
      ],
      check: (op) =>
        op === 'marketplace.search'
          ? typeof amazonAdapter.extractSearchResults === 'function'
          : op === 'marketplace.productDetail'
            ? typeof amazonAdapter.extractListingDetail === 'function'
            : op === 'marketplace.sellerDetail'
              ? typeof amazonAdapter.extractSellerDetail === 'function'
              : typeof amazonAdapter.extractReviews === 'function',
    });
  });
});
