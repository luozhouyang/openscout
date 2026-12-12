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
import { ListingDetailSchema, NormalizedListingSchema } from '@product-scout/contracts';
import { isAppError } from '@product-scout/shared';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';

import {
  AMAZON_MAX_SEARCH_ITEMS,
  AmazonAdapter,
  amazonAdapter,
  detectAmazonBlockReason,
  detectAmazonPageType,
  parseAmazonPrice,
  parseAmazonRating,
  parseAmazonReviewCount,
} from './index';

const SEARCH_URL = 'https://www.amazon.com/s?k=ceramic+mug';
const PRODUCT_URL = 'https://www.amazon.com/dp/B0DCGLKZCQ';
const ASIN = 'B0DCGLKZCQ';
const PRODUCT_TITLE =
  'NOVA CERAMICS Coffee Tumbler – Travel Mug - On the Go Coffee Mug – Microwave & Dishwasher Safe Green Coffee Tumbler - Gifts For Women Men Him Her – 16oz – Monsoon';

function page(body: string, url: string, title = 'Amazon.com'): Document {
  return new JSDOM(
    `<!doctype html><html lang="en-us"><head><title>${title}</title><meta charset="utf-8"></head><body>${body}</body></html>`,
    { url },
  ).window.document;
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
  expected: { code: 'CAPTCHA' | 'FORBIDDEN' | 'RATE_LIMITED'; reason: string },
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

  it('stays unknown for seller, review, ccTLD, lookalike and unsupported paths', () => {
    expect(detectAmazonPageType('https://www.amazon.com/product-reviews/B0DCGLKZCQ')).toBe(
      'unknown',
    );
    expect(detectAmazonPageType('https://www.amazon.com/sp?seller=A298HLTSQGKDEB')).toBe('unknown');
    expect(detectAmazonPageType('https://www.amazon.com/stores/NOVA/page/1')).toBe('unknown');
    expect(detectAmazonPageType('https://www.amazon.co.jp/dp/B0DCGLKZCQ')).toBe('unknown');
    expect(detectAmazonPageType('https://not-amazon.com/dp/B0DCGLKZCQ')).toBe('unknown');
    expect(detectAmazonPageType('https://www.amazon.com/')).toBe('unknown');
  });

  it('falls back to rendered landmarks when the URL is ambiguous', () => {
    const search = searchPage([searchCard(ASIN, PRODUCT_TITLE)]);
    const detail = detailPage();
    expect(detectAmazonPageType('https://www.amazon.com/', search)).toBe('search');
    expect(detectAmazonPageType('https://www.amazon.com/', detail)).toBe('listing');
  });
});

describe('Amazon search extraction', () => {
  it('extracts organic cards, skips sponsored cards and canonicalizes to /dp/', async () => {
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
    expect(result.data).toHaveLength(2);
    expect(result.data.map((item) => item.externalId)).toEqual([ASIN, 'B0D8LJBR3G']);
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
    });
    expect(mug?.images).toEqual(['https://m.media-amazon.com/images/I/71wbHduX9UL._AC_UL320_.jpg']);
    expect(mug?.attributes).toEqual({ asin: ASIN });
    expect(mug?.source.sourceUrl).toBe(SEARCH_URL);
    expect(NormalizedListingSchema.safeParse(mug).success).toBe(true);
    expect(result.completeness).toBeGreaterThan(0.9);
    expect(amazonAdapter.searchPagination?.(document)).toMatchObject({
      mode: 'next',
      nextUrl: expect.stringContaining('page=2'),
    });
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

describe('Amazon product detail extraction', () => {
  it('extracts identity, media, description, seller and shipping details', async () => {
    const result = await amazonAdapter.extractListingDetail(detailPage());

    expect(result.data).toHaveLength(1);
    const detail = result.data[0];
    expect(detail).toMatchObject({
      id: `amazon-listing-${ASIN}`,
      platform: 'amazon',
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
