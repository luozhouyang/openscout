import type { PlatformManifest } from '@product-scout/platform-contract';
import { TEMU_SELECTORS } from './selectors.ts';

export const TEMU_READINESS = {
  search: [...TEMU_SELECTORS.search.resultCards],
  listing: [
    '[data-testid="product-title"]',
    '[data-testid="product-name"]',
    '[data-testid="product-price"]',
    '[data-price]',
    '[class*="product-title"]',
    '[class*="product-name"]',
  ],
  seller: [...TEMU_SELECTORS.seller.root, ...TEMU_SELECTORS.seller.name],
  reviews: [...TEMU_SELECTORS.reviews.cards],
};

export const TEMU_MANIFEST: PlatformManifest = {
  id: 'temu',
  name: 'Temu',
  kind: 'marketplace',
  hosts: ['temu.com'],
  matches: ['https://www.temu.com/*'],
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
