import { describe, expect, it } from 'vitest';

import {
  SOURCES,
  SOCIAL_PLATFORMS,
  platformLabelKey,
  socialPlatformForUrl,
  sourceKey,
} from '../../../src/features/collection/source-catalog';

describe('source catalog', () => {
  it('lists marketplaces before social platforms', () => {
    expect(SOURCES.map((source) => sourceKey(source))).toEqual([
      'marketplace:etsy',
      'marketplace:temu',
      'marketplace:amazon',
      'social:tiktok',
      'social:instagram',
      'social:youtube',
      'social:pinterest',
      'social:reddit',
      'social:x',
    ]);
    expect(SOCIAL_PLATFORMS).toHaveLength(6);
  });

  it('points at the namespace that owns each label', () => {
    expect(platformLabelKey({ family: 'marketplace', platform: 'etsy' })).toBe(
      'collection.platform.etsy',
    );
    expect(platformLabelKey({ family: 'social', platform: 'tiktok' })).toBe(
      'social.platform.tiktok',
    );
  });
});

describe('socialPlatformForUrl', () => {
  it('recognises each supported host and its subdomains', () => {
    expect(socialPlatformForUrl('https://www.tiktok.com/@ceramics/video/1')).toBe('tiktok');
    expect(socialPlatformForUrl('https://m.youtube.com/watch?v=1')).toBe('youtube');
    expect(socialPlatformForUrl('https://youtu.be/abc')).toBe('youtube');
    expect(socialPlatformForUrl('https://www.reddit.com/r/pottery')).toBe('reddit');
    expect(socialPlatformForUrl('https://x.com/ceramics')).toBe('x');
    expect(socialPlatformForUrl('https://twitter.com/ceramics')).toBe('x');
  });

  it('rejects unknown hosts and malformed values', () => {
    expect(socialPlatformForUrl('https://example.com/post/1')).toBeUndefined();
    expect(socialPlatformForUrl('not a url')).toBeUndefined();
    expect(socialPlatformForUrl('https://tiktok.com.evil.example/@a/video/1')).toBeUndefined();
  });
});
