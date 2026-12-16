import type {
  PageHost,
  PlatformOperation,
  PlatformRequest,
  PlatformResult,
} from '@product-scout/platform-contract';
import { MarketplacePageTaskRunner } from '@product-scout/platform-kit/page';

import { TEMU_MANIFEST } from './manifest.ts';
import { temuAdapter } from './page.ts';

const TEMU_URLS = {
  search: (query: string) =>
    'https://www.temu.com/search_result.html?search_key=' + encodeURIComponent(query),
  product: (id: string) => 'https://www.temu.com/goods/' + encodeURIComponent(id),
  seller: (id: string) => 'https://www.temu.com/mall.html?mall_id=' + encodeURIComponent(id),
  reviews: (id: string) => 'https://www.temu.com/goods/' + encodeURIComponent(id) + '/reviews',
};

export class TemuPageDriver {
  readonly platform = TEMU_MANIFEST.id;
  readonly operations = [
    'marketplace.search',
    'marketplace.productDetail',
    'marketplace.sellerDetail',
    'marketplace.reviews',
  ] as const satisfies readonly PlatformOperation[];

  private readonly runner: MarketplacePageTaskRunner;

  constructor(adapter = temuAdapter) {
    this.runner = new MarketplacePageTaskRunner({
      manifest: TEMU_MANIFEST,
      adapter: adapter as never,
      urls: TEMU_URLS,
    });
  }

  execute<Op extends PlatformOperation>(
    request: PlatformRequest<Op>,
    host: PageHost,
  ): Promise<PlatformResult<Op>> {
    return this.runner.execute(request, host);
  }
}

export const temuPageDriver = new TemuPageDriver();
