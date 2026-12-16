import { describe, expect, it } from 'vitest';

import { absoluteUrl, parseCount, parseRating } from './index.ts';
import {
  buildEntityId,
  listingExternalIdFromUrl,
  normalizeImageUrl,
  normalizeListingUrl,
  normalizeShopUrl,
  parseIsoDate,
  parsePrice,
  shopExternalIdFromUrl,
} from './index.ts';

describe('parsePrice (data-engine parity)', () => {
  it.each([
    ['$19.99', { amount: 19.99, currency: 'USD' }],
    ['US$1,234.56', { amount: 1234.56, currency: 'USD' }],
    ['1.234,56 €', { amount: 1234.56, currency: 'EUR' }],
    ['£12.00', { amount: 12, currency: 'GBP' }],
    ['¥1,200', { amount: 1200, currency: 'JPY' }],
  ])('parses %s', (raw, expected) => {
    expect(parsePrice(raw)).toEqual(expected);
  });

  it('refuses text without a currency signal', () => {
    expect(parsePrice('Free shipping')).toBeUndefined();
    expect(parsePrice('')).toBeUndefined();
  });

  it('uses a currency hint for bare amounts', () => {
    expect(parsePrice('19.99', 'eur')).toEqual({ amount: 19.99, currency: 'EUR' });
  });

  it('keeps ambiguous three-decimal amounts in the currency convention', () => {
    expect(parsePrice('$19.999')).toEqual({ amount: 19.999, currency: 'USD' });
    expect(parsePrice('1.234', 'usd')).toEqual({ amount: 1.234, currency: 'USD' });
    expect(parsePrice('1.234', 'eur')).toEqual({ amount: 1234, currency: 'EUR' });
  });

  it('recognizes proven thousands grouping and rejects negatives', () => {
    expect(parsePrice('$1,234')).toEqual({ amount: 1234, currency: 'USD' });
    expect(parsePrice('$1.234.567')).toEqual({ amount: 1234567, currency: 'USD' });
    expect(parsePrice('$-5.00')).toBeUndefined();
  });

  it('rejects promo copy, percentages and multiple numeric runs', () => {
    expect(parsePrice('Save 20% on orders over $50')).toBeUndefined();
    expect(parsePrice('20% off $24.00')).toBeUndefined();
    expect(parsePrice('$24.00 $32.00')).toBeUndefined();
    expect(parsePrice('4.9 out of 5 stars', 'USD')).toBeUndefined();
    expect(parsePrice('From $24.00')).toBeUndefined();
  });
});

describe('DOM value helpers', () => {
  it('parses localized counts without inventing zero', () => {
    expect(parseCount('(1,284)')).toBe(1284);
    expect(parseCount('2,031 reviews')).toBe(2031);
    expect(parseCount('1.2k')).toBe(1200);
    expect(parseCount('3M')).toBe(3_000_000);
    expect(parseCount('1.284')).toBe(1284);
    expect(parseCount('no count')).toBeUndefined();
  });

  it('does not read decimals as thousands', () => {
    expect(parseCount('19.99')).toBeUndefined();
    expect(parseCount('4.9')).toBeUndefined();
    expect(parseCount('-5')).toBeUndefined();
  });

  it('parses ratings with context and rejects counts', () => {
    expect(parseRating('4.9 out of 5 stars')).toBe(4.9);
    expect(parseRating('4,5')).toBe(4.5);
    expect(parseRating('5.0')).toBe(5);
    expect(parseRating('1,284 reviews, 4.9 out of 5 stars')).toBe(4.9);
    expect(parseRating('1,284 reviews')).toBeUndefined();
    expect(parseRating('1,284 out of 5')).toBeUndefined();
    expect(parseRating('7.2 out of 5 stars')).toBeUndefined();
    expect(parseRating('')).toBeUndefined();
  });

  it('resolves relative URLs against a base and rejects unusable input', () => {
    expect(absoluteUrl('/listing/1', 'https://www.etsy.com/search')).toBe(
      'https://www.etsy.com/listing/1',
    );
    expect(absoluteUrl('/listing/1')).toBeUndefined();
    expect(absoluteUrl('', 'https://www.etsy.com')).toBeUndefined();
  });
});

