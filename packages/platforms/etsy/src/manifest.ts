import type { PlatformManifest } from '@product-scout/platform-contract';
import { etsySelectors } from './selectors.ts';

export const ETSY_READINESS = {
  search: [etsySelectors.searchResult.item, '[data-search-results] [data-listing-id]'],
  listing: [
    'h1[data-buy-box-listing-title]',
    'h1.wt-text-body-01',
    '[data-buy-box-region="price"]',
    '[data-listing-id]',
  ],
  seller: [
    'h1.shop-name',
    'img.shop-icon-external',
    '[data-highlight="sales"]',
    '.rating-and-reviews-count',
    'h1.wt-text-heading-01',
    '[data-shop-name]',
    '[data-shop-country]',
    '[data-listing-count]',
  ],
  reviews: [
    '[data-reviews] .review-card[data-review-region]',
    '[data-reviews-list] li[data-review-id]',
    'ul.reviews-list li.review',
    '[data-review-id]',
  ],
};

export const ETSY_MANIFEST: PlatformManifest = {
  id: 'etsy',
  name: 'Etsy',
  kind: 'marketplace',
  hosts: ['etsy.com'],
  matches: ['https://www.etsy.com/*'],
  pageKinds: ['search', 'listing', 'seller', 'reviews'],
  capabilities: {
    'marketplace.search': true,
    'marketplace.productDetail': true,
    'marketplace.sellerDetail': true,
    'marketplace.reviews': true,
  },
  routes: {
    'marketplace.search': [{ transport: 'page', priority: 1 }],
    'marketplace.productDetail': [{ transport: 'page', priority: 1 }],
    'marketplace.sellerDetail': [{ transport: 'page', priority: 1 }],
    'marketplace.reviews': [{ transport: 'page', priority: 1 }],
  },
  extractorVersion: '1.0.0',
};
