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

describe('isAllowlistedSocialResponse', () => {
  it('declares exactly the six social host matches', () => {
    expect(SOCIAL_CAPTURE_MATCHES).toEqual([
      'https://*.tiktok.com/*',
      'https://*.pinterest.com/*',
      'https://*.reddit.com/*',
      'https://*.instagram.com/*',
      'https://*.youtube.com/*',
      'https://x.com/*',
    ]);
  });

  it('rejects every social host until the dev flag is set', () => {
    for (const url of [
      'https://www.tiktok.com/api/posts',
      'https://www.pinterest.com/resource/',
      'https://www.reddit.com/r/mugs/.json',
      'https://www.instagram.com/graphql/query',
      'https://www.youtube.com/youtubei/v1/search',
      'https://x.com/i/api/graphql/search',
    ]) {
      expect(isAllowlistedSocialResponse(new URL(url))).toBe(false);
    }
  });

  it('allows only the six social hosts when the dev flag is set', () => {
    setDevCapture('1');
    for (const url of [
      'https://www.tiktok.com/api/posts',
      'https://m.tiktok.com/api/posts',
      'https://www.pinterest.com/resource/',
      'https://old.reddit.com/r/mugs/.json',
      'https://www.instagram.com/graphql/query',
      'https://m.youtube.com/youtubei/v1/search',
      'https://x.com/i/api/graphql/search',
    ]) {
      expect(isAllowlistedSocialResponse(new URL(url))).toBe(true);
    }
  });

  it('requires the extension build token rather than any truthy page value', () => {
    setDevCapture(true);
    expect(isAllowlistedSocialResponse(new URL('https://www.reddit.com/r/mugs/.json'))).toBe(false);

    setDevCapture('1');
    expect(isAllowlistedSocialResponse(new URL('https://www.reddit.com/r/mugs/.json'))).toBe(true);
  });

  it('rejects other hosts, lookalikes and non-https URLs even when enabled', () => {
    setDevCapture('1');
    for (const url of [
      'https://example.test/api/posts',
      'https://reddit.com.evil.test/r/mugs/.json',
      'https://notreddit.com/r/mugs/.json',
      'https://reddit.complete.test/r/mugs/.json',
      'http://www.reddit.com/r/mugs/.json',
      'javascript:alert(1)',
    ]) {
      expect(isAllowlistedSocialResponse(new URL(url))).toBe(false);
    }
  });
});
