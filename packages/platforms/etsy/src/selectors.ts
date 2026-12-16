/**
 * Etsy selector map — PROVISIONAL / UNVERIFIED.
 *
 * These selectors were derived from sanitized fixture markup modelled on Etsy's
 * public search, listing, shop and review pages. They have NOT been calibrated
 * against a live, authenticated Etsy render (that verification is still
 * outstanding). Treat every selector here as a hypothesis: when real markup
 * differs, prefer adding an earlier, more stable `data-*` hook and capture a
 * sanitized fixture before changing the fallbacks.
 *
 * Selector lists are resolved in declared priority order by
 * `extractors/dom.ts#queryFirst`, so the precise/current node must come first
 * and generic `.wt-text-*` fallbacks last. A generic fallback appearing earlier
 * in the DOM must never win over a specific selector.
 *
 * When Etsy changes markup:
 * - add the new hook before removing the old selector while both shapes exist;
 * - capture a sanitized fixture under `tests/fixtures/marketplace/etsy/`
 *   including a deliberate markup-drift case;
 * - record the real capture date and provenance before renaming this header.
 *
 * Optional fields are represented as optional entries. An adapter that cannot
 * find one omits the field and records a warning; it must never default a
 * price, rating or count to zero.
 */
import type { SelectorMap } from '@product-scout/platform-kit/dom';

/**
 * Live shop-page hooks that have no generic `SelectorMap` field.
 *
 * The shop header is not a listing card or a review, so these values are read
 * by the adapter with dedicated parsers (counts, years, image URLs) instead of
 * the shared field transforms. Hooks are listed current-first and every older
 * shape stays as a fallback until the live capture proves it is gone.
 */
export const etsyShopSelectors = {
  /** Full location line, e.g. "Gold Coast, Australia". */
  location: 'p.sb-shop-location, .shop-location, [data-shop-location]',
  /** Square shop avatar. */
  logo: 'img.shop-icon-external, [data-editable-img="shop-icon"] img',
  /** Wide cover photo; Etsy serves it from the `/isbl/` asset path. */
  banner: 'img[src*="/isbl/"]',
  /** Review count label, e.g. "(1.6k)". */
  reviewCount: '.rating-and-reviews-count__reviews-count, [data-review-count]',
  /** Sales highlight, e.g. "6.7k Sales". */
  sales: '[data-highlight="sales"], [data-shop-sales], .shop-sales',
  /** Tenure highlight, e.g. "8 years on Etsy". */
  joined: '[data-highlight="on_etsy"], [data-shop-joined], .shop-joined',
  /** Followers link, e.g. "4259 Admirers". */
  followers: 'a[href*="/favoriters"], [data-shop-followers]',
  /** Shop search box announces the total, e.g. "Search all 9 items". */
  listingCountSearch: '[data-region="search-items"] input, input[name="search_query"]',
  description: '[data-shop-description], .shop-description, .sb-shop-description',
  announcement: '[data-shop-announcement], .shop-announcement',
  /** Shop headline/slogan shown in the About section. */
  slogan: 'p.sb-shop-headline, .shop-slogan',
} as const;

/**
 * Positive sponsored/ad markers on Etsy search cards. Absence of every marker
 * is reported as `unknown`, never as organic. Markers stay structural so ad
 * copy or a listing title can never be mistaken for a badge.
 */
export const etsySearchSponsoredSelectors =
  '[data-ad-click], [data-advertisement], [data-sponsored], [data-is-ad="true"], [data-listing-card-ad], .v2-listing-card__ad-indicator, .v2-listing-card__ad-badge, .wt-badge--ad, .ad-indicator, [data-ad-badge], [data-testid="ad-badge"], [data-testid="sponsored"]';

