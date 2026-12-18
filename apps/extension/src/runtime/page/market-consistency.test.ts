import { describe, expect, it } from 'vitest';

import {
  readPageCurrencyHints,
  resolveExpectedCurrency,
  validateMarketConsistency,
} from './market-consistency.ts';

function listing(currency: string) {
  return {
    externalId: '123',
    title: 'Mug',
    price: { amount: 24.5, currency },
  };
}

describe('validateMarketConsistency', () => {
  it('passes when every priced record matches the selected market currency', () => {
    expect(
      validateMarketConsistency({
        records: [listing('USD')],
        action: 'search',
        marketId: 'US',
        expectedCurrency: 'USD',
      }),
    ).toEqual({ ok: true });
  });

  it('fails on a currency mismatch instead of saving data from another market', () => {
    const result = validateMarketConsistency({
      records: [listing('SGD')],
      action: 'search',
      marketId: 'US',
      expectedCurrency: 'USD',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('MARKET_MISMATCH');
      expect(result.message).toContain('USD');
      expect(result.message).toContain('SGD');
    }
  });

  it('fails when priced records cannot prove the currency', () => {
    const result = validateMarketConsistency({
      records: [{ externalId: '123', title: 'Mug' }],
      action: 'search',
      marketId: 'US',
      expectedCurrency: 'USD',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('MARKET_UNVERIFIED');
  });

  it('uses page metadata when a search returns zero records', () => {
    expect(
      validateMarketConsistency({
        records: [],
        action: 'search',
        marketId: 'US',
        expectedCurrency: 'USD',
        pageCurrencies: ['USD'],
      }),
    ).toEqual({ ok: true });
    const mismatch = validateMarketConsistency({
      records: [],
      action: 'search',
      marketId: 'US',
      expectedCurrency: 'USD',
      pageCurrencies: ['SGD'],
    });
    expect(mismatch.ok).toBe(false);
  });

  it('does not require price currency for review records', () => {
    expect(
      validateMarketConsistency({
        records: [{ externalId: 'r1', rating: 5, content: 'Nice' }],
        action: 'reviews',
        marketId: 'US',
        expectedCurrency: 'USD',
      }),
    ).toEqual({ ok: true });
  });
});

describe('resolveExpectedCurrency', () => {
  it('derives currency from the market id when not supplied', () => {
    expect(resolveExpectedCurrency('UK', undefined)).toBe('GBP');
    expect(resolveExpectedCurrency('unknown', 'usd')).toBe('USD');
    expect(resolveExpectedCurrency('unknown', undefined)).toBeUndefined();
  });
});

describe('readPageCurrencyHints', () => {
  it('reads currency metadata and explicit data attributes', () => {
    document.head.innerHTML = '<meta property="og:price:currency" content="usd">';
    document.body.innerHTML = '<div data-currency-code="gbp"></div>';
    expect(readPageCurrencyHints(document)).toEqual(['USD', 'GBP']);
    document.head.innerHTML = '';
    document.body.innerHTML = '';
  });
});
