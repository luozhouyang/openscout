import { describe, expect, it } from 'vitest';

import { isSameDocumentTarget } from './url-match';

describe('isSameDocumentTarget', () => {
  it('accepts the localized Etsy listing document the tab actually renders', () => {
    expect(
      isSameDocumentTarget(
        'https://www.etsy.com/listing/4490030147',
        'https://www.etsy.com/sg-en/listing/4490030147/engraved-ceramic-mug-with-your-text',
      ),
    ).toBe(true);
  });

  it('still rejects a different listing document', () => {
    expect(
      isSameDocumentTarget(
        'https://www.etsy.com/listing/4490030147',
        'https://www.etsy.com/sg-en/listing/4490030148/another-mug',
      ),
    ).toBe(false);
  });
});
