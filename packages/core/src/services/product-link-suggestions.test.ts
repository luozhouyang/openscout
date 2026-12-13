import { describe, expect, it } from 'vitest';

import { suggestCompetitorLinks, suggestKeywordLinks, tokens } from './product-link-suggestions.ts';

describe('product link suggestions', () => {
  it('suggests persisted keywords whose tokens appear in the product titles', () => {
    const suggestions = suggestKeywordLinks({
      titles: ['Botanical wall art print', ' Botanical  wall decor '],
      keywords: [
        { id: 'k1', term: 'botanical wall art', normalizedTerm: 'botanical wall art' },
        { id: 'k2', term: 'ceramic mug', normalizedTerm: 'ceramic mug' },
      ],
      existingKeywordIds: [],
      limit: 10,
    });
    expect(suggestions.map((suggestion) => suggestion.id)).toEqual(['k1']);
  });

  it('ranks competitors by title token overlap and excludes own listings', () => {
    const suggestions = suggestCompetitorLinks({
      ownListingIds: ['l1'],
      ownTitles: ['Botanical wall art print'],
      candidates: [
        { id: 'l1', title: 'Botanical wall art print' },
        { id: 'l2', title: 'Botanical wall art decor' },
        { id: 'l3', title: 'Ceramic mug' },
      ],
      existingListingIds: [],
      limit: 10,
    });
    expect(suggestions.map((suggestion) => suggestion.id)).toEqual(['l2']);
  });

  it('scores keywords by the share of titles they match', () => {
    const suggestions = suggestKeywordLinks({
      titles: ['Botanical wall art print', 'Ceramic mug'],
      keywords: [
        { id: 'k1', term: 'botanical wall art', normalizedTerm: 'botanical wall art' },
        { id: 'k2', term: 'ceramic mug', normalizedTerm: 'ceramic mug' },
      ],
      existingKeywordIds: [],
    });

    expect(suggestions).toEqual([
      { id: 'k1', label: 'botanical wall art', confidence: 0.6 },
      { id: 'k2', label: 'ceramic mug', confidence: 0.6 },
    ]);
  });

  it('never suggests keywords that are already linked', () => {
    const suggestions = suggestKeywordLinks({
      titles: ['Botanical wall art print'],
      keywords: [{ id: 'k1', term: 'botanical wall art', normalizedTerm: 'botanical wall art' }],
      existingKeywordIds: ['k1'],
    });

    expect(suggestions).toEqual([]);
  });

  it('returns no keyword suggestions without titles or keywords', () => {
    const keyword = { id: 'k1', term: 'botanical wall art', normalizedTerm: 'botanical wall art' };

    expect(
      suggestKeywordLinks({ titles: [], keywords: [keyword], existingKeywordIds: [] }),
    ).toEqual([]);
    expect(
      suggestKeywordLinks({ titles: ['Botanical wall art'], keywords: [], existingKeywordIds: [] }),
    ).toEqual([]);
  });

  it('sorts competitors by confidence then id and honours the limit', () => {
    const suggestions = suggestCompetitorLinks({
      ownListingIds: [],
      ownTitles: ['Botanical wall art print'],
      candidates: [
        { id: 'd', title: 'Botanical wall art decor' },
        { id: 'b', title: 'Botanical wall art decor' },
        { id: 'a', title: 'Botanical wall art print extra' },
      ],
      existingListingIds: [],
      limit: 2,
    });

    expect(suggestions.map((suggestion) => suggestion.id)).toEqual(['a', 'b']);
  });

  it('excludes already-linked competitors and candidates without overlap', () => {
    const suggestions = suggestCompetitorLinks({
      ownListingIds: ['l1'],
      ownTitles: ['Botanical wall art print'],
      candidates: [
        { id: 'l2', title: 'Botanical wall art decor' },
        { id: 'l3', title: 'Ceramic mug' },
        { id: 'l4', title: 'Botanical wall art' },
      ],
      existingListingIds: ['l4'],
    });

    expect(suggestions.map((suggestion) => suggestion.id)).toEqual(['l2']);
  });

  it('returns no competitor suggestions without candidates or own titles', () => {
    expect(
      suggestCompetitorLinks({
        ownListingIds: [],
        ownTitles: [],
        candidates: [{ id: 'l2', title: 'Botanical wall art' }],
        existingListingIds: [],
      }),
    ).toEqual([]);
    expect(
      suggestCompetitorLinks({
        ownListingIds: [],
        ownTitles: ['Botanical wall art'],
        candidates: [],
        existingListingIds: [],
      }),
    ).toEqual([]);
  });

  it('tokenizes lowercased alphanumeric words and drops single characters', () => {
    expect(tokens('Botanical  WALL-art 2 print!')).toEqual(['botanical', 'wall', 'art', 'print']);
  });
});
