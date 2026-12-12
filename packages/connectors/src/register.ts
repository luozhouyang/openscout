import type { ConnectorRegistry } from '@product-scout/connector-sdk';

import { AmazonConnector, type AmazonConnectorOptions } from './amazon/connector.ts';
import type { CollectionGateway } from './collection-gateway.ts';
import { EtsyConnector, type EtsyConnectorOptions } from './etsy/connector.ts';
import {
  Ali1688SourcingConnector,
  AlibabaSourcingConnector,
  type SourcingConnectorRuntimeOptions,
} from './sourcing/connector.ts';
import { TemuConnector, type TemuConnectorOptions } from './temu/connector.ts';

export interface MarketplaceConnectorRegistrationOptions {
  /** Injectable clock forwarded to every marketplace connector. */
  now?: () => Date;
}

/**
 * Registers the extension-backed marketplace connectors in the shared
 * registry. MCP tools and the agent runtime resolve connectors by platform
 * here instead of importing concrete classes.
 *
 * A missing gateway is intentional: the connectors still register (so the UI
 * can list them and report honest capabilities) but return `unavailable` until
 * the browser bridge supplies a `CollectionGateway`.
 *
 * Registration is deliberately strict: registering the same platform twice
 * throws through `ConnectorRegistry`, so a duplicate cannot silently replace a
 * connector that other services already hold.
 */
export function registerMarketplaceConnectors(
  registry: ConnectorRegistry,
  gateway?: CollectionGateway,
  options: MarketplaceConnectorRegistrationOptions = {},
): ConnectorRegistry {
  const shared = {
    ...(gateway === undefined ? {} : { gateway }),
    ...(options.now === undefined ? {} : { now: options.now }),
  };

  const etsyOptions: EtsyConnectorOptions = { ...shared };
  const temuOptions: TemuConnectorOptions = { ...shared };
  const amazonOptions: AmazonConnectorOptions = { ...shared };

  registry.registerMarketplace(new EtsyConnector(etsyOptions));
  registry.registerMarketplace(new TemuConnector(temuOptions));
  registry.registerMarketplace(new AmazonConnector(amazonOptions));
  return registry;
}

export type SourcingConnectorRegistrationOptions = SourcingConnectorRuntimeOptions;

/**
 * Registers the sourcing connectors (Alibaba, 1688) in the shared registry.
 *
 * No endpoint is configured by default, so both connectors register and report
 * their capabilities but answer `unavailable` until the caller supplies an
 * authorised JSON endpoint. They never scrape the marketplace or invent
 * suppliers, prices or MOQs.
 */
export function registerSourcingConnectors(
  registry: ConnectorRegistry,
  options: SourcingConnectorRegistrationOptions = {},
): ConnectorRegistry {
  registry.registerSourcing(new AlibabaSourcingConnector({ ...options }));
  registry.registerSourcing(new Ali1688SourcingConnector({ ...options }));
  return registry;
}
