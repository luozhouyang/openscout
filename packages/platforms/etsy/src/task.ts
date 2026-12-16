import type {
  PageHost,
  PlatformOperation,
  PlatformRequest,
  PlatformResult,
} from '@product-scout/platform-contract';
import { MarketplacePageTaskRunner } from '@product-scout/platform-kit/page';

import { ETSY_MANIFEST } from './manifest.ts';
import { etsyAdapter } from './page.ts';

const ETSY_URLS = {
  search: (query: string) => 'https://www.etsy.com/search?q=' + encodeURIComponent(query),
  product: (id: string) => 'https://www.etsy.com/listing/' + encodeURIComponent(id),
  seller: (id: string) => 'https://www.etsy.com/shop/' + encodeURIComponent(id),
  reviews: (id: string) => 'https://www.etsy.com/listing/' + encodeURIComponent(id),
};

export class EtsyPageDriver {
  readonly platform = ETSY_MANIFEST.id;
  readonly operations = [
    'marketplace.search',
    'marketplace.productDetail',
    'marketplace.sellerDetail',
    'marketplace.reviews',
  ] as const satisfies readonly PlatformOperation[];

  private readonly runner: MarketplacePageTaskRunner;

  constructor(adapter = etsyAdapter) {
    this.runner = new MarketplacePageTaskRunner({
      manifest: ETSY_MANIFEST,
      adapter: adapter as never,
      urls: ETSY_URLS,
    });
  }

  execute<Op extends PlatformOperation>(
    request: PlatformRequest<Op>,
    host: PageHost,
  ): Promise<PlatformResult<Op>> {
    return this.runner.execute(request, host);
  }
}

export const etsyPageDriver = new EtsyPageDriver();
