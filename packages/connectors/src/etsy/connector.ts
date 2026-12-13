import {
  DelegatingMarketplaceConnector,
  type MarketplaceConnectorRuntimeOptions,
} from '../marketplace.ts';
import { ETSY_CAPABILITIES } from './capabilities.ts';

const CONNECTOR_ID = 'etsy';
const ETSY_ORIGIN = 'https://www.etsy.com';

export type EtsyConnectorOptions = MarketplaceConnectorRuntimeOptions;

/**
 * Etsy marketplace connector.
 *
 * Detection and DOM extraction live in the browser extension adapter; this
 * class only requests collection tasks and validates the resulting records.
 * Search URLs match the extension's `/search?q=` page detection; listing and
 * shop URLs use Etsy's canonical path shapes.
 */
export class EtsyConnector extends DelegatingMarketplaceConnector {
  readonly id = CONNECTOR_ID;

  readonly platform = 'etsy' as const;

  readonly capabilities = ETSY_CAPABILITIES;

  constructor(options: MarketplaceConnectorRuntimeOptions = {}) {
    super(options);
  }

  protected buildSearchUrl(query: string): string {
    return `${ETSY_ORIGIN}/search?q=${encodeURIComponent(query)}`;
  }

  protected buildProductUrl(externalId: string): string {
    return `${ETSY_ORIGIN}/listing/${encodeURIComponent(externalId)}`;
  }

  protected buildSellerUrl(externalId: string): string {
    return `${ETSY_ORIGIN}/shop/${encodeURIComponent(externalId)}`;
  }

  /**
   * Etsy no longer serves a standalone `/reviews` document: it 302s back to
   * the listing, which the navigation gate rejects as a path change. Reviews
   * render inline on the detail document, so the reviews action requests the
   * canonical listing URL and the adapter extracts `.review-card` nodes from
   * that same page.
   */
  protected buildReviewsUrl(listingExternalId: string): string {
    return this.buildProductUrl(listingExternalId);
  }
}
