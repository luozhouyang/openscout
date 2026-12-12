// @vitest-environment node

import { SocialCaptureRecordSchema } from '@product-scout/contracts';
import { describe, expect, it } from 'vitest';

import { loadSocialFixture } from '../../../../tests/setup/social-fixtures.ts';
import type { SocialNormalizeInput } from './types.ts';
import { createXAdapter } from './x.ts';

const RESPONSE_URL = new URL('https://x.com/i/api/graphql/WcMk5GS1l9BTv_pVWxqS8A/SearchTimeline');
const PAGE_URL = new URL('https://x.com/search?q=ceramic%20mug');
const CAPTURED_AT = '2026-12-12T05:34:38.327Z';

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readPath(value: unknown, path: readonly string[]): unknown {
  let current: unknown = value;

  for (const key of path) {
    if (!isRecord(current)) {
      return undefined;
    }
    current = current[key];
  }

  return current;
}

function instructionEntries(body: unknown): unknown[] {
  const instructions = readPath(body, [
    'data',
    'search_by_raw_query',
    'search_timeline',
    'timeline',
    'instructions',
  ]);
  if (!Array.isArray(instructions)) {
    return [];
  }

  return instructions.flatMap((instruction) => {
    const entries = readPath(instruction, ['entries']);
    return Array.isArray(entries) ? entries : [];
  });
}

/** Raw tweet results exactly as the committed fixture stores them. */
function tweetResults(body: unknown): JsonRecord[] {
  return instructionEntries(body)
    .map((entry) => readPath(entry, ['content', 'itemContent', 'tweet_results', 'result']))
    .filter(isRecord);
}

function normalize(body: unknown): ReturnType<ReturnType<typeof createXAdapter>['normalize']> {
  const input: SocialNormalizeInput = {
    url: RESPONSE_URL,
    body,
    pageUrl: PAGE_URL,
    capturedAt: CAPTURED_AT,
  };
  return createXAdapter().normalize(input);
}

function absoluteHttpUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length === 0) {
    return undefined;
  }

  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** Entity links as the adapter must choose them: expanded, else short. */
function expectedProductLinks(tweet: JsonRecord): string[] {
  const urls = readPath(tweet, ['legacy', 'entities', 'urls']);
  if (!Array.isArray(urls)) {
    return [];
  }

  const links: string[] = [];
  const seen = new Set<string>();

  for (const item of urls) {
    if (!isRecord(item)) {
      continue;
    }

    const preferred = absoluteHttpUrl(item['expanded_url']) ?? absoluteHttpUrl(item['url']);
    if (preferred === undefined || seen.has(preferred)) {
      continue;
    }

    seen.add(preferred);
    links.push(preferred);
    if (links.length >= 20) {
      break;
    }
  }

  return links;
}

/** Photo URLs the adapter should map, in fixture order. */
function expectedMedia(tweet: JsonRecord): string[] {
  const rawMedia = readPath(tweet, ['legacy', 'extended_entities', 'media']);
  if (!Array.isArray(rawMedia)) {
    return [];
  }

  const urls: string[] = [];
  const seen = new Set<string>();

  for (const item of rawMedia) {
    if (!isRecord(item)) {
      continue;
    }

    const url = absoluteHttpUrl(item['media_url_https']) ?? absoluteHttpUrl(item['media_url']);
    if (url === undefined || seen.has(url)) {
      continue;
    }

    seen.add(url);
    urls.push(url);
    if (urls.length >= 20) {
      break;
    }
  }

  return urls;
}

function screenName(tweet: JsonRecord): string | undefined {
  const user = readPath(tweet, ['core', 'user_results', 'result']);
  const legacy = readPath(user, ['legacy', 'screen_name']);
  if (typeof legacy === 'string' && legacy.length > 0) {
    return legacy;
  }
  const core = readPath(user, ['core', 'screen_name']);
  return typeof core === 'string' && core.length > 0 ? core : undefined;
}

