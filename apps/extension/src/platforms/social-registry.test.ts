import type { SocialPlatform } from '@product-scout/contracts';
import { describe, expect, it } from 'vitest';

import {
  createDefaultSocialAdapterRegistry,
  createSocialAdapterRegistry,
  SOCIAL_CAPTURE_PLATFORMS,
  socialAdapterRegistry,
} from './social-registry.ts';
import { createUnsupportedAdapter } from './social-registry.ts';
import type { SocialNormalizeInput, SocialPlatformAdapter } from '@product-scout/contracts';

const PLATFORMS: readonly SocialPlatform[] = [
  'tiktok',
  'pinterest',
  'reddit',
  'instagram',
  'youtube',
  'x',
];

function unsupportedAdapters(): SocialPlatformAdapter[] {
  return PLATFORMS.map((platform) => createUnsupportedAdapter(platform, 'test reason'));
}

const normalizeInput: SocialNormalizeInput = {
  url: new URL('https://www.reddit.com/search.json?q=mug'),
  body: { posts: [] },
  pageUrl: new URL('https://www.reddit.com/search/?q=mug'),
  capturedAt: '2026-12-12T00:00:00.000Z',
};

describe('createSocialAdapterRegistry host resolution', () => {
  const registry = createDefaultSocialAdapterRegistry();

  it('resolves each platform host, including www and m subdomains', () => {
    const cases: readonly [string, SocialPlatform][] = [
      ['https://www.tiktok.com/search?q=mug', 'tiktok'],
      ['https://m.tiktok.com/api/search/general/full/', 'tiktok'],
      ['https://www.pinterest.com/resource/BaseSearchResource/get/', 'pinterest'],
      ['https://m.pinterest.com/search/pins/?q=mug', 'pinterest'],
      ['https://www.reddit.com/r/mugs', 'reddit'],
      ['https://old.reddit.com/r/mugs', 'reddit'],
      ['https://www.instagram.com/explore/tags/mug', 'instagram'],
      ['https://www.youtube.com/results?search_query=mug', 'youtube'],
      ['https://m.youtube.com/results?search_query=mug', 'youtube'],
      ['https://x.com/search?q=mug', 'x'],
      ['https://www.x.com/search?q=mug', 'x'],
      ['https://m.x.com/search?q=mug', 'x'],
      ['https://twitter.com/search?q=mug', 'x'],
      ['https://mobile.twitter.com/search?q=mug', 'x'],
    ];

    for (const [url, platform] of cases) {
      expect(registry.forUrl(new URL(url))?.platform).toBe(platform);
    }
  });

  it('normalizes host casing and a trailing DNS dot', () => {
    expect(registry.forUrl(new URL('https://WWW.REDDIT.COM/r/mugs'))?.platform).toBe('reddit');
    expect(registry.forUrl(new URL('https://www.reddit.com./r/mugs'))?.platform).toBe('reddit');
  });

  it('rejects unknown hosts, lookalikes and hosts whose adapter is not registered', () => {
    for (const url of [
      'https://example.test/',
      'https://reddit.com.evil.test/r/mugs',
      'https://notreddit.com/r/mugs',
      'https://reddit.complete.test/r/mugs',
      'https://m.youtube.com.evil.test/results',
      'https://twitter.com.evil.test/search',
    ]) {
      expect(registry.forUrl(new URL(url))).toBeUndefined();
    }

    const youtubeOnly = createSocialAdapterRegistry([
      createUnsupportedAdapter('youtube', 'test reason'),
    ]);
    expect(youtubeOnly.forUrl(new URL('https://www.reddit.com/r/mugs'))).toBeUndefined();
    expect(youtubeOnly.forUrl(new URL('https://www.youtube.com/results'))?.platform).toBe(
      'youtube',
    );
  });

  it('returns the registered adapter by platform and in registration order', () => {
    const adapters = unsupportedAdapters();
    const registry = createSocialAdapterRegistry(adapters);

    for (const adapter of adapters) {
      expect(registry.get(adapter.platform)).toBe(adapter);
    }

    expect(registry.all()).toEqual(adapters);
    expect(registry.get('reddit')).toBe(registry.forUrl(new URL('https://www.reddit.com/r/mugs')));
    expect(createSocialAdapterRegistry([]).all()).toEqual([]);
  });
});

