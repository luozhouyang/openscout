/**
 * Amazon selector map — calibrated on real amazon.com renders.
 *
 * Sources: the 2026-12-12 browser probe recorded in
 * `.social-captures/amazon-dom.json` (search page 48 cards, detail page
 * B0DCGLKZCQ) and a 2026-12-13 fresh Chromium check of the signed-out nav and
 * the search results container. Amazon ships localized Chinese/Japanese copy
 * with the same English DOM hooks, so selectors stay structural and the
 * adapters own localized price/rating parsing.
 *
 * Selector lists are resolved in declared priority order by
 * `extractors/dom.ts#queryFirst`, so precise hooks come first and generic
 * fallbacks last. When Amazon changes markup:
 * - add the new hook before removing the old selector while both shapes exist;
 * - re-run `pnpm marketplace:probe --platform amazon` against a real page;
 * - never guess a price, rating or count from unrelated text.
 */
export const AMAZON_SELECTORS = {
  search: {
    container: '[data-component-type="s-search-results"]',
    resultCard: 'div[data-component-type="s-search-result"][data-asin]',
    /** Positive sponsored markers only; absence never means organic. */
    sponsored:
      '.puis-sponsored-label-text, .s-widget-sponsored-label-text, .s-sponsored-label-text, [data-component-type="sp-sponsored-result"]',
    title: '[data-cy="title-recipe"] h2 span, [data-cy="title-recipe"] h2, h2 a span, h2 span, h2',
    price:
      '.a-price:not(.a-text-price) .a-offscreen, .a-price .a-offscreen, .a-price:not(.a-text-price), .a-price',
    priceSymbol: '.a-price-symbol',
    priceWhole: '.a-price-whole',
    priceFraction: '.a-price-fraction',
    rating:
      '[data-cy="reviews-block"] .a-icon-alt, [data-cy="reviews-block"] [aria-label*="out of 5"], [data-cy="reviews-block"] [aria-label*="颗星"]',
    reviewCount:
      '[data-cy="reviews-block"] a[aria-label], [data-cy="reviews-block"] a.s-underline-text, [data-cy="reviews-block"] a[href*="customerReviews"]',
    image: 'img.s-image',
    /** Only a real merchant line with a seller id becomes a seller. */
    seller: '[data-cy="secondary-offer-recipe"] a[href*="seller="], a[href*="seller="]',
    coupon: '.s-coupon-highlight-color, [data-cy="coupon-badge"]',
    nextPage: '.s-pagination-next:not(.s-pagination-disabled)',
    empty: '.s-main-slot .s-result-item.s-flex-full-width',
  },
  listing: {
    asin: 'input#ASIN, input[name="ASIN"]',
    title: 'span#productTitle',
    price:
      '#corePrice_feature_div .a-price, #corePriceDisplay_desktop_feature_div .a-price, #corePrice_feature_div .a-offscreen, #corePriceDisplay_desktop_feature_div .a-offscreen, .priceToPay .a-price, #priceblock_ourprice, #priceblock_dealprice',
    priceSymbol: '.a-price-symbol',
    priceWhole: '.a-price-whole',
    priceFraction: '.a-price-fraction',
    currency: 'input#currencyOfPreference, input[name="currencyOfPreference"]',
    rating:
      '#acrPopover .a-icon-alt, #acrPopover [aria-label*="out of 5"], #acrPopover [aria-label*="颗星"], #acrPopover',
    reviewCount: '#acrCustomerReviewText, [data-hook="total-review-count"]',
    images: '#landingImage, #imgTagWrapperId img',
    altImages: '#altImages img',
    description: '#feature-bullets li, #productDescription',
    category: '#wayfinding-breadcrumbs_feature_div a',
    categoryFallback: '#wayfinding-breadcrumbs_feature_div',
    availability:
      '#availability .primary-availability-message, #availability .a-color-success, #availability',
    merchant:
      '#merchantInfoFeature_feature_div .odf-truncation-popover, #merchantInfoFeature_feature_div .offer-display-feature-text-message',
    fulfiller:
      '#fulfillerInfoFeature_feature_div .odf-truncation-popover, #fulfillerInfoFeature_feature_div .offer-display-feature-text-message',
    seller: '#sellerProfileTriggerId',
    coupon: '#pqv-price-coupon-message, #couponBadge, #promoPriceBlockMessage',
    /** Hidden badges are excluded, so presence is a positive signal. */
    prime:
      'i.a-icon-prime:not(.aok-hidden), #prime-badge:not(.aok-hidden), [aria-label="Amazon Prime"]:not(.aok-hidden)',
  },
  block: {
    captcha:
      'form[action*="/errors/validateCaptcha"], #captcha-container, img[src*="/captcha/"], [data-testid*="captcha"], [id^="amzn-captcha"]',
    forbidden: '[data-error-code="403"], [data-error-code="429"], [data-error-code="503"]',
  },
} as const;

/**
 * Readiness selectors the manifest and probe wait for.
 *
 * Search pages always render the results container, including a zero-result
 * search. Detail pages render both the visible title span and the ASIN input;
 * `#productTitle` alone is ambiguous because Amazon duplicates the id on a
 * hidden input.
 */
export const AMAZON_READINESS = {
  search: ['[data-component-type="s-search-results"]'],
  listing: ['span#productTitle', 'input#ASIN'],
} as const;
