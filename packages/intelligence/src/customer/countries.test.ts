import { describe, expect, it } from 'vitest';

import { normalizeCountry } from './countries.ts';

describe('normalizeCountry', () => {
  it('maps common English/Chinese country names to ISO-2 and uppercases codes', () => {
    expect(normalizeCountry('United States')).toBe('US');
    expect(normalizeCountry('美国')).toBe('US');
    expect(normalizeCountry('United Kingdom')).toBe('GB');
    expect(normalizeCountry('uk')).toBe('GB');
    expect(normalizeCountry('Canada')).toBe('CA');
    expect(normalizeCountry('加拿大')).toBe('CA');
    expect(normalizeCountry(' germany ')).toBe('DE');
    expect(normalizeCountry('德国')).toBe('DE');
    expect(normalizeCountry('Singapore')).toBe('SG');
    expect(normalizeCountry('新加坡')).toBe('SG');
    expect(normalizeCountry('NA')).toBe('NA');
    expect(normalizeCountry('na')).toBe('NA');
  });

  it('drops empty/placeholder values and invalid ISO-2 codes, and preserves unknown non-placeholder labels', () => {
    expect(normalizeCountry(undefined)).toBeUndefined();
    expect(normalizeCountry('unknown')).toBeUndefined();
    expect(normalizeCountry('N/A')).toBeUndefined();
    expect(normalizeCountry('zz')).toBeUndefined();
    expect(normalizeCountry('Atlantis')).toBe('Atlantis');
  });
});
