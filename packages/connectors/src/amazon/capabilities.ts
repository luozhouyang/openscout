import type { MarketplaceCapabilities } from '@product-scout/connector-sdk';

/**
 * The Amazon adapter implements search, listing detail and customer-review
 * extraction. Review extraction is DOM-backed and requires a signed-in Amazon
 * session; the capability advertises that path, not live-probe calibration.
 * Seller storefronts and both metric capabilities are deferred, so those stay
 * false and the shared base answers `unsupported` without sending a task.
 */
export const AMAZON_CAPABILITIES: MarketplaceCapabilities = {
  searchProducts: true,
  getProductDetail: true,
  getSellerDetail: false,
  getReviews: true,
  getSearchMetrics: false,
  getSalesMetrics: false,
};
