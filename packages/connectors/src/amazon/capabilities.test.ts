import { describe, expect, it } from 'vitest';

import { AMAZON_CAPABILITIES } from './capabilities.ts';

describe('Amazon marketplace capabilities', () => {
  it('advertises reviews only after the adapter and fixture exist', () => {
    expect(AMAZON_CAPABILITIES).toEqual({
      searchProducts: true,
      getProductDetail: true,
      getSellerDetail: false,
      getReviews: true,
      getSearchMetrics: false,
      getSalesMetrics: false,
    });
  });
});
