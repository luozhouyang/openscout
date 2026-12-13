import { ConnectorRegistry } from '@product-scout/connector-sdk';
import type {
  CollectResultPayload,
  ListingDetail,
  NormalizedListing,
  NormalizedReview,
  SellerDetail,
} from '@product-scout/contracts';
import { describe, expect, it } from 'vitest';

import { AmazonConnector } from './amazon/connector.ts';
import {
  CollectionGatewayError,
  createExtensionCollectionGateway,
  type CollectionGateway,
  type CollectionGatewayRequest,
} from './collection-gateway.ts';
import { EtsyConnector } from './etsy/connector.ts';
import { registerMarketplaceConnectors } from './register.ts';
import { TemuConnector } from './temu/connector.ts';

const NOW = '2026-12-07T00:00:00.000Z';
const ETSY_SEARCH_URL = 'https://www.etsy.com/search?q=wall%20art';
const TEMU_SEARCH_URL = 'https://www.temu.com/search_result.html?search_key=wall%20art';
const AMAZON_SEARCH_URL = 'https://www.amazon.com/s?k=wall%20art';
const AMAZON_ASIN = 'B0DCGLKZCQ';
const AMAZON_LISTING_URL = `https://www.amazon.com/dp/${AMAZON_ASIN}`;

function collectPayload(overrides: Partial<CollectResultPayload> = {}): CollectResultPayload {
  return {
    taskId: 'task-1',
    platform: 'etsy',
    pageUrl: ETSY_SEARCH_URL,
    records: [],
    extractedAt: NOW,
    warnings: [],
    ...overrides,
  };
}

function listing(overrides: Partial<NormalizedListing> = {}): NormalizedListing {
  return {
    platform: 'etsy',
    externalId: 'listing-1',
    title: 'Handmade ceramic mug',
    url: 'https://www.etsy.com/listing/1/handmade-ceramic-mug',
    price: { amount: 24, currency: 'USD' },
    images: [],
    attributes: {},
    source: {
      sourceUrl: ETSY_SEARCH_URL,
      collectedAt: NOW,
      extractionMethod: 'dom-selector',
    },
    ...overrides,
  };
}

function temuListing(overrides: Partial<NormalizedListing> = {}): NormalizedListing {
  return {
    platform: 'temu',
    externalId: 'temu-goods-1',
    title: 'Cotton canvas tote bag',
    url: 'https://www.temu.com/goods/1.html',
    price: { amount: 8.99, currency: 'USD' },
    images: [],
    attributes: { goodsId: '1' },
    source: {
      sourceUrl: TEMU_SEARCH_URL,
      collectedAt: NOW,
      extractionMethod: 'dom',
    },
    ...overrides,
  };
}

function amazonListing(overrides: Partial<NormalizedListing> = {}): NormalizedListing {
  return {
    platform: 'amazon',
    externalId: AMAZON_ASIN,
    title: 'Ceramic mug',
    url: AMAZON_LISTING_URL,
    price: { amount: 34.99, currency: 'USD' },
    images: [],
    attributes: { asin: AMAZON_ASIN },
    source: {
      sourceUrl: AMAZON_SEARCH_URL,
      collectedAt: NOW,
      extractionMethod: 'dom-selector',
    },
    ...overrides,
  };
}

function amazonListingDetail(overrides: Partial<ListingDetail> = {}): ListingDetail {
  return {
    id: `amazon-listing-${AMAZON_ASIN}`,
    platform: 'amazon',
    externalId: AMAZON_ASIN,
    url: AMAZON_LISTING_URL,
    title: 'Ceramic mug',
    imageUrls: [],
    images: [],
    attributes: { asin: AMAZON_ASIN },
    firstSeenAt: NOW,
    lastSeenAt: NOW,
    ...overrides,
  };
}

function listingDetail(overrides: Partial<ListingDetail> = {}): ListingDetail {
  return {
    id: 'etsy-listing-listing-1',
    platform: 'etsy',
    externalId: 'listing-1',
    url: 'https://www.etsy.com/listing/1/handmade-ceramic-mug',
    title: 'Handmade ceramic mug',
    imageUrls: [],
    images: [],
    attributes: {},
    firstSeenAt: NOW,
    lastSeenAt: NOW,
    ...overrides,
  };
}

