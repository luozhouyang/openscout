import { describe, expect, it } from 'vitest';

import { parseCollectRequest } from './collect-request.ts';

describe('parseCollectRequest', () => {
  it('keeps pagination, auth and page fields', () => {
    expect(
      parseCollectRequest({
        type: 'pi.collect',
        taskId: 'task-1',
        platform: 'etsy',
        action: 'search',
        url: 'https://www.etsy.com/search?q=mug',
        query: 'mug',
        marketId: 'US',
        expectedCurrency: 'USD',
        checkpoint: 'scroll:2',
        maxItems: 40,
        pageIndex: 2,
        expectedAuthState: 'authenticated',
      }),
    ).toEqual({
      type: 'pi.collect',
      taskId: 'task-1',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=mug',
      query: 'mug',
      marketId: 'US',
      expectedCurrency: 'USD',
      checkpoint: 'scroll:2',
      maxItems: 40,
      pageIndex: 2,
      expectedAuthState: 'authenticated',
    });
  });

  it('drops invalid pagination and auth values instead of guessing', () => {
    expect(
      parseCollectRequest({
        type: 'pi.collect',
        maxItems: -1,
        pageIndex: -1,
        checkpoint: '',
        expectedAuthState: 'logged-in',
        action: 'download',
      }),
    ).toEqual({ type: 'pi.collect' });
  });

  it('ignores non-collect messages', () => {
    expect(parseCollectRequest({ type: 'something.else' })).toBeUndefined();
  });
});