export const etsySelectors: SelectorMap = {
  searchResult: {
    // Live search cards are `[data-listing-card-v2]` roots. Counting
    // `[data-listing-id]` instead also matches nested image/preload nodes and
    // inflates the card count several-fold.
    item: '[data-search-results] [data-listing-card-v2], [data-search-results] li.wt-list-unstyled',
    title: {
      selector: 'h3.v2-listing-card__title, h2.v2-listing-card__title, .v2-listing-card__title',
    },
    price: {
      selector:
        '.n-listing-card__price .currency-value, .n-listing-card__price p, [data-price-current], .v2-listing-card__price .currency-value, .v2-listing-card__price p, .v2-listing-card__price, p.wt-text-title-03',
    },
    url: {
      selector: 'a[data-listing-link], a.listing-link, a[href*="/listing/"]',
      attribute: 'href',
    },
    image: {
      selector:
        'img.wt-image, .v2-listing-card__img img, img[data-listing-card-listing-image], img',
      attribute: 'src',
    },
    shop: {
      selector: '[data-seller-name-link], .v2-listing-card__shop p, .v2-listing-card__shop',
    },
    shopUrl: {
      // Legacy card markup. Live cards put the URL on `[data-shop-url]`; the
      // adapter reads that attribute first because FieldSelector carries only
      // one attribute name.
      selector: '.v2-listing-card__shop a[href*="/shop/"]',
      attribute: 'href',
    },
    rating: {
      selector:
        'clg-static-review-stars[rating], [data-rating], [aria-label*="out of 5 stars"], .wt-screen-reader-only',
    },
    reviewCount: {
      selector:
        'clg-static-review-stars[review-count-text], [data-review-count], .v2-listing-card__rating .wt-text-body-01',
    },
    nextPage: {
      selector:
        '[data-search-pagination] .wt-action-group__item-container:last-child a[href], a[rel="next"], a.pagination-next, a[aria-label*="Next"]',
      attribute: 'href',
    },
  },
  listing: {
    title: { selector: 'h1[data-buy-box-listing-title], h1.wt-text-body-01, h1' },
    price: {
      selector:
        '[data-buy-box-region="price"] .currency-value, [data-buy-box-region="price"] p, [data-buy-box-region="price"], .wt-text-title-03',
    },
    description: { selector: '[data-product-details-description-text-content]' },
    images: {
      // Live listing carousels keep main images in data-carousel-pane slides
      // and the thumbnail strip in data-carousel-pagination-item slides.
      // A bare "carousel img" selector captured 23 nodes (11 images + 11
      // thumbnails + a video thumbnail) and overflowed the quick-add contract.
      selector:
        '[data-component="listing-page-image-carousel"] li[data-carousel-pane] img, [data-component="listing-page-image-carousel"] > img, [data-component="listing-page-image-carousel"] img.carousel-image, ul[data-palette-data] img, .listing-page-image-carousel li[data-carousel-pane] img, .listing-page-image-carousel > img, .listing-page-image-carousel img.carousel-image',
    },
    seller: {
      selector: '[data-shop-name] a, a[data-seller-cred-anchor], a[href*="/shop/"]',
    },
    rating: {
      selector:
        'a[href*="#reviews"][aria-label*="out of 5 stars"], [aria-label*="out of 5 stars"], [data-rating]',
    },
    reviewCount: {
      selector:
        '.reviews-header-ratings p.wt-text-body-smaller, [data-review-count], a[href*="#reviews"]',
    },
    category: {
      selector: 'div.breadcrumb_nav li:last-child, nav[aria-label="Breadcrumb"] li:last-child',
    },
  },
  shop: {
    // The live shop header renders `h1.shop-name`; older captures used the
    // generic heading class. Both are kept and bare `h1` stays last.
    name: { selector: 'h1.shop-name, h1.wt-text-heading-01, h1' },
    country: { selector: '[data-shop-country], p.sb-shop-location, .shop-location' },
    listingCount: { selector: '[data-listing-count], .shop-listing-count' },
    // The live banner exposes its recency-weighted average as text in
    // `.rating-and-reviews-count__avg-rating`; the same node also carries the
    // `data-rating` mirror. Generic labels stay last.
    rating: {
      selector:
        '.rating-and-reviews-count__avg-rating, [data-highlight="rating"] [data-rating], [data-shop-rating], .shop-rating, [aria-label*="out of 5 stars"]',
    },
  },
  reviews: {
    // Etsy no longer serves a standalone /reviews document; inline review
    // cards are `.review-card[data-review-region]` under `[data-reviews]`.
    item: '[data-reviews] .review-card[data-review-region], [data-reviews-list] li[data-review-id], ul.reviews-list li.review',
    rating: {
      selector:
        'input[name="rating"], [data-stars-svg-container] .wt-screen-reader-only, [data-rating], .review-rating, [aria-label*="out of 5 stars"]',
    },
    content: {
      selector: 'p.wt-text-truncate--multi-line, [data-review-content], .review-content',
    },
    author: {
      selector:
        'a[data-review-username], a[href*="/people/"], .review-author, [data-review-author]',
    },
    date: {
      selector: 'time[datetime], .review-date, time, p.wt-text-body-small',
      attribute: 'datetime',
    },
  },
};