function sellerDetail(overrides: Partial<SellerDetail> = {}): SellerDetail {
  return {
    id: 'etsy-seller-shop-1',
    platform: 'etsy',
    externalId: 'shop-1',
    name: 'Clay Studio',
    shopUrl: 'https://www.etsy.com/shop/shop-1',
    metadata: {},
    ...overrides,
  };
}

function review(overrides: Partial<NormalizedReview> = {}): NormalizedReview {
  return {
    id: 'etsy-review-review-1',
    listingId: 'listing-1',
    externalId: 'review-1',
    rating: 5,
    content: 'Lovely mug',
    createdAt: NOW,
    collectedAt: NOW,
    ...overrides,
  };
}

function gatewayReturning(result: CollectResultPayload): {
  gateway: CollectionGateway;
  calls: CollectionGatewayRequest[];
} {
  const calls: CollectionGatewayRequest[] = [];
  return {
    gateway: {
      async collect(input): Promise<CollectResultPayload> {
        calls.push(input);
        return result;
      },
    },
    calls,
  };
}

function failingGateway(error: unknown): CollectionGateway {
  return {
    async collect(): Promise<CollectResultPayload> {
      throw error;
    },
  };
}

describe('marketplace connector capabilities', () => {
  it('declares only capabilities backed by the extension adapters', () => {
    const { gateway } = gatewayReturning(collectPayload());

    expect(new EtsyConnector({ gateway }).capabilities).toEqual({
      searchProducts: true,
      getProductDetail: true,
      getSellerDetail: true,
      getReviews: true,
      getSearchMetrics: false,
      getSalesMetrics: false,
    });
    expect(new TemuConnector({ gateway }).capabilities).toEqual({
      searchProducts: true,
      getProductDetail: true,
      getSellerDetail: true,
      getReviews: true,
      getSearchMetrics: false,
      getSalesMetrics: false,
    });
    expect(new AmazonConnector({ gateway }).capabilities).toEqual({
      searchProducts: true,
      getProductDetail: true,
      getSellerDetail: true,
      getReviews: true,
      getSearchMetrics: false,
      getSalesMetrics: false,
    });
  });
});

