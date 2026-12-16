import type { PlatformManifest } from '@product-scout/platform-contract';
import { AMAZON_READINESS } from './selectors.ts';

export { AMAZON_READINESS };

export const AMAZON_MANIFEST: PlatformManifest = {
  id: 'amazon',
  name: 'Amazon',
  kind: 'marketplace',
  hosts: ['amazon.com'],
  matches: ['https://www.amazon.com/*'],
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
