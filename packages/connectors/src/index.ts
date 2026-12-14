export {
  GoogleTrendsConnector,
  type GoogleTrendsConnectorOptions,
} from './google-trends/connector.ts';
export { PinterestConnector, type PinterestConnectorOptions } from './pinterest/connector.ts';
export { RedditConnector, type RedditConnectorOptions } from './reddit/connector.ts';
export type { ConnectorRuntimeOptions, FetchLike, TrendConnectorCapabilities } from './types.ts';
export {
  CollectionGatewayError,
  createExtensionCollectionGateway,
  mapCollectionGatewayFailure,
  type CollectTaskSender,
  type CollectTaskSenderResult,
  type CollectionFailureContext,
  type CollectionGateway,
  type CollectionGatewayFailureOptions,
  type CollectionGatewayFailureStatus,
  type CollectionGatewayRequest,
} from './collection-gateway.ts';
export { AMAZON_CAPABILITIES } from './amazon/capabilities.ts';
export { AmazonConnector, type AmazonConnectorOptions } from './amazon/connector.ts';
export { ETSY_CAPABILITIES } from './etsy/capabilities.ts';
export { EtsyConnector, type EtsyConnectorOptions } from './etsy/connector.ts';
export {
  registerMarketplaceConnectors,
  registerSourcingConnectors,
  type MarketplaceConnectorRegistrationOptions,
  type SourcingConnectorRegistrationOptions,
} from './register.ts';
export type { MarketplaceConnectorRuntimeOptions } from './marketplace.ts';
export { reviewsUrlFor } from './reviews-url.ts';
export { TEMU_CAPABILITIES } from './temu/capabilities.ts';
export { TemuConnector, type TemuConnectorOptions } from './temu/connector.ts';
