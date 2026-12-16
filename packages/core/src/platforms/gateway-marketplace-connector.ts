import {
  ListingDetailSchema,
  NormalizedListingSchema,
  NormalizedReviewSchema,
  SellerDetailSchema,
  type CollectAction,
  type CollectPlatform,
  type CollectResultPayload,
  type ListingDetail,
  type NormalizedListing,
  type NormalizedReview,
  type SellerDetail,
} from '@product-scout/contracts';
import type { PlatformManifest } from '@product-scout/platform-contract';

import type {
  ConnectorError,
  ConnectorMetadata,
  ConnectorRateLimit,
  ConnectorResult,
  ConnectorSource,
  ConnectorStatus,
  MarketplaceCapabilities,
  MarketplaceConnector,
  ProductDetailInput,
  ProductSearchInput,
  ReviewQuery,
  SellerDetailInput,
} from './connector-types.ts';
import { emptySource } from './connector-types.ts';

export interface CollectionGatewayRequest {
  platform: CollectPlatform;
  action: CollectAction;
  url: string;
  query?: string;
  maxItems?: number;
  checkpoint?: string;
}

export interface CollectionGateway {
  collect(input: CollectionGatewayRequest): Promise<CollectResultPayload>;
}

export interface GatewayMarketplaceConnectorOptions {
  manifest: PlatformManifest;
  gateway?: CollectionGateway;
  now?: () => Date;
  rateLimit?: ConnectorRateLimit;
}

interface UrlBuilders {
  search(q: string): string;
  product(id: string): string;
  seller(id: string): string;
  reviews(id: string): string;
}
const URL_BUILDERS: Record<string, UrlBuilders> = {
  amazon: {
    search: (q) => 'https://www.amazon.com/s?k=' + encodeURIComponent(q),
    product: (id) => 'https://www.amazon.com/dp/' + encodeURIComponent(id),
    seller: (id) => 'https://www.amazon.com/sp?seller=' + encodeURIComponent(id),
    reviews: (id) => 'https://www.amazon.com/product-reviews/' + encodeURIComponent(id),
  },
  etsy: {
    search: (q) => 'https://www.etsy.com/search?q=' + encodeURIComponent(q),
    product: (id) => 'https://www.etsy.com/listing/' + encodeURIComponent(id),
    seller: (id) => 'https://www.etsy.com/shop/' + encodeURIComponent(id),
    reviews: (id) => 'https://www.etsy.com/listing/' + encodeURIComponent(id),
  },
  temu: {
    search: (q) => 'https://www.temu.com/search_result.html?search_key=' + encodeURIComponent(q),
    product: (id) => 'https://www.temu.com/goods/' + encodeURIComponent(id),
    seller: (id) => 'https://www.temu.com/mall.html?mall_id=' + encodeURIComponent(id),
    reviews: (id) => 'https://www.temu.com/goods/' + encodeURIComponent(id) + '/reviews',
  },
};

function capabilitiesFor(manifest: PlatformManifest): MarketplaceCapabilities {
  return {
    searchProducts: manifest.capabilities['marketplace.search'] === true,
    getProductDetail: manifest.capabilities['marketplace.productDetail'] === true,
    getSellerDetail: manifest.capabilities['marketplace.sellerDetail'] === true,
    getReviews: manifest.capabilities['marketplace.reviews'] === true,
    getSearchMetrics: false,
    getSalesMetrics: false,
  };
}

export class GatewayMarketplaceConnector implements MarketplaceConnector {
  readonly id: string;
  readonly platform: CollectPlatform;
  readonly capabilities: MarketplaceCapabilities;
  readonly rateLimit?: ConnectorRateLimit;
  private readonly manifest: PlatformManifest;
  private readonly gateway: CollectionGateway | undefined;
  private readonly now: () => Date;
  private readonly urls: UrlBuilders;

  constructor(options: GatewayMarketplaceConnectorOptions) {
    const urls = URL_BUILDERS[options.manifest.id];
    if (urls === undefined)
      throw new Error('No URL builders configured for platform ' + options.manifest.id);
    this.id = options.manifest.id;
    this.platform = options.manifest.id as CollectPlatform;
    this.manifest = options.manifest;
    this.gateway = options.gateway;
    this.now = options.now ?? (() => new Date());
    this.capabilities = capabilitiesFor(options.manifest);
    this.urls = urls;
    if (options.rateLimit !== undefined) this.rateLimit = options.rateLimit;
  }

  async searchProducts(input: ProductSearchInput): Promise<ConnectorResult<NormalizedListing[]>> {
    if (!this.capabilities.searchProducts) return this.unsupported();
    const query = input.query.trim();
    if (query.length === 0)
      return this.failure('INVALID_INPUT', 'A non-empty search query is required.', false);
    return this.collect({
      action: 'search',
      url: this.urls.search(query),
      query,
      ...(input.limit === undefined ? {} : { maxItems: input.limit }),
      parse: (records) => this.parseList(records, NormalizedListingSchema),
    });
  }

