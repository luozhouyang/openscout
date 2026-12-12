import {
  DelegatingMarketplaceConnector,
  type MarketplaceConnectorRuntimeOptions,
} from '../marketplace.ts';
import { AMAZON_CAPABILITIES } from './capabilities.ts';

const CONNECTOR_ID = 'amazon';
const AMAZON_ORIGIN = 'https://www.amazon.com';

export type AmazonConnectorOptions = MarketplaceConnectorRuntimeOptions;

/**
 * Amazon marketplace connector.
 *
 * Detection and DOM extraction live in the browser extension adapter; this
 * class only requests search and product-detail collection tasks and validates
 * the resulting records. Seller storefronts and reviews are outside the v1 page
 * types, so the shared base rejects those requests as `unsupported`.
 *
 * The URL shapes are restricted to `amazon.com` and `www.amazon.com`; ccTLDs
 * such as `amazon.co.jp` are not collected.
 */
export class AmazonConnector extends DelegatingMarketplaceConnector {
  readonly id = CONNECTOR_ID;

  readonly platform = 'amazon' as const;

  readonly capabilities = AMAZON_CAPABILITIES;

  constructor(options: MarketplaceConnectorRuntimeOptions = {}) {
    super(options);
  }

  protected buildSearchUrl(query: string): string {
    return `${AMAZON_ORIGIN}/s?k=${encodeURIComponent(query)}`;
  }

  protected buildProductUrl(externalId: string): string {
    return `${AMAZON_ORIGIN}/dp/${encodeURIComponent(externalId)}`;
  }

  protected buildSellerUrl(externalId: string): string {
    return `${AMAZON_ORIGIN}/sp?seller=${encodeURIComponent(externalId)}`;
  }

  protected buildReviewsUrl(listingExternalId: string): string {
    return `${AMAZON_ORIGIN}/product-reviews/${encodeURIComponent(listingExternalId)}`;
  }
}