describe('EtsyConnector', () => {
  it('delegates search to the collection gateway with an encoded Etsy URL', async () => {
    const { gateway, calls } = gatewayReturning(collectPayload({ records: [listing()] }));

    const result = await new EtsyConnector({ gateway }).searchProducts({
      query: 'wall art',
      limit: 5,
      cursor: 'checkpoint-1',
    });

    expect(calls).toEqual([
      {
        platform: 'etsy',
        action: 'search',
        url: ETSY_SEARCH_URL,
        query: 'wall art',
        maxItems: 5,
        checkpoint: 'checkpoint-1',
      },
    ]);
    expect(result.status).toBe('success');
    expect(result.data).toEqual([listing()]);
    expect(result.source).toMatchObject({
      connectorId: 'etsy',
      sourceType: 'marketplace',
      sourceUrl: ETSY_SEARCH_URL,
      retrievedAt: NOW,
    });
  });

  it('encodes reserved characters in the search query', async () => {
    const { gateway, calls } = gatewayReturning(collectPayload());

    await new EtsyConnector({ gateway }).searchProducts({ query: 'wall art & décor' });

    expect(calls[0]?.url).toBe('https://www.etsy.com/search?q=wall%20art%20%26%20d%C3%A9cor');
  });

  it('reports partial when the gateway returns warnings', async () => {
    const { gateway } = gatewayReturning(
      collectPayload({ records: [listing()], warnings: ['search result 1: price missing'] }),
    );

    const result = await new EtsyConnector({ gateway }).searchProducts({ query: 'wall art' });

    expect(result.status).toBe('partial');
    expect(result.metadata?.warnings).toEqual(['search result 1: price missing']);
  });

  it('surfaces unsupported search filters as warnings and reports partial', async () => {
    const { gateway } = gatewayReturning(collectPayload({ records: [listing()] }));

    const result = await new EtsyConnector({ gateway }).searchProducts({
      query: 'wall art',
      market: 'US',
      category: 'mugs',
      filters: { color: 'red' },
    });

    expect(result.status).toBe('partial');
    expect(result.metadata?.warnings).toHaveLength(3);
    expect(result.metadata?.warnings?.join(' ')).toMatch(/market filtering/);
    expect(result.metadata?.warnings?.join(' ')).toMatch(/category filtering/);
    expect(result.metadata?.warnings?.join(' ')).toMatch(/search filters/);
  });

  it('returns an honest empty success for an empty search result set', async () => {
    const { gateway } = gatewayReturning(collectPayload());

    const result = await new EtsyConnector({ gateway }).searchProducts({ query: 'wall art' });

    expect(result.status).toBe('success');
    expect(result.data).toEqual([]);
    expect(result.metadata?.completeness).toBe(0);
  });

  it('rejects a gateway payload for another platform as INVALID_RESPONSE', async () => {
    const { gateway } = gatewayReturning(collectPayload({ platform: 'temu' }));

    const result = await new EtsyConnector({ gateway }).searchProducts({ query: 'wall art' });

    expect(result.status).toBe('failed');
    expect(result.error?.code).toBe('INVALID_RESPONSE');
    expect(result.data).toBeUndefined();
  });

  it('rejects records carrying another platform as INVALID_RESPONSE', async () => {
    const { gateway } = gatewayReturning(
      collectPayload({ records: [listing({ platform: 'temu' })] }),
    );

    const result = await new EtsyConnector({ gateway }).searchProducts({ query: 'wall art' });

    expect(result.status).toBe('failed');
    expect(result.error?.code).toBe('INVALID_RESPONSE');
  });

  it('fails instead of dropping records that do not match the normalized listing schema', async () => {
    const { gateway } = gatewayReturning(
      collectPayload({ records: [{ platform: 'etsy', externalId: 'broken' }] }),
    );

    const result = await new EtsyConnector({ gateway }).searchProducts({ query: 'wall art' });

    expect(result.status).toBe('failed');
    expect(result.data).toBeUndefined();
    expect(result.error?.code).toBe('INVALID_RESPONSE');
  });

  it('returns unavailable when no collection gateway is configured', async () => {
    const result = await new EtsyConnector().searchProducts({ query: 'wall art' });

    expect(result.status).toBe('unavailable');
    expect(result.error?.code).toBe('CONNECTOR_UNAVAILABLE');
  });

  it('rejects an empty query without calling the gateway', async () => {
    const { gateway, calls } = gatewayReturning(collectPayload());

    const result = await new EtsyConnector({ gateway }).searchProducts({ query: '   ' });

    expect(result.status).toBe('failed');
    expect(result.error?.code).toBe('INVALID_INPUT');
    expect(calls).toHaveLength(0);
  });

  it('delegates product detail and parses the listing detail record', async () => {
    const detail = listingDetail();
    const { gateway, calls } = gatewayReturning(
      collectPayload({ records: [detail], pageUrl: detail.url }),
    );

    const result = await new EtsyConnector({ gateway }).getProductDetail({
      externalId: 'listing-1',
    });

    expect(calls[0]).toEqual({
      platform: 'etsy',
      action: 'listing_detail',
      url: 'https://www.etsy.com/listing/listing-1',
    });
    expect(result.status).toBe('success');
    expect(result.data).toEqual(detail);
  });

  it('delegates seller detail for Etsy', async () => {
    const seller = sellerDetail();
    const { gateway, calls } = gatewayReturning(
      collectPayload({ records: [seller], pageUrl: seller.shopUrl }),
    );

    const result = await new EtsyConnector({ gateway }).getSellerDetail({
      externalId: 'shop-1',
    });

    expect(calls[0]).toEqual({
      platform: 'etsy',
      action: 'seller_detail',
      url: 'https://www.etsy.com/shop/shop-1',
    });
    expect(result.status).toBe('success');
    expect(result.data?.externalId).toBe('shop-1');
  });

  it('requests the listing URL for inline reviews and parses normalized reviews', async () => {
    const { gateway, calls } = gatewayReturning(
      collectPayload({
        records: [review()],
        pageUrl: 'https://www.etsy.com/listing/listing-1',
      }),
    );

    const result = await new EtsyConnector({ gateway }).getReviews({
      listingExternalId: 'listing-1',
    });

    // A dedicated /reviews URL 302s back to the listing and the navigation
    // gate rejects the path change; reviews render inline on the detail page.
    expect(calls[0]).toEqual({
      platform: 'etsy',
      action: 'reviews',
      url: 'https://www.etsy.com/listing/listing-1',
    });
    expect(result.status).toBe('success');
    expect(result.data).toEqual([review()]);
  });

  it('fails when a detail request yields no record', async () => {
    const { gateway } = gatewayReturning(collectPayload());

    const result = await new EtsyConnector({ gateway }).getProductDetail({
      externalId: 'listing-1',
    });

    expect(result.status).toBe('failed');
    expect(result.error?.code).toBe('EMPTY_RESULT');
  });
});