  async getProductDetail(input: ProductDetailInput): Promise<ConnectorResult<ListingDetail>> {
    if (!this.capabilities.getProductDetail) return this.unsupported();
    if (input.externalId.trim() === '' && input.url === undefined)
      return this.failure('INVALID_INPUT', 'externalId or url is required.', false);
    const result = await this.collect<unknown>({
      action: 'listing_detail',
      url: input.url ?? this.urls.product(input.externalId),
      parse: (records) => this.parseList(records, ListingDetailSchema),
    });
    return this.firstRecord(result) as ConnectorResult<ListingDetail>;
  }

  async getSellerDetail(input: SellerDetailInput): Promise<ConnectorResult<SellerDetail>> {
    if (!this.capabilities.getSellerDetail) return this.unsupported();
    if (input.externalId.trim() === '' && input.url === undefined)
      return this.failure('INVALID_INPUT', 'externalId or url is required.', false);
    const result = await this.collect<unknown>({
      action: 'seller_detail',
      url: input.url ?? this.urls.seller(input.externalId),
      parse: (records) => this.parseList(records, SellerDetailSchema),
    });
    return this.firstRecord(result) as ConnectorResult<SellerDetail>;
  }

  async getReviews(input: ReviewQuery): Promise<ConnectorResult<NormalizedReview[]>> {
    if (!this.capabilities.getReviews) return this.unsupported();
    if (input.listingExternalId.trim() === '')
      return this.failure('INVALID_INPUT', 'listingExternalId is required.', false);
    return this.collect({
      action: 'reviews',
      url: this.urls.reviews(input.listingExternalId),
      ...(input.limit === undefined ? {} : { maxItems: input.limit }),
      ...(input.cursor === undefined ? {} : { checkpoint: input.cursor }),
      parse: (records) => this.parseList(records, NormalizedReviewSchema),
    });
  }

  private async collect<T>(options: {
    action: CollectAction;
    url: string;
    query?: string;
    maxItems?: number;
    checkpoint?: string;
    parse: (records: unknown[]) => { ok: true; data: T[] } | { ok: false; message: string };
  }): Promise<ConnectorResult<T[]>> {
    const retrievedAt = this.now().toISOString();
    const source = emptySource(this.id, 'marketplace', retrievedAt, options.url);
    if (this.gateway === undefined)
      return {
        status: 'unavailable',
        source,
        error: {
          code: 'CONNECTOR_UNAVAILABLE',
          message: 'Collection gateway is not connected.',
          retryable: true,
        },
      };
    let payload: CollectResultPayload;
    try {
      payload = await this.gateway.collect({
        platform: this.platform,
        action: options.action,
        url: options.url,
        ...(options.query === undefined ? {} : { query: options.query }),
        ...(options.maxItems === undefined ? {} : { maxItems: options.maxItems }),
        ...(options.checkpoint === undefined ? {} : { checkpoint: options.checkpoint }),
      });
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error
          ? String((error as { code: unknown }).code)
          : 'CONNECTOR_FAILED';
      const message = error instanceof Error ? error.message : String(error);
      if (code === 'RATE_LIMITED')
        return { status: 'rate_limited', source, error: { code, message, retryable: true } };
      if (code === 'CONNECTOR_UNAVAILABLE' || code === 'BROWSER_DISCONNECTED')
        return { status: 'unavailable', source, error: { code, message, retryable: true } };
      return { status: 'failed', source, error: { code, message, retryable: false } };
    }
    const parsed = options.parse(payload.records);
    if (!parsed.ok)
      return {
        status: 'failed',
        source: { ...source, sourceUrl: payload.pageUrl },
        error: { code: 'INVALID_RESPONSE', message: parsed.message, retryable: false },
      };
    const metadata: ConnectorMetadata = {
      warnings: payload.warnings,
      ...(payload.nextCheckpoint === undefined ? {} : { nextCursor: payload.nextCheckpoint }),
    };
    return {
      status: payload.warnings.length > 0 ? 'partial' : 'success',
      data: parsed.data,
      source: { ...source, sourceUrl: payload.pageUrl, retrievedAt: payload.extractedAt },
      metadata,
    };
  }

  private parseList<T>(
    records: unknown[],
    schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } },
  ): { ok: true; data: T[] } | { ok: false; message: string } {
    const data: T[] = [];
    for (const record of records) {
      const parsed = schema.safeParse(record);
      if (!parsed.success)
        return { ok: false, message: 'A collected record did not match the domain schema.' };
      data.push(parsed.data);
    }
    return { ok: true, data };
  }

  private firstRecord<T>(result: ConnectorResult<T[]>): ConnectorResult<T> {
    const common = {
      status: result.status,
      source: result.source,
      ...(result.metadata === undefined ? {} : { metadata: result.metadata }),
      ...(result.error === undefined ? {} : { error: result.error }),
    };
    if (result.status === 'success' || result.status === 'partial')
      return { ...common, data: result.data?.[0] };
    return common;
  }

  private unsupported<T>(): ConnectorResult<T> {
    return {
      status: 'unsupported',
      source: emptySource(this.id, 'marketplace', this.now().toISOString()),
      error: { code: 'UNSUPPORTED', message: 'Operation is not supported.', retryable: false },
    };
  }

  private failure<T>(code: string, message: string, retryable: boolean): ConnectorResult<T> {
    return {
      status: 'failed',
      source: emptySource(this.id, 'marketplace', this.now().toISOString()),
      error: { code, message, retryable },
    };
  }
}
