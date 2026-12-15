import { describe, expect, it } from 'vitest';

import { keywordTokens, normalizeKeywordDisplay, normalizeKeywordKey } from './normalize.ts';

describe('keyword normalization', () => {
  it('lowercases, folds accents, drops stopwords and singularizes tokens', () => {
    expect(keywordTokens('Café Mug Linen Totes in the Boxes')).toEqual([
      'cafe',
      'mug',
      'linen',
      'tote',
      'box',
    ]);
  });

  it('supports extra stopwords without mutating the shared defaults', () => {
    expect(keywordTokens('linen tote bag', ['bag'])).toEqual(['linen', 'tote']);
    expect(keywordTokens('linen tote bag')).toEqual(['linen', 'tote', 'bag']);
  });

  it('builds a canonical comparable key from normalized tokens', () => {
    expect(normalizeKeywordKey('  Café   Totes!! ')).toBe('cafe tote');
    expect(normalizeKeywordKey('The AND')).toBe('');
    expect(normalizeKeywordKey('')).toBe('');
  });

  it('does not invent tokens for non-Latin or punctuation-only text', () => {
    expect(keywordTokens('茶具套装')).toEqual([]);
    expect(normalizeKeywordKey('茶具套装')).toBe('');
    expect(normalizeKeywordKey('!!!')).toBe('');
  });

  it('collapses display whitespace while keeping trimmed wording', () => {
    expect(normalizeKeywordDisplay('  Linen   Tote  ')).toBe('Linen Tote');
    expect(normalizeKeywordDisplay('   ')).toBe('');
  });
});
