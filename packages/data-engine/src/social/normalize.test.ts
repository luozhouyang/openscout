import { describe, expect, it } from 'vitest';

import {
  boundSocialText,
  extractHashtags,
  extractMentions,
  normalizeSocialText,
  parseEpochSeconds,
  parseSocialTimestamp,
  SOCIAL_TERM_MAX_CHARS,
  SOCIAL_TERMS_MAX_ENTRIES,
  SOCIAL_TEXT_MAX_CHARS,
} from './normalize.ts';

describe('normalizeSocialText', () => {
  it('normalizes line endings, strips control characters and trims', () => {
    expect(normalizeSocialText('  hello\u0000\r\nworld  ')).toBe('hello\nworld');
  });

  it('collapses whitespace on request', () => {
    expect(
      normalizeSocialText('  Demo   caption\nwith   breaks ', { collapseWhitespace: true }),
    ).toBe('Demo caption with breaks');
  });

  it('returns undefined for non-strings, empty strings and whitespace', () => {
    expect(normalizeSocialText(undefined)).toBeUndefined();
    expect(normalizeSocialText(null)).toBeUndefined();
    expect(normalizeSocialText(42)).toBeUndefined();
    expect(normalizeSocialText('   ')).toBeUndefined();
  });

  it('caps text at the contract limit by default', () => {
    const text = normalizeSocialText('a'.repeat(SOCIAL_TEXT_MAX_CHARS + 10));
    expect(text).toHaveLength(SOCIAL_TEXT_MAX_CHARS);
  });

  it('reports truncation through boundSocialText', () => {
    expect(boundSocialText('abcdef', { maxChars: 3 })).toEqual({ text: 'abc', truncated: true });
    expect(boundSocialText('abc', { maxChars: 3 })).toEqual({ text: 'abc', truncated: false });
    expect(boundSocialText(undefined)).toEqual({ truncated: false });
  });
});

describe('extractHashtags', () => {
  it('extracts, strips the prefix and dedupes case-insensitively', () => {
    expect(
      extractHashtags(
        'Glazed #ceramics #kitchenware #Ceramics and https://example.test/a#fragment',
      ),
    ).toEqual(['ceramics', 'kitchenware']);
  });

  it('caps the number and length of terms', () => {
    const tags = extractHashtags(
      Array.from({ length: SOCIAL_TERMS_MAX_ENTRIES + 20 }, (_, index) => `#tag${index}`).join(' '),
    );
    expect(tags).toHaveLength(SOCIAL_TERMS_MAX_ENTRIES);

    const long = extractHashtags(`#${'a'.repeat(200)}`);
    expect(long[0]).toHaveLength(SOCIAL_TERM_MAX_CHARS);
  });

  it('returns an empty list for non-strings', () => {
    expect(extractHashtags(undefined)).toEqual([]);
    expect(extractHashtags('no hashtags here')).toEqual([]);
  });
});

describe('extractMentions', () => {
  it('extracts handles without the prefix and ignores email addresses', () => {
    expect(extractMentions('thanks @demo_one and @Demo.One; mail demo@example.test')).toEqual([
      'demo_one',
      'Demo.One',
    ]);
  });

  it('dedupes case-insensitively', () => {
    expect(extractMentions('@Demo_One @demo_one')).toEqual(['Demo_One']);
  });
});

describe('parseSocialTimestamp', () => {
  it('parses Unix epoch seconds', () => {
    expect(parseSocialTimestamp(1765280000)).toBe(new Date(1765280000 * 1000).toISOString());
  });

  it('auto-detects milliseconds by magnitude', () => {
    expect(parseSocialTimestamp(1765280000000)).toBe(new Date(1765280000000).toISOString());
  });

  it('honors an explicit unit', () => {
    expect(parseSocialTimestamp(1765280000000, { unit: 'milliseconds' })).toBe(
      new Date(1765280000000).toISOString(),
    );
  });

  it('parses ISO and RFC 2822 strings', () => {
    expect(parseSocialTimestamp('2025-12-11T09:20:00.000Z')).toBe('2025-12-11T09:20:00.000Z');
    expect(parseSocialTimestamp('Wed Dec 10 18:15:00 +0000 2025')).toBe('2025-12-10T18:15:00.000Z');
  });

  it('rejects numeric strings unless explicitly allowed', () => {
    expect(parseSocialTimestamp('1765280000')).toBeUndefined();
    expect(parseSocialTimestamp('1765280000', { allowNumericString: true })).toBe(
      new Date(1765280000 * 1000).toISOString(),
    );
  });

  it('returns undefined for malformed or out-of-range values', () => {
    expect(parseSocialTimestamp('not a date')).toBeUndefined();
    expect(parseSocialTimestamp(0)).toBeUndefined();
    expect(parseSocialTimestamp(-1)).toBeUndefined();
    expect(parseSocialTimestamp(Number.NaN)).toBeUndefined();
    expect(parseSocialTimestamp(4_102_444_800)).toBeUndefined();
    expect(parseSocialTimestamp(undefined)).toBeUndefined();
  });
});

describe('parseEpochSeconds', () => {
  it('accepts only positive integer seconds', () => {
    expect(parseEpochSeconds(1765500100)).toBe(new Date(1765500100 * 1000).toISOString());
    expect(parseEpochSeconds('1765500100')).toBeUndefined();
    expect(parseEpochSeconds(1765500100.5)).toBeUndefined();
    expect(parseEpochSeconds(0)).toBeUndefined();
  });
});
