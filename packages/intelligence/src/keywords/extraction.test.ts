import { describe, expect, it } from 'vitest';

import { extractKeywordCandidates } from './extraction.ts';

describe('extractKeywordCandidates', () => {
  it('returns no candidates when there is no usable text', () => {
    expect(extractKeywordCandidates({})).toEqual([]);
    expect(extractKeywordCandidates({ titles: [], descriptions: [], categories: [] })).toEqual([]);
    expect(extractKeywordCandidates({ titles: ['the and of'] })).toEqual([]);
    expect(extractKeywordCandidates({ titles: ['2024 123'] })).toEqual([]);
  });

  it('extracts title phrases and drops pure subsets of a clearer phrase', () => {
    const candidates = extractKeywordCandidates({ titles: ['Ceramic Coffee Mug'] });
    expect(candidates).toEqual([
      expect.objectContaining({
        term: 'ceramic coffee mug',
        sourceKind: 'title_extract',
      }),
    ]);
    expect(candidates[0]?.confidence).toBeGreaterThan(0.6);
    expect(candidates.map((candidate) => candidate.term)).not.toContain('mug');
  });

  it('separates category values on separators and tags description phrases', () => {
    const candidates = extractKeywordCandidates({
      titles: ['Linen tote bag'],
      descriptions: ['Handmade straw hat'],
      categories: ['Home & Kitchen > Mugs / Totes'],
    });

    expect(candidates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ term: 'linen tote bag', sourceKind: 'title_extract' }),
        expect.objectContaining({ term: 'home kitchen', sourceKind: 'category_extract' }),
        expect.objectContaining({ term: 'handmade straw hat', sourceKind: 'description_extract' }),
      ]),
    );
    expect(candidates.map((candidate) => candidate.term)).not.toContain('mug tote');
  });

  it('deduplicates by normalized key and prefers the strongest source', () => {
    const candidates = extractKeywordCandidates({
      titles: ['Linen Totes'],
      descriptions: ['linen tote'],
    });
    const matching = candidates.filter((candidate) => candidate.term === 'linen tote');
    expect(matching).toHaveLength(1);
    expect(matching[0]).toMatchObject({ sourceKind: 'title_extract' });
    expect(matching[0]?.confidence).toBeGreaterThan(0.65);
  });

  it('weights title above category above description', () => {
    const candidates = extractKeywordCandidates({
      titles: ['Alpha beta'],
      categories: ['Gamma delta'],
      descriptions: ['Epsilon zeta'],
    });
    const byTerm = new Map(candidates.map((candidate) => [candidate.term, candidate]));
    expect(byTerm.get('alpha beta')?.sourceKind).toBe('title_extract');
    expect(byTerm.get('gamma delta')?.sourceKind).toBe('category_extract');
    expect(byTerm.get('epsilon zeta')?.sourceKind).toBe('description_extract');
    expect(byTerm.get('alpha beta')!.confidence).toBeGreaterThan(
      byTerm.get('gamma delta')!.confidence,
    );
    expect(byTerm.get('gamma delta')!.confidence).toBeGreaterThan(
      byTerm.get('epsilon zeta')!.confidence,
    );
  });

  it('adds confidence for repeated phrases and stays deterministic', () => {
    const once = extractKeywordCandidates({ titles: ['Ceramic coffee mug'] });
    const repeated = extractKeywordCandidates({
      titles: ['Ceramic coffee mug', 'Ceramic coffee mug'],
    });
    expect(repeated[0]!.confidence).toBeGreaterThan(once[0]!.confidence);

    const input = {
      titles: ['Linen tote bag', 'Wall art print'],
      descriptions: ['Handmade ceramic mug'],
      categories: ['Home > Kitchen'],
    };
    expect(extractKeywordCandidates(input)).toEqual(extractKeywordCandidates(input));
  });

  it('drops standalone numbers and low-signal tokens', () => {
    const candidates = extractKeywordCandidates({ titles: ['2024 3D Mug'] });
    const terms = candidates.map((candidate) => candidate.term);
    expect(terms).not.toContain('2024');
    expect(terms).not.toContain('mug');
    expect(terms).toContain('3d mug');
  });

  it('caps output deterministically', () => {
    const titles = Array.from(
      { length: 30 },
      (_, index) =>
        ['amber', 'bronze', 'copper', 'ivory', 'jade', 'onyx', 'pearl', 'quartz', 'ruby', 'slate'][
          index % 10
        ]! +
        ' ' +
        ['lamp', 'vase', 'tray'][index % 3]! +
        ' stylish',
    );
    const candidates = extractKeywordCandidates({ titles });
    expect(candidates.length).toBeLessThanOrEqual(20);
    expect(candidates.length).toBeGreaterThan(0);
    const confidenceOrder = candidates.map((candidate) => candidate.confidence);
    expect([...confidenceOrder].sort((a, b) => b - a)).toEqual(confidenceOrder);
  });
});
