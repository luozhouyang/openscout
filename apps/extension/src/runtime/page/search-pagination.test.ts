import { describe, expect, it } from 'vitest';

import { resolveSearchPaginationAction } from './search-pagination';

const LIVE = 'https://www.etsy.com/search?q=mug';

describe('resolveSearchPaginationAction', () => {
  it('follows a distinct next-page URL', () => {
    expect(
      resolveSearchPaginationAction({
        pagination: { mode: 'next', nextUrl: 'https://www.etsy.com/search?q=mug&page=2' },
        done: false,
        maxItemsReached: false,
        liveUrl: LIVE,
      }),
    ).toBe('next');
  });

  it('honours adapter done even when a next link is present', () => {
    expect(
      resolveSearchPaginationAction({
        pagination: { mode: 'next', nextUrl: 'https://www.etsy.com/search?q=mug&page=2' },
        done: true,
        maxItemsReached: false,
        liveUrl: LIVE,
      }),
    ).toBe('done');
  });

  it('stops when the next link points back to the current document', () => {
    expect(
      resolveSearchPaginationAction({
        pagination: {
          mode: 'next',
          nextUrl: 'https://www.etsy.com/search?q=mug&utm_source=nav',
        },
        done: false,
        maxItemsReached: false,
        liveUrl: LIVE,
      }),
    ).toBe('done');
  });

  it('returns scroll or done for the other modes', () => {
    const base = { done: false, maxItemsReached: false, liveUrl: LIVE };
    expect(resolveSearchPaginationAction({ ...base, pagination: { mode: 'scroll' } })).toBe(
      'scroll',
    );
    expect(resolveSearchPaginationAction({ ...base, pagination: { mode: 'none' } })).toBe('done');
    expect(
      resolveSearchPaginationAction({
        ...base,
        pagination: { mode: 'next', nextUrl: 'https://www.etsy.com/search?q=mug&page=2' },
        maxItemsReached: true,
      }),
    ).toBe('done');
  });
});