describe('createSocialAdapterRegistry invariants', () => {
  it('rejects duplicate platforms at construction', () => {
    const reddit = createUnsupportedAdapter('reddit', 'test reason');

    expect(() => createSocialAdapterRegistry([reddit, reddit])).toThrow(
      /Duplicate social platform adapter: reddit/,
    );
    expect(() =>
      createSocialAdapterRegistry([reddit, createUnsupportedAdapter('reddit', 'other reason')]),
    ).toThrow(/Duplicate social platform adapter: reddit/);
  });

  it('registers a fixture-backed adapter for every platform', () => {
    const registry = createDefaultSocialAdapterRegistry();

    expect(registry.all().map((adapter) => adapter.platform)).toEqual(PLATFORMS);
    const versions: Record<(typeof PLATFORMS)[number], string> = {
      tiktok: '2',
      pinterest: '3',
      reddit: '2',
      instagram: '2',
      youtube: '2',
      x: '2',
    };
    for (const platform of PLATFORMS) {
      const adapter = registry.get(platform);
      expect(adapter?.version, platform).toBe(versions[platform]);
      expect(adapter?.capabilities.search, platform).toBe(true);
    }

    // Pinterest has a real detail fixture but no public comment resource was
    // captured, so only its comments capability stays false.
    const capabilities: Record<
      (typeof PLATFORMS)[number],
      { search: boolean; detail: boolean; comments: boolean }
    > = {
      tiktok: { search: true, detail: true, comments: true },
      pinterest: { search: true, detail: true, comments: true },
      reddit: { search: true, detail: true, comments: true },
      instagram: { search: true, detail: true, comments: true },
      youtube: { search: true, detail: true, comments: true },
      x: { search: true, detail: true, comments: true },
    };
    for (const platform of PLATFORMS) {
      expect(registry.get(platform)?.capabilities, platform).toEqual(capabilities[platform]);
    }

    const reddit = registry.get('reddit');
    expect(reddit?.matchesPage(new URL('https://www.reddit.com/search/?q=mug'))).toBe('search');
    expect(
      reddit?.matchesResponse(
        new URL('https://www.reddit.com/svc/shreddit/search/?q=mug&type=posts'),
      ),
    ).toBe(true);

    const instagram = registry.get('instagram');
    expect(
      instagram?.matchesPage(new URL('https://www.instagram.com/explore/search/keyword/?q=mug')),
    ).toBe('search');
    expect(instagram?.matchesResponse(new URL('https://www.instagram.com/api/graphql'))).toBe(true);

    const youtube = registry.get('youtube');
    for (const path of ['search', 'player', 'next']) {
      expect(youtube?.matchesResponse(new URL(`https://www.youtube.com/youtubei/v1/${path}`))).toBe(
        true,
      );
    }
    expect(
      registry.get('x')?.matchesResponse(new URL('https://x.com/i/api/graphql/hash/TweetDetail')),
    ).toBe(true);
    expect(socialAdapterRegistry.all().map((adapter) => adapter.platform)).toEqual(
      registry.all().map((adapter) => adapter.platform),
    );
    expect(SOCIAL_CAPTURE_PLATFORMS).toEqual(PLATFORMS);
  });
});

describe('createUnsupportedAdapter', () => {
  it('behaves like an unsupported adapter instead of returning empty silently', () => {
    const adapter = createUnsupportedAdapter('instagram', 'no captured fixture yet');

    expect(adapter.platform).toBe('instagram');
    expect(adapter.version).toBe('unsupported');
    expect(adapter.capabilities).toEqual({ search: false, detail: false, comments: false });
    expect(adapter.matchesPage(new URL('https://www.instagram.com/explore/tags/mug'))).toBe(
      'unknown',
    );
    expect(adapter.buildSearchUrl('mug')).toBeUndefined();
    expect(adapter.matchesResponse(new URL('https://www.instagram.com/graphql/query'))).toBe(false);

    const result = adapter.normalize(normalizeInput);
    expect(result.posts).toEqual([]);
    expect(result.comments).toEqual([]);
    expect(result.warnings).toEqual([
      'Unsupported social platform "instagram": no captured fixture yet',
    ]);
  });

  it('does not share mutable capabilities between adapters', () => {
    const first = createUnsupportedAdapter('reddit', 'a');
    const second = createUnsupportedAdapter('youtube', 'b');

    expect(first.capabilities).not.toBe(second.capabilities);
  });
});
