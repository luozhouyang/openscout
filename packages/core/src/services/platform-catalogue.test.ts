import { describe, expect, it } from 'vitest';

import { platformDisplayName } from './platform-catalogue.ts';

describe('platformDisplayName', () => {
  it('title-cases a single-word platform key', () => {
    expect(platformDisplayName('etsy')).toBe('Etsy');
    expect(platformDisplayName('Temu')).toBe('Temu');
    expect(platformDisplayName('amazon')).toBe('Amazon');
  });

  it('title-cases each word of a compound platform key', () => {
    expect(platformDisplayName('google-shopping')).toBe('Google Shopping');
    expect(platformDisplayName('meta_ads')).toBe('Meta Ads');
  });

  it('leaves digit-only platform keys unchanged', () => {
    expect(platformDisplayName('1688')).toBe('1688');
  });
});