describe('TemuConnector', () => {
  it('delegates search to the collection gateway with an encoded Temu URL', async () => {
    const { gateway, calls } = gatewayReturning(
      collectPayload({ platform: 'temu', pageUrl: TEMU_SEARCH_URL, records: [temuListing()] }),
    );

    const result = await new TemuConnector({ gateway }).searchProducts({ query: 'wall art' });

    expect(calls[0]).toEqual({
      platform: 'temu',
      action: 'search',
      url: TEMU_SEARCH_URL,
      query: 'wall art',
    });
    expect(result.status).toBe('success');
    expect(result.data).toEqual([temuListing()]);
  });

  it('delegates seller detail to the Temu mall URL', async () => {
    const seller = sellerDetail({
      id: 'temu-seller-shop-1',
      platform: 'temu',
      shopUrl: 'https://www.temu.com/mall.html?mall_id=shop-1',
    });
    const { gateway, calls } = gatewayReturning(
      collectPayload({ platform: 'temu', records: [seller], pageUrl: seller.shopUrl }),
    );

    const result = await new TemuConnector({ gateway }).getSellerDetail?.({
      externalId: 'shop-1',
    });

    expect(calls[0]).toEqual({
      platform: 'temu',
      action: 'seller_detail',
      url: 'https://www.temu.com/mall.html?mall_id=shop-1',
    });
    expect(result?.status).toBe('success');
    expect(result?.data?.externalId).toBe('shop-1');
  });
});

