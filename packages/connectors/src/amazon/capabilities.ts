import type { MarketplaceCapabilities } from '@product-scout/connector-sdk';

/**
 * The Amazon adapter implements search and listing detail only. Seller
 * storefronts, reviews and sales metrics are deferred, so those capabilities
 * stay false and the shared base answers `unsupported` without sending a
 * collection task.
 */
export const AMAZON_CAPABILITIES: MarketplaceCapabilities = {
  searchProducts: true,
  getProductDetail: true,
  getSellerDetail: false,
  getReviews: false,
  getSearchMetrics: false,
  getSalesMetrics: false,
};
