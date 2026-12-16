import type {
  PageHost,
  PlatformManifest,
  PlatformOperation,
  PlatformRequest,
  PlatformResult,
} from '@product-scout/platform-contract';
import { MarketplacePageTaskRunner } from '@product-scout/platform-kit/page';

import { AMAZON_MANIFEST } from './manifest.ts';
import { AmazonAdapter, amazonAdapter } from './page.ts';

const AMAZON_URLS = {
  search: (query: string) => `https://www.amazon.com/s?k=${encodeURIComponent(query)}`,
  product: (id: string) => `https://www.amazon.com/dp/${encodeURIComponent(id)}`,
  seller: (id: string) => `https://www.amazon.com/sp?seller=${encodeURIComponent(id)}`,
  reviews: (id: string) => `https://www.amazon.com/product-reviews/${encodeURIComponent(id)}`,
};

export class AmazonPageDriver {
  readonly platform = AMAZON_MANIFEST.id;
  readonly operations = [
    'marketplace.search',
    'marketplace.productDetail',
    'marketplace.sellerDetail',
    'marketplace.reviews',
  ] as const satisfies readonly PlatformOperation[];

  private readonly runner: MarketplacePageTaskRunner;

  constructor(
    adapter: AmazonAdapter = amazonAdapter,
    manifest: PlatformManifest = AMAZON_MANIFEST,
  ) {
    this.runner = new MarketplacePageTaskRunner({
      manifest,
      adapter: adapter as never,
      urls: AMAZON_URLS,
    });
  }

  execute<Op extends PlatformOperation>(
    request: PlatformRequest<Op>,
    host: PageHost,
  ): Promise<PlatformResult<Op>> {
    return this.runner.execute(request, host);
  }
}

export const amazonPageDriver = new AmazonPageDriver();
