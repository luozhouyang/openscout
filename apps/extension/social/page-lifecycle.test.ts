import { describe, expect, it } from 'vitest';

import { resumedFromPageCache, shouldDisposeOnPageHide } from './page-lifecycle.ts';

describe('shouldDisposeOnPageHide', () => {
  it('keeps the hook when the page enters the back/forward cache', () => {
    expect(shouldDisposeOnPageHide({ persisted: true })).toBe(false);
  });

  it('disposes when the document is actually going away', () => {
    expect(shouldDisposeOnPageHide({ persisted: false })).toBe(true);
  });

  it('disposes when the persisted flag is absent', () => {
    expect(shouldDisposeOnPageHide({})).toBe(true);
  });
});

describe('resumedFromPageCache', () => {
  it('detects a back/forward-cache restore', () => {
    expect(resumedFromPageCache({ persisted: true })).toBe(true);
    expect(resumedFromPageCache({ persisted: false })).toBe(false);
    expect(resumedFromPageCache({})).toBe(false);
  });
});