describe('Etsy URL normalization', () => {
  it('canonicalizes listing URLs and extracts the numeric id', () => {
    const url = normalizeListingUrl(
      'https://www.etsy.com/listing/8123456001/botanical-wall-art?ref=search_card#reviews',
      'https://www.etsy.com/search',
    );
    expect(url).toBe('https://www.etsy.com/listing/8123456001');
    expect(listingExternalIdFromUrl(url)).toBe('8123456001');
    expect(normalizeListingUrl('https://not-etsy.example/listing/8123456001')).toBeUndefined();
    expect(normalizeListingUrl('https://etsy.com/listing/8123456001')).toBeUndefined();
  });

  it('strips regional locale prefixes from listing and shop URLs', () => {
    for (const locale of ['uk', 'de', 'fr', 'sg-en', 'en-gb', 'pt-br']) {
      expect(
        normalizeListingUrl(`https://www.etsy.com/${locale}/listing/8123456001/botanical`),
      ).toBe('https://www.etsy.com/listing/8123456001');
      expect(normalizeShopUrl(`https://www.etsy.com/${locale}/shop/FernAndInkStudio`)).toBe(
        'https://www.etsy.com/shop/FernAndInkStudio',
      );
      expect(
        normalizeListingUrl(`/${locale}/listing/8123456001/botanical`, 'https://www.etsy.com/'),
      ).toBe('https://www.etsy.com/listing/8123456001');
    }
  });

  it('keeps rejecting lookalike hosts and non-listing paths after normalization', () => {
    expect(normalizeListingUrl('https://not-etsy.example/uk/listing/8123456001')).toBeUndefined();
    expect(normalizeShopUrl('https://etsy.com/de/shop/FernAndInkStudio')).toBeUndefined();
    expect(normalizeListingUrl('https://www.etsy.com/uk/c/prints/8123456001')).toBeUndefined();
    expect(normalizeShopUrl('https://www.etsy.com/de/listing/8123456001')).toBeUndefined();
    expect(normalizeListingUrl('https://www.etsy.com/uk/shop/FernAndInkStudio')).toBeUndefined();
  });

  it('canonicalizes shop URLs and extracts the slug', () => {
    const url = normalizeShopUrl(
      '/shop/FernAndInkStudio?ref=listing_shop',
      'https://www.etsy.com/listing/8123456001',
    );
    expect(url).toBe('https://www.etsy.com/shop/FernAndInkStudio');
    expect(shopExternalIdFromUrl(url)).toBe('FernAndInkStudio');
  });

  it('strips image signatures and validates http(s) only', () => {
    expect(
      normalizeImageUrl(
        'https://i.etsystatic.com/100/r/il/aa11bb/8123456001/il_794xN.8123456001.jpg?il_signature=abc',
      ),
    ).toBe('https://i.etsystatic.com/100/r/il/aa11bb/8123456001/il_794xN.8123456001.jpg');
    expect(normalizeImageUrl('data:image/png;base64,abc')).toBeUndefined();
  });

  it('normalizes dates and builds stable entity ids', () => {
    expect(parseIsoDate('2025-12-02')).toBe('2025-12-02T00:00:00.000Z');
    expect(parseIsoDate('not a date')).toBeUndefined();
    expect(buildEntityId('etsy', 'listing', '8123456001')).toBe('etsy-listing-8123456001');
  });

  it('anchors human date-only review text at noon UTC', () => {
    expect(parseIsoDate('2 Dec, 2025')).toBe('2025-12-02T12:00:00.000Z');
    expect(parseIsoDate('2 December 2025')).toBe('2025-12-02T12:00:00.000Z');
    expect(parseIsoDate('December 2, 2025')).toBe('2025-12-02T12:00:00.000Z');
    expect(parseIsoDate('28 Nov, 2025')).toBe('2025-11-28T12:00:00.000Z');
    expect(parseIsoDate('32 Dec, 2025')).toBeUndefined();
  });
});
