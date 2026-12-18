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
      '.puis-sponsored-label-text, .s-widget-sponsored-label-text, .s-sponsored-label-text, .s-sponsored-label, [data-component-type="sp-sponsored-result"], [data-sponsored="true"]',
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
    /** Product-scoped star histogram rows; absent when Amazon omits the widget. */
    ratingDistribution:
      '#histogramTable tr, [data-hook="histogram-row"], [data-hook="cr-histogram-row"]',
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
  /**
   * Seller storefront (/sp?seller=…, /seller/…, /stores/…).
   *
   * Calibrated on a 2026-12-13 real amazon.com capture of
   * /sp?seller=A298HLTSQGKDEB (zh-CN UI). The header, about section,
   * year-rating block and detailed-information rows are all stable ids, so the
   * adapter reads localized label text only inside those containers.
   */
  seller: {
    root: '#seller-name, #seller-profile-container, #page-section-seller-header',
    name: '#seller-name, h1[data-hook="seller-name"]',
    logo: '#seller-info-card img.seller-logo, #seller-info-card img[src*="SellerProfile"], #seller-logo img, img#seller-logo',
    storefront: '#seller-info-storefront-link a[href]',
    contact: '#seller-contact-button a[href]',
    feedbackSummary: '#seller-info-feedback-summary',
    /** The visible 12-month block; the 30/90/lifetime blocks may be hidden. */
    rating: '#rating-year .ratings-reviews, #rating-lifetime .ratings-reviews',
    reviewCount: '#rating-year .ratings-reviews-count, #rating-lifetime .ratings-reviews-count',
    ratingPeriod: '#seller-rating-time-periods .a-dropdown-prompt, #rating-dropdown option:checked',
    about:
      '#spp-expander-about-seller .spp-expander-more-content, #spp-expander-about-seller, #page-section-about-seller .about-seller',
    details: '#page-section-detail-seller-info',
  },
  reviews: {
    container: '#cm_cr-review_list',
    item: '#cm_cr-review_list [data-hook="review"]',
    /**
     * The captured reviews render uses the canonical `review-star-rating` hook.
     * The suffixed form (`review-star-rating-*`) is kept as a defensive
     * fallback for Amazon A/B variants documented in the audit; it is not
     * present in the committed fixture.
     */
    rating: '[data-hook="review-star-rating"], [data-hook^="review-star-rating-"]',
    title: '[data-hook="review-title"]',
    body: '[data-hook="review-body"]',
    date: '[data-hook="review-date"]',
    /** Author text is read only to mint a deterministic fallback id. */
    author:
      '[data-hook="review-author"], [data-hook="genome-widget"] .a-profile-name, .a-profile-name',
    /** Review pages expose the product link when the URL has no ASIN segment. */
    productLink: '[data-hook="product-link"]',
    /**
     * The 2022 render used `pagination-bar`; newer Amazon pages use
     * `cr-pagination`. Both wrap the same `li.a-last a` next-page anchor.
     */
    nextPage:
      '#cm_cr-pagination_bar li.a-last a, [data-hook="cr-pagination"] li.a-last a, [data-hook="pagination-bar"] li.a-last a, li.a-last a',
    noReviews: '[data-hook="no-reviews"]',
  },
  block: {
    captcha:
      'form[action*="/errors/validateCaptcha"], #captcha-container, img[src*="/captcha/"], [data-testid*="captcha"], [id^="amzn-captcha"]',
    /**
     * Strong sign-in-wall markers. The `/ap/signin` path is checked first;
     * these DOM hooks catch an inline sign-in render that kept the original URL.
     */
    login:
      'form[name="signIn"], form[action*="/ap/signin"], #ap_email, input#ap_email, #ap_signin_form',
    forbidden: '[data-error-code="403"], [data-error-code="429"], [data-error-code="503"]',
  },
} as const;

/**
 * Readiness selectors the manifest and probe wait for.
 *
 * Search pages always render the results container, including a zero-result
 * search. Detail pages render both the visible title span and the ASIN input;
 * `#productTitle` alone is ambiguous because Amazon duplicates the id on a
 * hidden input. Reviews pages always render the list container, even when the
 * captured page has no complete review cards to emit.
 */
export const AMAZON_READINESS = {
  search: ['[data-component-type="s-search-results"]'],
  listing: ['span#productTitle', 'input#ASIN'],
  seller: ['#seller-name'],
  reviews: ['#cm_cr-review_list'],
} as const;
