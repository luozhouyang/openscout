export type { Supplier, SupplierQuote } from '@product-scout/contracts';
export type KeywordTrend = {
  keyword: string;
  market?: string;
  sourceUrl?: string;
  observedAt?: string;
  searchVolume?: number;
  trendIndex?: number;
  evidenceId?: string;
};
import type {
  CollectAction,
  CollectPlatform,
  CollectResultPayload,
  ListingDetail,
  NormalizedListing,
  NormalizedReview,
  SellerDetail,
  Supplier,
  SupplierQuote,
  TrendObservation,
} from '@product-scout/contracts';

export type ConnectorStatus =
  | 'success'
  | 'partial'
  | 'unsupported'
  | 'unavailable'
  | 'rate_limited'
  | 'failed';
export type ConnectorSourceType = 'marketplace' | 'trend' | 'sourcing' | 'consumer_research';
export interface ConnectorSource {
  connectorId: string;
  sourceType: ConnectorSourceType;
  sourceUrl?: string;
  retrievedAt: string;
}
export interface ConnectorMetadata {
  completeness?: number;
  confidence?: number;
  warnings?: string[];
  nextCursor?: string;
}
export interface ConnectorError {
  code: string;
  message: string;
  retryable: boolean;
}
export interface ConnectorResult<T> {
  status: ConnectorStatus;
  data?: T | undefined;
  source: ConnectorSource;
  metadata?: ConnectorMetadata | undefined;
  error?: ConnectorError | undefined;
}
export interface ConnectorRateLimit {
  requestsPerMinute: number;
  burst?: number;
}
export interface MarketplaceCapabilities {
  searchProducts: boolean;
  getProductDetail: boolean;
  getSellerDetail: boolean;
  getReviews: boolean;
  getSearchMetrics: boolean;
  getSalesMetrics: boolean;
}
export interface ProductSearchInput {
  query: string;
  market?: string;
  category?: string;
  limit?: number;
  cursor?: string;
  filters?: Record<string, unknown>;
}
export interface ProductDetailInput {
  externalId: string;
  url?: string;
}
export interface SellerDetailInput {
  externalId: string;
  url?: string;
}
export interface ReviewQuery {
  listingExternalId: string;
  limit?: number;
  cursor?: string;
}
export interface SourcingConnectorCapabilities {
  searchSuppliers: boolean;
  getSupplierQuote: boolean;
}
export interface SupplierSearchInput {
  query: string;
  market?: string;
  limit?: number;
  cursor?: string;
}
export interface SupplierQuoteInput {
  supplierExternalId: string;
  productExternalId?: string;
  quantity?: number;
  currency?: string;
}
export interface TrendSearchInput {
  keyword: string;
  market?: string;
  timeframe?: string;
}
export interface TrendHistoryInput {
  keyword: string;
  market?: string;
  from?: string;
  to?: string;
}
export interface DiscussionSearchInput {
  query: string;
  communities?: string[];
  limit?: number;
  cursor?: string;
}
export interface Discussion {
  id: string;
  source: string;
  title: string;
  url: string;
  content?: string;
  author?: string;
  community?: string;
  score?: number;
  commentCount?: number;
  createdAt?: string;
  collectedAt: string;
  evidenceId?: string;
}

export interface MarketplaceConnector {
  id: string;
  platform: string;
  capabilities: MarketplaceCapabilities;
  rateLimit?: ConnectorRateLimit;
  searchProducts(input: ProductSearchInput): Promise<ConnectorResult<NormalizedListing[]>>;
  getProductDetail(input: ProductDetailInput): Promise<ConnectorResult<ListingDetail>>;
  getSellerDetail?(input: SellerDetailInput): Promise<ConnectorResult<SellerDetail>>;
  getReviews?(input: ReviewQuery): Promise<ConnectorResult<NormalizedReview[]>>;
}
export interface SourcingConnector {
  id: string;
  source: string;
  capabilities?: SourcingConnectorCapabilities;
  rateLimit?: ConnectorRateLimit;
  searchSuppliers(input: SupplierSearchInput): Promise<ConnectorResult<Supplier[]>>;
  getSupplierQuote(input: SupplierQuoteInput): Promise<ConnectorResult<SupplierQuote[]>>;
}
export interface TrendConnector {
  id: string;
  source: string;
  rateLimit?: ConnectorRateLimit;
  searchKeywords(input: TrendSearchInput): Promise<ConnectorResult<KeywordTrend[]>>;
  getTrendHistory(input: TrendHistoryInput): Promise<ConnectorResult<TrendObservation[]>>;
}
export interface ConsumerResearchConnector {
  id: string;
  source: string;
  capabilities: { searchDiscussions: boolean };
  rateLimit?: ConnectorRateLimit;
  searchDiscussions(input: DiscussionSearchInput): Promise<ConnectorResult<Discussion[]>>;
}

export class ConnectorRegistry {
  private readonly marketplaces = new Map<string, MarketplaceConnector>();
  private readonly sourcing = new Map<string, SourcingConnector>();
  private readonly trends = new Map<string, TrendConnector>();
  private readonly consumerResearch = new Map<string, ConsumerResearchConnector>();
  registerMarketplace(connector: MarketplaceConnector): this {
    if (this.marketplaces.has(connector.platform))
      throw new Error(
        'Marketplace connector already registered for platform "' + connector.platform + '".',
      );
    this.marketplaces.set(connector.platform, connector);
    return this;
  }
  getMarketplace(platform: string) {
    return this.marketplaces.get(platform);
  }
  listMarketplaces() {
    return [...this.marketplaces.keys()];
  }
  registerSourcing(connector: SourcingConnector): this {
    if (this.sourcing.has(connector.source))
      throw new Error(
        'Sourcing connector already registered for source "' + connector.source + '".',
      );
    this.sourcing.set(connector.source, connector);
    return this;
  }
  getSourcing(source: string) {
    return this.sourcing.get(source);
  }
  listSourcing() {
    return [...this.sourcing.keys()];
  }
  registerTrend(connector: TrendConnector): this {
    if (this.trends.has(connector.source))
      throw new Error('Trend connector already registered for source "' + connector.source + '".');
    this.trends.set(connector.source, connector);
    return this;
  }
  getTrend(source: string) {
    return this.trends.get(source);
  }
  listTrends() {
    return [...this.trends.keys()];
  }
  registerConsumerResearch(connector: ConsumerResearchConnector): this {
    if (this.consumerResearch.has(connector.source))
      throw new Error(
        'Consumer research connector already registered for source "' + connector.source + '".',
      );
    this.consumerResearch.set(connector.source, connector);
    return this;
  }
  getConsumerResearch(source: string) {
    return this.consumerResearch.get(source);
  }
  listConsumerResearch() {
    return [...this.consumerResearch.keys()];
  }
}

export function emptySource(
  connectorId: string,
  sourceType: ConnectorSourceType,
  retrievedAt: string,
  sourceUrl?: string,
): ConnectorSource {
  return {
    connectorId,
    sourceType,
    retrievedAt,
    ...(sourceUrl === undefined ? {} : { sourceUrl }),
  };
}
