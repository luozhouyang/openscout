import { describe, expect, it } from 'vitest';

import { normalizeListing, type AdapterListing } from './normalization/listing-normalizer.ts';

const raw: AdapterListing = {
  platform: 'Etsy',
  externalId: ' 123 ',
  title: '  Botanical   Wall   Art ',
  description: '  A printable   poster.  ',
  url: 'https://www.etsy.com/listing/123?utm_source=newsletter&utm_medium=email#gallery',
  price: '1.234,56 €',
  currency: 'eur',
  rating: 4.8,
  reviewCount: 91,
  seller: { externalId: ' shop-1 ', name: ' Green Studio ' },
  images: [
    'https://img.example.com/a.jpg?utm_source=x',
    'https://img.example.com/a.jpg?utm_source=x',
    'https://img.example.com/b.jpg',
    'not-a-url',
  ],
  category: ' Wall Decor ',
  attributes: { tags: ['botanical'] },
  platformFields: { shopName: 'Green Studio' },
  source: {
    sourceUrl: 'https://www.etsy.com/listing/123?utm_source=newsletter',
    collectedAt: '2026-12-07T00:00:00.000Z',
    extractionMethod: 'dom',
  },
};

describe('normalizeListing', () => {
  it('normalizes identity, titles, urls and prices', () => {
    const listing = normalizeListing(raw);

    expect(listing.platform).toBe('etsy');
    expect(listing.externalId).toBe('123');
    expect(listing.title).toBe('Botanical Wall Art');
    expect(listing.description).toBe('A printable poster.');
    expect(listing.url).toBe('https://www.etsy.com/listing/123');
    expect(listing.price).toEqual({ amount: 1234.56, currency: 'EUR' });
    expect(listing.category).toBe('Wall Decor');
    expect(listing.seller).toEqual({ externalId: 'shop-1', name: 'Green Studio' });
    expect(listing.source.sourceUrl).toBe('https://www.etsy.com/listing/123');
    expect(listing.source.collectedAt).toBe('2026-12-07T00:00:00.000Z');
    expect(listing.source.extractionMethod).toBe('dom');
  });

  it('deduplicates images and merges platform fields into attributes', () => {
    const listing = normalizeListing(raw);

    expect(listing.images).toEqual([
      'https://img.example.com/a.jpg',
      'https://img.example.com/b.jpg',
    ]);
    expect(listing.attributes).toEqual({ tags: ['botanical'], shopName: 'Green Studio' });
    expect(listing.rating).toBe(4.8);
    expect(listing.reviewCount).toBe(91);
  });

  it('accepts numeric prices and upper-cases the currency hint', () => {
    const listing = normalizeListing({
      platform: 'ebay',
      externalId: 'x1',
      title: 'Camera',
      url: 'https://www.ebay.com/itm/x1',
      price: 19.99,
      currency: 'usd',
    });

    expect(listing.price).toEqual({ amount: 19.99, currency: 'USD' });
    expect(listing.images).toEqual([]);
    expect(listing.attributes).toEqual({});
    expect(listing.source.extractionMethod).toBe('adapter');
  });

  it('drops invalid optional fields instead of failing', () => {
    const listing = normalizeListing({
      platform: 'etsy',
      externalId: 'x2',
      title: 'Poster',
      url: 'https://www.etsy.com/listing/x2',
      rating: 9,
      reviewCount: -1,
      price: 'Free shipping',
    });

    expect(listing.rating).toBeUndefined();
    expect(listing.reviewCount).toBeUndefined();
    expect(listing.price).toBeUndefined();
  });

  it('synthesizes a stable external id when the adapter omits one', () => {
    const first = normalizeListing({ ...raw, externalId: '   ' });
    const second = normalizeListing({ ...raw, externalId: '' });
    const repriced = normalizeListing({ ...raw, externalId: '', price: 99 });
    const other = normalizeListing({
      ...raw,
      externalId: '',
      url: 'https://www.etsy.com/listing/999',
    });

    expect(first.externalId).toMatch(/^synth-[a-f0-9]{32}$/);
    expect(second.externalId).toBe(first.externalId);
    expect(repriced.externalId).toBe(first.externalId);
    expect(other.externalId).not.toBe(first.externalId);
  });

  it.each([
    [null, undefined],
    [{ amount: 10 }, undefined],
    [{ amount: Number.POSITIVE_INFINITY, currency: 'USD' }, undefined],
    [{ amount: '10', currency: 'USD' }, undefined],
  ])('does not throw and omits an invalid price %o', (price, expected) => {
    const listing = normalizeListing({
      platform: 'etsy',
      externalId: '123',
      title: 'Wall art',
      url: 'https://www.etsy.com/listing/123',
      price,
    } as never);
    expect(listing.price).toEqual(expected);
  });

  it('accepts a nested price object', () => {
    const listing = normalizeListing({
      platform: 'etsy',
      externalId: '123',
      title: 'Wall art',
      url: 'https://www.etsy.com/listing/123',
      price: { amount: 24, currency: 'USD' },
    });
    expect(listing.price).toEqual({ amount: 24, currency: 'USD' });
  });

  it('preserves allowed rankKind values and omits missing or unknown ones', () => {
    const search = normalizeListing({
      ...raw,
      searchPosition: 2,
      rankKind: 'search_position',
    });

    expect(search.rankKind).toBe('search_position');
    expect(normalizeListing({ ...raw, rankKind: '   ' }).rankKind).toBeUndefined();
    expect(normalizeListing({ ...raw, rankKind: 'guessed_rank' }).rankKind).toBeUndefined();
    expect(normalizeListing(raw).rankKind).toBeUndefined();
  });
});
