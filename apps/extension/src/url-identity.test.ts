import { describe, expect, it } from 'vitest';

import { isSameNavigationTarget } from './url-identity';

describe('isSameNavigationTarget', () => {
  it('accepts Etsy locale prefixes and listing slugs', () => {
    expect(
      isSameNavigationTarget(
        'https://www.etsy.com/listing/4490030147',
        'https://www.etsy.com/sg-en/listing/4490030147/engraved-ceramic-mug-with-your-text',
      ),
    ).toBe(true);
    expect(
      isSameNavigationTarget(
        'https://www.etsy.com/listing/4490030147',
        'https://www.etsy.com/uk/listing/4490030147/',
      ),
    ).toBe(true);
  });

  it('accepts localized search and shop paths', () => {
    expect(
      isSameNavigationTarget(
        'https://www.etsy.com/search?q=art',
        'https://www.etsy.com/sg-en/search?q=art&utm_source=test',
      ),
    ).toBe(true);
    expect(
      isSameNavigationTarget(
        'https://www.etsy.com/shop/BZceramics',
        'https://www.etsy.com/sg-en/shop/BZceramics?ref=shop_profile',
      ),
    ).toBe(true);
  });

  it('rejects a different listing even when both are localized', () => {
    expect(
      isSameNavigationTarget(
        'https://www.etsy.com/listing/4490030147',
        'https://www.etsy.com/sg-en/listing/4490030148/another-mug',
      ),
    ).toBe(false);
  });

  it('keeps pagination parameters significant', () => {
    expect(
      isSameNavigationTarget(
        'https://www.etsy.com/sg-en/search?q=art&page=1',
        'https://www.etsy.com/sg-en/search?q=art&page=2',
      ),
    ).toBe(false);
  });

  it('refuses a different host or a different non-Etsy path', () => {
    expect(
      isSameNavigationTarget(
        'https://www.etsy.com/listing/4490030147',
        'https://example.com/listing/4490030147',
      ),
    ).toBe(false);
    expect(
      isSameNavigationTarget(
        'https://www.example.com/listing/4490030147',
        'https://www.example.com/listing/4490030147/extra',
      ),
    ).toBe(false);
  });
});
