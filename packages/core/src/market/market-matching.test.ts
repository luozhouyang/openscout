import { describe, expect, it } from 'vitest';

import {
  MARKET_DEFINITIONS,
  marketMatchesListing,
  resolveMarketDefinition,
} from './market-matching.ts';

describe('market-matching', () => {
  it('defines SG with SGD and resolves ids case-insensitively', () => {
    expect(MARKET_DEFINITIONS['SG']).toMatchObject({
      countryCode: 'SG',
      currency: 'SGD',
    });
    expect(resolveMarketDefinition(' sg ')).toMatchObject({ id: 'SG', currency: 'SGD' });
    expect(resolveMarketDefinition('UK')).toMatchObject({
      id: 'UK',
      countryCode: 'GB',
      currency: 'GBP',
    });
    expect(resolveMarketDefinition('')).toBeUndefined();
    expect(resolveMarketDefinition(undefined)).toBeUndefined();
    expect(resolveMarketDefinition('JP')).toBeUndefined();
  });

  it('matches SG/SGD only to SG-tagged or legacy SGD listings', () => {
    const sg = resolveMarketDefinition('SG')!;
    expect(marketMatchesListing({ marketId: 'sg', currency: 'SGD' }, sg)).toBe('matched');
    expect(marketMatchesListing({ currency: 'SGD' }, sg)).toBe('legacy');
    expect(marketMatchesListing({ currency: 'USD' }, sg)).toBe('other');
    expect(marketMatchesListing({ marketId: 'US', currency: 'SGD' }, sg)).toBe('other');
  });

  it('keeps US and CA listings separate even with a shared payload currency', () => {
    const us = resolveMarketDefinition('US')!;
    const ca = resolveMarketDefinition('CA')!;
    expect(marketMatchesListing({ marketId: 'CA', currency: 'USD' }, us)).toBe('other');
    expect(marketMatchesListing({ marketId: 'US', currency: 'CAD' }, ca)).toBe('other');
    expect(marketMatchesListing({ marketId: 'US', currency: 'USD' }, us)).toBe('matched');
    expect(marketMatchesListing({ marketId: 'CA', currency: 'CAD' }, ca)).toBe('matched');
    expect(marketMatchesListing({ currency: 'USD' }, ca)).toBe('other');
  });

  it('treats GB and UK as aliases', () => {
    const gb = resolveMarketDefinition('GB')!;
    const uk = resolveMarketDefinition('UK')!;
    expect(marketMatchesListing({ marketId: 'UK', currency: 'GBP' }, gb)).toBe('matched');
    expect(marketMatchesListing({ marketId: 'GB', currency: 'GBP' }, uk)).toBe('matched');
    expect(marketMatchesListing({ currency: 'GBP' }, gb)).toBe('legacy');
  });

  it('returns other for legacy rows with no currency', () => {
    const us = resolveMarketDefinition('US')!;
    expect(marketMatchesListing({}, us)).toBe('other');
    expect(marketMatchesListing({ currency: '   ' }, us)).toBe('other');
  });
});
