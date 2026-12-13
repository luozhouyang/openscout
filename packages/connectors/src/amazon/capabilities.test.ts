import { describe, expect, it } from 'vitest';

import { AMAZON_CAPABILITIES } from './capabilities.ts';

describe('Amazon marketplace capabilities', () => {
  it('advertises seller and review extraction after the adapter and fixtures exist', () => {
    expect(AMAZON_CAPABILITIES).toEqual({
      searchProducts: true,
      getProductDetail: true,
      getSellerDetail: true,
      getReviews: true,
      getSearchMetrics: false,
      getSalesMetrics: false,
    });
  });
});