describe('createXAdapter fixture replay', () => {
  it('normalizes every tweet entry in the committed SearchTimeline fixture', async () => {
    const fixture = await loadSocialFixture<unknown>('x', 'search');
    const tweets = tweetResults(fixture.body);
    expect(tweets.length).toBeGreaterThan(0);

    const result = normalize(fixture.body);

    expect(result.posts).toHaveLength(tweets.length);
    expect(result.comments).toEqual([]);
    expect(result.warnings).toEqual([]);

    for (const post of result.posts) {
      expect(SocialCaptureRecordSchema.safeParse(post).success).toBe(true);
      expect(post.platform).toBe('x');
      expect(post.kind).toBe('post');
      expect(post.provenance).toEqual({
        accessMethod: 'user-assisted',
        provider: 'chrome-extension',
        sourceUrl: PAGE_URL.href,
        capturedAt: CAPTURED_AT,
      });
    }

    expect(new Set(result.posts.map((post) => post.externalId)).size).toBe(result.posts.length);

    const rawFirst = tweets[0];
    const first = result.posts[0];
    expect(rawFirst).toBeDefined();
    expect(first).toBeDefined();
    if (rawFirst === undefined || first === undefined) {
      return;
    }

    const legacy = readPath(rawFirst, ['legacy']);
    const externalId = readPath(rawFirst, ['rest_id']);
    const screen = screenName(rawFirst);
    const fullText = readPath(legacy, ['full_text']);
    const createdAt = readPath(legacy, ['created_at']);
    const expectedPublishedAt =
      typeof createdAt === 'string' && !Number.isNaN(Date.parse(createdAt))
        ? new Date(Date.parse(createdAt)).toISOString()
        : undefined;

    expect(first.externalId).toBe(externalId);
    expect(first.url).toBe(
      screen === undefined
        ? `https://x.com/i/status/${String(externalId)}`
        : `https://x.com/${screen}/status/${String(externalId)}`,
    );
    expect(first.text).toBe(fullText);
    expect(first.publishedAt).toBe(expectedPublishedAt);
    expect(first.author?.externalId).toBe(
      readPath(rawFirst, ['core', 'user_results', 'result', 'rest_id']),
    );
    expect(first.author?.handle).toBe(screen);
    expect(first.author?.displayName).toBe(
      readPath(rawFirst, ['core', 'user_results', 'result', 'core', 'name']),
    );

    expect(first.metrics?.repostCount).toBe(readPath(legacy, ['retweet_count']));
    expect(first.metrics?.commentCount).toBe(readPath(legacy, ['reply_count']));
    expect(first.metrics?.quoteCount).toBe(readPath(legacy, ['quote_count']));
    // The fixture's view count is a sanitizer pseudonym, not a numeric string.
    expect(first.metrics?.viewCount).toBeUndefined();

    const likeIndex = tweets.findIndex(
      (tweet) => typeof readPath(tweet, ['legacy', 'favorite_count']) === 'number',
    );
    expect(likeIndex).toBeGreaterThan(-1);
    expect(result.posts[likeIndex]?.metrics?.likeCount).toBe(
      readPath(tweets[likeIndex], ['legacy', 'favorite_count']),
    );

    let linkedTweets = 0;
    for (const [index, rawTweet] of tweets.entries()) {
      const expected = expectedProductLinks(rawTweet);
      if (expected.length === 0) {
        continue;
      }

      linkedTweets += 1;
      expect(result.posts[index]?.productLinks).toEqual(expected);
    }
    expect(linkedTweets).toBeGreaterThan(0);

    let mediaTweets = 0;
    let mediaCount = 0;
    for (const [index, rawTweet] of tweets.entries()) {
      const expected = expectedMedia(rawTweet);
      if (expected.length === 0) {
        continue;
      }

      mediaTweets += 1;
      mediaCount += expected.length;
      expect(result.posts[index]?.media).toEqual(expected.map((url) => ({ type: 'image', url })));
    }
    expect(mediaTweets).toBeGreaterThan(0);
    expect(mediaCount).toBeGreaterThan(mediaTweets);
  });

  it('does not scrape product links out of tweet text', async () => {
    const fixture = await loadSocialFixture<unknown>('x', 'search');
    const body = structuredClone(fixture.body);
    const first = tweetResults(body)[0];
    expect(first).toBeDefined();
    if (first === undefined) {
      return;
    }

    const legacy = readPath(first, ['legacy']);
    if (!isRecord(legacy)) {
      throw new Error('fixture tweet has no legacy object');
    }

    legacy['full_text'] = 'A ceramic mug from https://example.com/not-an-entity';

    const post = normalize(body).posts[0];
    expect(post?.text).toBe('A ceramic mug from https://example.com/not-an-entity');
    expect(post?.productLinks).toBeUndefined();
  });

  it('omits metrics and publishedAt when the fields are missing, without inventing zeros', async () => {
    const fixture = await loadSocialFixture<unknown>('x', 'search');
    const body = structuredClone(fixture.body);
    const first = tweetResults(body)[0];
    expect(first).toBeDefined();
    if (first === undefined) {
      return;
    }

    const legacy = readPath(first, ['legacy']);
    if (!isRecord(legacy)) {
      throw new Error('fixture tweet has no legacy object');
    }

    delete first['views'];
    delete legacy['favorite_count'];
    delete legacy['retweet_count'];
    delete legacy['reply_count'];
    delete legacy['quote_count'];
    delete legacy['created_at'];

    const result = normalize(body);
    const post = result.posts[0];
    expect(post).toBeDefined();
    expect(result.warnings).toEqual([]);
    expect(post?.metrics).toBeUndefined();
    expect(post?.publishedAt).toBeUndefined();
  });

  it('maps numeric-string views, numeric likes and a parseable created_at', async () => {
    const fixture = await loadSocialFixture<unknown>('x', 'search');
    const body = structuredClone(fixture.body);
    const first = tweetResults(body)[0];
    expect(first).toBeDefined();
    if (first === undefined) {
      return;
    }

    const legacy = readPath(first, ['legacy']);
    if (!isRecord(legacy)) {
      throw new Error('fixture tweet has no legacy object');
    }

    first['views'] = { count: '34567' };
    legacy['favorite_count'] = 12;
    legacy['created_at'] = '2026-12-10T12:34:56.000Z';

    const post = normalize(body).posts[0];
    expect(post?.metrics).toEqual({
      likeCount: 12,
      repostCount: 0,
      commentCount: 0,
      quoteCount: 0,
      viewCount: 34567,
    });
    expect(post?.publishedAt).toBe('2026-12-10T12:34:56.000Z');
  });

  it('warns and returns no records for an unknown response shape', () => {
    const result = normalize({ data: { search_by_raw_query: {} } });

    expect(result.posts).toEqual([]);
    expect(result.comments).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('Unrecognized X SearchTimeline response');
  });
});

