import type { MarketplaceCapabilities } from '@product-scout/connector-sdk';

/**
 * Mirrors `TEMU_CAPABILITIES` in the extension adapter. Temu extracts search,
 * listing detail, store (seller) profiles and reviews, but exposes no
 * search/sales metrics, so those capabilities stay false and the connector
 * returns `unsupported` for them.
 */
export const TEMU_CAPABILITIES: MarketplaceCapabilities = {
  searchProducts: true,
  getProductDetail: true,
  getSellerDetail: true,
  getReviews: true,
  getSearchMetrics: false,
  getSalesMetrics: false,
};
