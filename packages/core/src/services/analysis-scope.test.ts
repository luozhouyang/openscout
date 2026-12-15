import { describe, expect, it } from 'vitest';

import { METRIC_DEFINITIONS, marketScope, productScope } from './analysis-scope.ts';

describe('analysis scope metadata', () => {
  it('creates explicit market and product scopes', () => {
    expect(marketScope('US', 'etsy')).toEqual({ kind: 'market', marketId: 'US', platform: 'etsy' });
    expect(marketScope('US')).toEqual({ kind: 'market', marketId: 'US' });
    expect(productScope('p1', 'US')).toEqual({ kind: 'product', productId: 'p1', marketId: 'US' });
  });

  it('defines distinct concentration bases for market and product competition', () => {
    expect(METRIC_DEFINITIONS['market.sellerConcentration']).toMatchObject({
      key: 'market.sellerConcentration',
      basis: 'listing_share',
      unit: 'hhi_0_1',
    });
    expect(METRIC_DEFINITIONS['product.reviewConcentration']).toMatchObject({
      key: 'product.reviewConcentration',
      basis: 'review_concentration',
      unit: 'hhi_0_1',
    });
    expect(METRIC_DEFINITIONS['market.sellerConcentration']?.description).toMatch(/listing/i);
    expect(METRIC_DEFINITIONS['product.reviewConcentration']?.description).toMatch(/review/i);
  });
});
