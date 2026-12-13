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
import type { SelectorMap } from '../base/selectors.ts';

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
    name: { selector: 'h1.wt-text-heading-01, h1' },
    country: { selector: '[data-shop-country], .shop-location' },
    listingCount: { selector: '[data-listing-count], .shop-listing-count' },
    rating: { selector: '[data-shop-rating], .shop-rating, [aria-label*="out of 5 stars"]' },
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
