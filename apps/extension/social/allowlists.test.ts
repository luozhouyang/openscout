import { afterEach, describe, expect, it } from 'vitest';

import { isAllowlistedSocialResponse, SOCIAL_CAPTURE_MATCHES } from './allowlists.ts';

function setDevCapture(value: string | boolean | undefined): void {
  const scope = globalThis as { __SOCIAL_CAPTURE_DEV__?: unknown };
  if (value === undefined) {
    delete scope.__SOCIAL_CAPTURE_DEV__;
  } else {
    scope.__SOCIAL_CAPTURE_DEV__ = value;
  }
}

afterEach(() => {
  setDevCapture(undefined);
});

describe('SOCIAL_CAPTURE_MATCHES', () => {
  it('declares exactly the six social platform host sets', () => {
    expect(SOCIAL_CAPTURE_MATCHES).toEqual([
      'https://*.tiktok.com/*',
      'https://*.pinterest.com/*',
      'https://*.reddit.com/*',
      'https://*.instagram.com/*',
      'https://*.youtube.com/*',
      'https://x.com/*',
      'https://*.twitter.com/*',
    ]);
  });
});

describe('isAllowlistedSocialResponse', () => {
  describe('captured platform endpoints', () => {
    it('allows every fixture-backed search endpoint without the dev flag', () => {
      for (const url of [
        'https://www.youtube.com/youtubei/v1/search',
        'https://www.youtube.com/youtubei/v1/search/',
        'https://m.youtube.com/youtubei/v1/search?prettyPrint=false',
        'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
        'https://www.youtube.com/youtubei/v1/next',
        'https://www.youtube.com/youtubei/v1/next/',
        'https://www.tiktok.com/api/search/general/full',
        'https://www.tiktok.com/api/search/general/full/',
        'https://m.tiktok.com/api/search/general/full/?keyword=ceramic+mug',
        'https://www.tiktok.com/api/comment/list/',
        'https://www.tiktok.com/api/comment/list',
        'https://www.tiktok.com/api/item/detail/',
        'https://www.pinterest.com/resource/BaseSearchResource/get/',
        'https://www.pinterest.com/resource/BaseSearchResource/get',
        'https://www.pinterest.com/resource/PinResource/get/',
        'https://www.pinterest.com/resource/PinResource/get',
        'https://www.pinterest.com/resource/UnifiedCommentsResource/get/',
        'https://www.pinterest.com/resource/UnifiedCommentsResource/get',
        'https://x.com/i/api/graphql/WcMk5GS1l9BTv_pVWxqS8A/SearchTimeline',
        'https://x.com/i/api/graphql/WcMk5GS1l9BTv_pVWxqS8A/SearchTimeline/',
        'https://x.com/i/api/graphql/WcMk5GS1l9BTv_pVWxqS8A/SearchTimeline?variables=%7B%7D',
        'https://x.com/i/api/graphql/JSFuBgYJEe9FMyB4P9XwwA/TweetDetail',
        'https://x.com/i/api/graphql/U8lc5aomF5krJzZ9vJ9wxg/TweetResultByRestId/',
        'https://twitter.com/i/api/graphql/WcMk5GS1l9BTv_pVWxqS8A/SearchTimeline',
        'https://mobile.twitter.com/i/api/graphql/WcMk5GS1l9BTv_pVWxqS8A/SearchTimeline/',
        'https://www.reddit.com/svc/shreddit/search/',
        'https://www.reddit.com/svc/shreddit/search',
        'https://old.reddit.com/svc/shreddit/search/?q=ceramic+mug&type=posts',
        'https://m.reddit.com/svc/shreddit/search/',
        'https://www.instagram.com/api/graphql',
        'https://www.instagram.com/api/graphql/',
        'https://m.instagram.com/api/graphql?query=abc',
      ]) {
        expect(isAllowlistedSocialResponse(new URL(url)), url).toBe(true);
      }
    });

    it('rejects uncaptured detail, comment and continuation paths', () => {
      for (const url of [
        'https://www.youtube.com/watch?v=abc123',
        'https://www.youtube.com/youtubei/v1/search/continuation',
        'https://www.youtube.com/youtubei/v1/search//',
        'https://www.youtube.com/youtubei/v1/player/extra',
        'https://www.youtube.com/youtubei/v1/next/extra',
        'https://www.tiktok.com/api/post/item_list/',
        'https://www.tiktok.com/api/comment/list/extra',
        'https://www.tiktok.com/api/item/detail/extra',
        'https://www.tiktok.com/api/search/general/full/continuation',
        'https://www.tiktok.com/api/search/general/fullish',
        'https://www.tiktok.com/api/search/general/other',
        'https://www.pinterest.com/resource/PinResource/get/extra',
        'https://www.pinterest.com/resource/UnifiedCommentsResource/get/extra',
        'https://www.pinterest.com/resource/BaseSearchResource/other/',
        'https://x.com/i/api/graphql/WcMk5GS1l9BTv_pVWxqS8A/UserTweets',
        'https://x.com/i/api/graphql/WcMk5GS1l9BTv_pVWxqS8A/TweetDetail/extra',
        'https://x.com/i/api/graphql/WcMk5GS1l9BTv_pVWxqS8A/SearchTimeline/extra',
        'https://www.reddit.com/svc/shreddit/search/extra',
        'https://www.reddit.com/svc/shreddit/search//',
        'https://www.reddit.com/svc/shreddit/search/other',
        'https://www.reddit.com/svc/shreddit/community-more-posts/best/',
        'https://www.instagram.com/graphql/query',
        'https://www.instagram.com/api/graphql/extra',
        'https://www.instagram.com/api/graphql//',
        'https://www.instagram.com/api/v1/fbsearch/web/top_serp/',
      ]) {
        expect(isAllowlistedSocialResponse(new URL(url)), url).toBe(false);
      }
    });

    it('rejects wrong paths and cross-platform paths', () => {
      for (const url of [
        'https://www.youtube.com/',
        'https://www.tiktok.com/youtubei/v1/search',
        'https://www.pinterest.com/api/search/general/full/',
        'https://x.com/resource/BaseSearchResource/get/',
        'https://www.youtube.com/api/search/general/full/',
        'https://x.com/i/api/graphql/bad.operation/SearchTimeline',
        'https://x.com/i/api/graphql//SearchTimeline',
        'https://twitter.com/resource/BaseSearchResource/get/',
      ]) {
        expect(isAllowlistedSocialResponse(new URL(url)), url).toBe(false);
      }
    });

    it('rejects wrong hosts, lookalike domains and non-https URLs', () => {
      for (const url of [
        'https://example.test/youtubei/v1/search',
        'https://youtube.com.evil.test/youtubei/v1/search',
        'https://x.com.evil.test/i/api/graphql/WcMk5GS1l9BTv_pVWxqS8A/SearchTimeline',
        'https://twitter.com.evil.test/i/api/graphql/WcMk5GS1l9BTv_pVWxqS8A/SearchTimeline',
        'https://notyoutube.com/youtubei/v1/search',
        'https://www.instagram.com.evil.test/api/graphql',
        'https://notinstagram.com/api/graphql',
        'http://www.instagram.com/api/graphql',
        'http://www.youtube.com/youtubei/v1/search',
        'http://www.tiktok.com/api/search/general/full/',
        'http://www.pinterest.com/resource/BaseSearchResource/get/',
        'http://x.com/i/api/graphql/WcMk5GS1l9BTv_pVWxqS8A/SearchTimeline',
        'http://twitter.com/i/api/graphql/WcMk5GS1l9BTv_pVWxqS8A/SearchTimeline',
        'javascript:alert(1)',
      ]) {
        expect(isAllowlistedSocialResponse(new URL(url)), url).toBe(false);
      }
    });

    it('keeps uncaptured Reddit paths and non-GraphQL Instagram paths denied', () => {
      for (const url of [
        'https://www.reddit.com/r/mugs/.json',
        'https://www.reddit.com/search/?q=ceramic+mug&type=posts',
        'https://www.reddit.com/svc/shreddit/search.json',
        'https://www.instagram.com/graphql/query',
        'https://www.instagram.com/api/v1/fbsearch/web/top_serp/',
      ]) {
        expect(isAllowlistedSocialResponse(new URL(url)), url).toBe(false);
      }
    });
  });

  describe('development flag', () => {
    it('allows only the six social platform host sets when set', () => {
      setDevCapture('1');
      for (const url of [
        'https://www.tiktok.com/api/posts',
        'https://m.tiktok.com/api/posts',
        'https://www.pinterest.com/resource/',
        'https://old.reddit.com/r/mugs/.json',
        'https://www.instagram.com/graphql/query',
        'https://m.youtube.com/watch?v=abc123',
        'https://x.com/i/api/graphql/search',
        'https://mobile.twitter.com/i/api/graphql/search',
      ]) {
        expect(isAllowlistedSocialResponse(new URL(url)), url).toBe(true);
      }
    });

    it('requires the extension build token rather than any truthy page value', () => {
      setDevCapture(true);
      expect(isAllowlistedSocialResponse(new URL('https://www.reddit.com/r/mugs/.json'))).toBe(
        false,
      );

      setDevCapture('1');
      expect(isAllowlistedSocialResponse(new URL('https://www.reddit.com/r/mugs/.json'))).toBe(
        true,
      );
    });

    it('rejects other hosts, lookalikes and non-https URLs even when enabled', () => {
      setDevCapture('1');
      for (const url of [
        'https://example.test/api/posts',
        'https://reddit.com.evil.test/r/mugs/.json',
        'https://youtube.com.evil.test/youtubei/v1/search',
        'https://twitter.com.evil.test/i/api/graphql/search',
        'https://notreddit.com/r/mugs/.json',
        'https://reddit.complete.test/r/mugs/.json',
        'http://www.reddit.com/r/mugs/.json',
        'javascript:alert(1)',
      ]) {
        expect(isAllowlistedSocialResponse(new URL(url)), url).toBe(false);
      }
    });
  });
});