describe('createXAdapter URL rules', () => {
  it('reports search-only capabilities', () => {
    const adapter = createXAdapter();

    expect(adapter.platform).toBe('x');
    expect(adapter.version).toBe('1');
    expect(adapter.capabilities).toEqual({
      search: true,
      detail: false,
      comments: false,
    });
  });

  it('recognizes x.com and twitter.com search/detail pages only', () => {
    const adapter = createXAdapter();

    expect(adapter.matchesPage(new URL('https://x.com/search?q=mug'))).toBe('search');
    expect(adapter.matchesPage(new URL('https://www.x.com/search/?q=mug'))).toBe('search');
    expect(adapter.matchesPage(new URL('https://twitter.com/search?q=mug'))).toBe('search');
    expect(adapter.matchesPage(new URL('https://x.com/alice/status/123'))).toBe('detail');
    expect(adapter.matchesPage(new URL('https://mobile.twitter.com/i/status/123'))).toBe('detail');
    expect(adapter.matchesPage(new URL('https://x.com/home'))).toBe('unknown');
    expect(adapter.matchesPage(new URL('https://example.test/search'))).toBe('unknown');
    expect(adapter.matchesPage(new URL('https://notx.com/search'))).toBe('unknown');
  });

  it('builds the live search URL with an encoded query', () => {
    const adapter = createXAdapter();

    expect(adapter.buildSearchUrl('ceramic mug')).toBe(
      'https://x.com/search?q=ceramic%20mug&f=live',
    );
    expect(adapter.buildSearchUrl('mug & cup')).toBe(
      'https://x.com/search?q=mug%20%26%20cup&f=live',
    );
    expect(adapter.buildSearchUrl('   ')).toBeUndefined();
  });

  it('matches only GraphQL SearchTimeline responses', () => {
    const adapter = createXAdapter();

    expect(adapter.matchesResponse(RESPONSE_URL)).toBe(true);
    expect(
      adapter.matchesResponse(
        new URL('https://x.com/i/api/graphql/another-id/SearchTimeline?variables=%7B%7D'),
      ),
    ).toBe(true);
    expect(
      adapter.matchesResponse(new URL('https://x.com/i/api/graphql/another-id/SearchTimeline/')),
    ).toBe(true);
    expect(
      adapter.matchesResponse(
        new URL('https://twitter.com/i/api/graphql/another-id/SearchTimeline'),
      ),
    ).toBe(true);
    expect(
      adapter.matchesResponse(
        new URL('https://mobile.twitter.com/i/api/graphql/another-id/SearchTimeline/'),
      ),
    ).toBe(true);
    expect(
      adapter.matchesResponse(new URL('https://x.com/i/api/graphql/bad.operation/SearchTimeline')),
    ).toBe(false);
    expect(
      adapter.matchesResponse(
        new URL('https://x.com/i/api/graphql/another-id/SearchTimeline/extra'),
      ),
    ).toBe(false);
    expect(
      adapter.matchesResponse(new URL('https://x.com/i/api/graphql/another-id/UserTweets')),
    ).toBe(false);
    expect(
      adapter.matchesResponse(new URL('https://x.com/i/api/1.1/search/tweets.json?q=mug')),
    ).toBe(false);
    expect(adapter.matchesResponse(new URL('https://x.com/home'))).toBe(false);
    expect(
      adapter.matchesResponse(
        new URL('https://example.test/i/api/graphql/another-id/SearchTimeline'),
      ),
    ).toBe(false);
    expect(
      adapter.matchesResponse(new URL('https://notx.com/i/api/graphql/another-id/SearchTimeline')),
    ).toBe(false);
    expect(
      adapter.matchesResponse(
        new URL('https://twitter.com.evil.test/i/api/graphql/another-id/SearchTimeline'),
      ),
    ).toBe(false);
  });
});