describe('AmazonConnector', () => {
  it('delegates search to the collection gateway with an encoded Amazon URL', async () => {
    const { gateway, calls } = gatewayReturning(
      collectPayload({
        platform: 'amazon',
        pageUrl: AMAZON_SEARCH_URL,
        records: [amazonListing()],
      }),
    );

    const result = await new AmazonConnector({ gateway }).searchProducts({
      query: 'wall art',
      limit: 5,
    });

    expect(calls[0]).toEqual({
      platform: 'amazon',
      action: 'search',
      url: AMAZON_SEARCH_URL,
      query: 'wall art',
      maxItems: 5,
    });
    expect(result.status).toBe('success');
    expect(result.data).toEqual([amazonListing()]);
  });

  it('delegates product detail using the canonical /dp/ASIN URL', async () => {
    const detail = amazonListingDetail();
    const { gateway, calls } = gatewayReturning(
      collectPayload({ platform: 'amazon', pageUrl: detail.url, records: [detail] }),
    );

    const result = await new AmazonConnector({ gateway }).getProductDetail({
      externalId: AMAZON_ASIN,
    });

    expect(calls[0]).toEqual({
      platform: 'amazon',
      action: 'listing_detail',
      url: AMAZON_LISTING_URL,
    });
    expect(result.status).toBe('success');
    expect(result.data).toEqual(detail);
  });

  it('delegates seller detail to the Amazon /sp seller URL', async () => {
    const seller = sellerDetail({
      id: 'amazon-seller-seller-1',
      platform: 'amazon',
      externalId: 'seller-1',
      shopUrl: 'https://www.amazon.com/sp?seller=seller-1',
    });
    const { gateway, calls } = gatewayReturning(
      collectPayload({ platform: 'amazon', records: [seller], pageUrl: seller.shopUrl }),
    );
    const connector = new AmazonConnector({ gateway });

    const result = await connector.getSellerDetail?.({ externalId: 'seller-1' });

    expect(calls[0]).toEqual({
      platform: 'amazon',
      action: 'seller_detail',
      url: 'https://www.amazon.com/sp?seller=seller-1',
    });
    expect(result?.status).toBe('success');
    expect(result?.data?.externalId).toBe('seller-1');
  });

  it('delegates reviews using the canonical /product-reviews/ASIN URL', async () => {
    const record = review({
      id: 'amazon-review-1',
      listingId: AMAZON_ASIN,
      externalId: 'R1AMZTEST001',
    });
    const { gateway, calls } = gatewayReturning(
      collectPayload({
        platform: 'amazon',
        pageUrl: `https://www.amazon.com/product-reviews/${AMAZON_ASIN}`,
        records: [record],
      }),
    );

    const result = await new AmazonConnector({ gateway }).getReviews({
      listingExternalId: AMAZON_ASIN,
      limit: 10,
    });

    expect(calls[0]).toEqual({
      platform: 'amazon',
      action: 'reviews',
      url: `https://www.amazon.com/product-reviews/${AMAZON_ASIN}`,
      maxItems: 10,
    });
    expect(result.status).toBe('success');
    expect(result.data).toEqual([record]);
  });
});

describe('collection gateway failure mapping', () => {
  it('maps a rate-limit failure to rate_limited', async () => {
    const connector = new EtsyConnector({
      gateway: failingGateway(
        new CollectionGatewayError('RATE_LIMITED', 'Slow down', {
          retryable: true,
          status: 'rate_limited',
        }),
      ),
    });

    const result = await connector.searchProducts({ query: 'wall art' });

    expect(result.status).toBe('rate_limited');
    expect(result.error?.retryable).toBe(true);
  });

  it('maps a disconnected browser to unavailable and keeps the original code', async () => {
    const connector = new EtsyConnector({
      gateway: failingGateway(
        new CollectionGatewayError('BROWSER_DISCONNECTED', 'Extension client disconnected', {
          retryable: true,
        }),
      ),
    });

    const result = await connector.searchProducts({ query: 'wall art' });

    expect(result.status).toBe('unavailable');
    expect(result.error?.retryable).toBe(true);
    expect(result.metadata?.warnings?.join(' ')).toContain('BROWSER_DISCONNECTED');
  });

  it.each([
    { errorCode: 'RATE_LIMITED', status: 'rate_limited' },
    { errorCode: 'BROWSER_DISCONNECTED', status: 'unavailable' },
    { errorCode: 'FORBIDDEN', status: 'failed' },
    { errorCode: 'CAPTCHA', status: 'failed' },
  ] as const)(
    'maps plain-object errorCode $errorCode to $status',
    async ({ errorCode, status }) => {
      const connector = new EtsyConnector({
        gateway: failingGateway({ errorCode, message: `${errorCode} signal` }),
      });

      const result = await connector.searchProducts({ query: 'wall art' });

      expect(result.status).toBe(status);
      expect(result.data).toBeUndefined();
      if (status === 'failed') {
        expect(result.error?.code).toBe(errorCode);
        expect(result.error?.retryable).toBe(false);
      }
      if (status === 'unavailable') {
        expect(result.metadata?.warnings?.join(' ')).toContain(errorCode);
      }
    },
  );

  it('reads the extension error code preserved in bridge context', async () => {
    const connector = new EtsyConnector({
      gateway: failingGateway({
        code: 'EXTRACTION_FAILED',
        message: 'page blocked',
        retryable: false,
        context: { taskId: 'task-1', extensionErrorCode: 'CAPTCHA' },
      }),
    });

    const result = await connector.searchProducts({ query: 'wall art' });

    expect(result.status).toBe('failed');
    expect(result.error?.code).toBe('CAPTCHA');
    expect(result.error?.retryable).toBe(false);
  });

  it('maps an unknown error to failed without inventing data', async () => {
    const connector = new EtsyConnector({
      gateway: failingGateway(new Error('selector exploded')),
    });

    const result = await connector.searchProducts({ query: 'wall art' });

    expect(result.status).toBe('failed');
    expect(result.data).toBeUndefined();
    expect(result.error).toMatchObject({ message: 'selector exploded', retryable: false });
  });
});

describe('extension collection gateway adapter', () => {
  it('sends one collect task and returns the aggregated result payload', async () => {
    const sent: CollectionGatewayRequest[] = [];
    const gateway = createExtensionCollectionGateway({
      async sendTask(input) {
        sent.push(input);
        return {
          taskId: 'extension-task-1',
          platform: 'etsy',
          pageUrl: ETSY_SEARCH_URL,
          records: [listing()],
          extractedAt: NOW,
          warnings: ['one warning'],
        };
      },
    });

    const result = await gateway.collect({
      platform: 'etsy',
      action: 'search',
      url: ETSY_SEARCH_URL,
      query: 'wall art',
    });

    expect(sent).toEqual([
      { platform: 'etsy', action: 'search', url: ETSY_SEARCH_URL, query: 'wall art' },
    ]);
    expect(result).toEqual({
      taskId: 'extension-task-1',
      platform: 'etsy',
      pageUrl: ETSY_SEARCH_URL,
      records: [listing()],
      extractedAt: NOW,
      warnings: ['one warning'],
    });
  });

  it('forwards nextCheckpoint and surfaces it as metadata.nextCursor', async () => {
    const gateway = createExtensionCollectionGateway({
      async sendTask() {
        return {
          taskId: 'extension-task-2',
          platform: 'etsy',
          pageUrl: ETSY_SEARCH_URL,
          records: [listing()],
          extractedAt: NOW,
          warnings: [],
          nextCheckpoint: 'page-2',
        };
      },
    });

    const payload = await gateway.collect({
      platform: 'etsy',
      action: 'search',
      url: ETSY_SEARCH_URL,
      query: 'wall art',
    });
    expect(payload.nextCheckpoint).toBe('page-2');

    const result = await new EtsyConnector({ gateway }).searchProducts({ query: 'wall art' });
    expect(result.status).toBe('partial');
    expect(result.metadata?.nextCursor).toBe('page-2');
    expect(result.metadata?.warnings?.join(' ')).toMatch(/checkpoint as the cursor/);
  });
});

describe('marketplace connector registration', () => {
  it('registers Etsy, Temu and Amazon in a shared registry', () => {
    const { gateway } = gatewayReturning(collectPayload());
    const registry = registerMarketplaceConnectors(new ConnectorRegistry(), gateway);

    expect(registry.listMarketplaces()).toEqual(['etsy', 'temu', 'amazon']);
    expect(registry.getMarketplace('etsy')?.id).toBe('etsy');
    expect(registry.getMarketplace('temu')?.id).toBe('temu');
    expect(registry.getMarketplace('temu')?.capabilities.getSellerDetail).toBe(true);
    expect(registry.getMarketplace('amazon')?.capabilities).toEqual({
      searchProducts: true,
      getProductDetail: true,
      getSellerDetail: true,
      getReviews: true,
      getSearchMetrics: false,
      getSalesMetrics: false,
    });
  });

  it('throws on duplicate platform registration instead of silently overwriting', () => {
    const { gateway } = gatewayReturning(collectPayload());
    const registry = registerMarketplaceConnectors(new ConnectorRegistry(), gateway);

    expect(() => registerMarketplaceConnectors(registry, gateway)).toThrow(
      /already registered for platform "etsy"/,
    );
  });
});
