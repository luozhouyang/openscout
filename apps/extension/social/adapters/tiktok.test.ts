// @vitest-environment node

import { SocialCaptureRecordSchema, type SocialCaptureRecord } from '@product-scout/contracts';
import { describe, expect, it } from 'vitest';

import { loadSocialFixture } from '../../../../tests/setup/social-fixtures.ts';
import { createTiktokAdapter } from './tiktok.ts';

const adapter = createTiktokAdapter();
const pageUrl = new URL('https://www.tiktok.com/search?q=ceramic+mug');
const capturedAt = '2026-12-12T05:33:31.036Z';
const responseUrl = 'https://www.tiktok.com/api/search/general/full/';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function collectItems(body: unknown): Record<string, unknown>[] {
  if (!isRecord(body) || !Array.isArray(body['data'])) {
    return [];
  }

  const items: Record<string, unknown>[] = [];
  for (const entry of body['data']) {
    if (isRecord(entry) && isRecord(entry['item'])) {
      items.push(entry['item']);
    }
  }
  return items;
}

function itemBody(item: Record<string, unknown>, type: string | number = 'video'): unknown {
  return { data: [{ type, item }] };
}

function normalize(body: unknown, sourceUrl = responseUrl) {
  return adapter.normalize({
    url: new URL(sourceUrl),
    body,
    pageUrl,
    capturedAt,
  });
}

async function loadSearchFixture(): Promise<{
  body: unknown;
  capturedAt: string;
  sourceUrl: string;
}> {
  const fixture = await loadSocialFixture('tiktok', 'search');
  return {
    body: fixture.body,
    capturedAt: fixture.entry.capturedAt,
    sourceUrl: fixture.entry.sourceUrl,
  };
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function requiredItem(
  items: readonly Record<string, unknown>[],
  index = 0,
): Record<string, unknown> {
  const item = items[index];
  if (item === undefined) {
    throw new Error(`TikTok search fixture has no item at index ${index}`);
  }
  return item;
}

function requiredPost(posts: readonly SocialCaptureRecord[], index = 0): SocialCaptureRecord {
  const post = posts[index];
  if (post === undefined) {
    throw new Error(`TikTok adapter produced no post at index ${index}`);
  }
  return post;
}

describe('TikTok adapter identity', () => {
  it('advertises only the search capability this slice proves', () => {
    expect(adapter.platform).toBe('tiktok');
    expect(adapter.version).toBe('1');
    expect(adapter.capabilities).toEqual({ search: true, detail: false, comments: false });
  });

  it('recognizes TikTok search, detail and unknown pages', () => {
    const cases: readonly [string, 'search' | 'detail' | 'unknown'][] = [
      ['https://www.tiktok.com/search?q=mug', 'search'],
      ['https://www.tiktok.com/search/', 'search'],
      ['https://m.tiktok.com/search?q=mug', 'search'],
      ['https://www.tiktok.com/@mug.maker/video/123456', 'detail'],
      ['https://m.tiktok.com/@mug.maker/video/123456/', 'detail'],
      ['https://www.tiktok.com/video/123456', 'detail'],
      ['https://www.tiktok.com/@mug.maker', 'unknown'],
      ['https://www.tiktok.com/', 'unknown'],
      ['https://example.test/search?q=mug', 'unknown'],
      ['https://www.tiktok.com.evil.test/search?q=mug', 'unknown'],
    ];

    for (const [url, kind] of cases) {
      expect(adapter.matchesPage(new URL(url))).toBe(kind);
    }
  });

  it('builds an encoded search URL', () => {
    expect(adapter.buildSearchUrl('ceramic mug & "tea"')).toBe(
      'https://www.tiktok.com/search?q=ceramic%20mug%20%26%20%22tea%22',
    );
    expect(adapter.buildSearchUrl('  ')).toBeUndefined();
  });

  it('matches only the TikTok search endpoint', () => {
    expect(
      adapter.matchesResponse(new URL('https://www.tiktok.com/api/search/general/full/')),
    ).toBe(true);
    expect(adapter.matchesResponse(new URL('https://m.tiktok.com/api/search/general/full'))).toBe(
      true,
    );
    expect(
      adapter.matchesResponse(
        new URL('https://www.tiktok.com/api/search/general/full/?keyword=mug'),
      ),
    ).toBe(true);
    expect(adapter.matchesResponse(new URL('https://www.tiktok.com/api/search/item/full/'))).toBe(
      false,
    );
    expect(adapter.matchesResponse(new URL('https://example.test/api/search/general/full/'))).toBe(
      false,
    );
  });
});

describe('TikTok search fixture replay', () => {
  it('maps every captured item to a schema-valid post', async () => {
    const fixture = await loadSearchFixture();
    const items = collectItems(fixture.body);
    expect(items.length).toBeGreaterThan(0);

    const result = normalize(fixture.body, fixture.sourceUrl);

    expect(result.posts).toHaveLength(items.length);
    for (const post of result.posts) {
      expect(SocialCaptureRecordSchema.safeParse(post).success).toBe(true);
      // The no-handle URL must keep the empty `@` segment: bare `/video/<id>`
      // redirects to /404 on TikTok.
      expect(post.url).not.toMatch(/^https:\/\/www\.tiktok\.com\/video\//);
    }
    expect(result.comments).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it('maps ids, canonical URLs, text, metrics, hashtags and media from real fields', async () => {
    const fixture = await loadSearchFixture();
    const items = collectItems(fixture.body);
    const firstItem = requiredItem(items);

    const result = normalize(fixture.body, fixture.sourceUrl);
    const firstPost = requiredPost(result.posts);
    const externalId = firstItem['id'];
    expect(typeof externalId).toBe('string');

    expect(firstPost).toMatchObject({
      schemaVersion: 1,
      captureId: `social-capture:tiktok:${String(externalId)}`,
      platform: 'tiktok',
      externalId,
      kind: 'video',
      url: `https://www.tiktok.com/@/video/${String(externalId)}`,
      text: firstItem['desc'],
      provenance: {
        accessMethod: 'user-assisted',
        provider: 'chrome-extension',
        sourceUrl: pageUrl.href,
        capturedAt: fixture.capturedAt,
      },
    });

    const stats = firstItem['stats'];
    expect(isRecord(stats)).toBe(true);
    if (isRecord(stats)) {
      expect(firstPost.metrics).toEqual({
        viewCount: stats['playCount'],
        likeCount: stats['diggCount'],
        commentCount: stats['commentCount'],
        shareCount: stats['shareCount'],
        saveCount: stats['collectCount'],
      });
    }

    const createTime = firstItem['createTime'];
    expect(typeof createTime).toBe('number');
    expect(firstPost.publishedAt).toBe(new Date(Number(createTime) * 1000).toISOString());
    for (const post of result.posts) {
      if (post.publishedAt !== undefined) {
        expect(new Date(post.publishedAt).toISOString()).toBe(post.publishedAt);
      }
    }

    const challenges = firstItem['challenges'];
    if (Array.isArray(challenges) && isRecord(challenges[0])) {
      expect(firstPost.hashtags?.[0]).toBe(challenges[0]['title']);
    }

    const video = firstItem['video'];
    if (isRecord(video)) {
      expect(firstPost.media).toEqual([{ type: 'thumbnail', url: video['cover'] }]);
    }

    // The sanitizer blanks author identifiers, so the fallback URL and an
    // absent author are the honest mapping of this fixture.
    expect(firstPost.author).toBeUndefined();
  });

  it('maps author fields when the response exposes them', async () => {
    const fixture = await loadSearchFixture();
    const item = cloneJson(requiredItem(collectItems(fixture.body)));
    item['author'] = { id: 'author-42', uniqueId: 'mug.maker', nickname: 'Mug Maker' };
    item['authorStats'] = { followerCount: 12_345 };

    const result = normalize(itemBody(item), fixture.sourceUrl);
    const post = requiredPost(result.posts);

    expect(post.url).toBe(`https://www.tiktok.com/@mug.maker/video/${String(item['id'])}`);
    expect(post.author).toEqual({
      externalId: 'author-42',
      handle: 'mug.maker',
      displayName: 'Mug Maker',
      followerCount: 12_345,
    });
  });

  it('keeps zero-valued metrics but invents none when stats are missing', async () => {
    const fixture = await loadSearchFixture();
    const item = cloneJson(requiredItem(collectItems(fixture.body)));
    delete item['stats'];

    const missing = normalize(itemBody(item), fixture.sourceUrl);
    const missingPost = requiredPost(missing.posts);
    expect(missingPost.metrics).toBeUndefined();
    expect(missingPost === undefined || !('metrics' in missingPost)).toBe(true);

    const zeroed = cloneJson(item);
    zeroed['stats'] = {
      playCount: 0,
      diggCount: 0,
      commentCount: 0,
      shareCount: 0,
      collectCount: 0,
    };
    const zeros = normalize(itemBody(zeroed), fixture.sourceUrl);
    expect(requiredPost(zeros.posts).metrics).toEqual({
      viewCount: 0,
      likeCount: 0,
      commentCount: 0,
      shareCount: 0,
      saveCount: 0,
    });
  });

  it('drops non-integer and negative counters instead of coercing them', async () => {
    const fixture = await loadSearchFixture();
    const item = cloneJson(requiredItem(collectItems(fixture.body)));
    item['stats'] = {
      playCount: -1,
      diggCount: 1.5,
      commentCount: Number.NaN,
      shareCount: '10',
      collectCount: Number.POSITIVE_INFINITY,
    };

    const result = normalize(itemBody(item), fixture.sourceUrl);

    expect(requiredPost(result.posts).metrics).toBeUndefined();
  });

  it('falls back to originCover and skips non-http media', async () => {
    const fixture = await loadSearchFixture();
    const item = cloneJson(requiredItem(collectItems(fixture.body)));
    const video = item['video'];
    if (!isRecord(video)) {
      throw new Error('TikTok fixture item has no video object');
    }
    delete video['cover'];

    const fallback = normalize(itemBody(item), fixture.sourceUrl);
    expect(requiredPost(fallback.posts).media).toEqual([
      { type: 'thumbnail', url: video['originCover'] },
    ]);

    video['originCover'] = 'data:image/png;base64,AAAA';
    const invalid = normalize(itemBody(item), fixture.sourceUrl);
    expect(requiredPost(invalid.posts).media).toBeUndefined();
  });

  it('dedupes hashtags and keeps at most 100', async () => {
    const fixture = await loadSearchFixture();
    const item = cloneJson(requiredItem(collectItems(fixture.body)));
    item['challenges'] = [
      { title: 'mug' },
      { title: 'mug' },
      { title: 'ceramic' },
      { title: '' },
      { title: 42 },
      ...Array.from({ length: 120 }, (_, index) => ({ title: `tag-${index}` })),
    ];

    const result = normalize(itemBody(item), fixture.sourceUrl);
    const tags = requiredPost(result.posts).hashtags;

    expect(tags).toHaveLength(100);
    expect(tags?.slice(0, 2)).toEqual(['mug', 'ceramic']);
    expect(new Set(tags).size).toBe(tags?.length);
  });

  it('extracts unique absolute product links from the description', async () => {
    const fixture = await loadSearchFixture();
    const item = cloneJson(requiredItem(collectItems(fixture.body)));
    item['desc'] =
      'Shop https://example.com/mug, then https://example.com/mug and https://example.org/plate. Ignore ftp://example.org/file';

    const result = normalize(itemBody(item), fixture.sourceUrl);

    expect(requiredPost(result.posts).productLinks).toEqual([
      'https://example.com/mug',
      'https://example.org/plate',
    ]);
  });

  it('keeps at most 20 product links', async () => {
    const fixture = await loadSearchFixture();
    const item = cloneJson(requiredItem(collectItems(fixture.body)));
    const links = Array.from({ length: 25 }, (_, index) => `https://example.com/item-${index}`);
    item['desc'] = links.join(' ');

    const result = normalize(itemBody(item), fixture.sourceUrl);

    expect(requiredPost(result.posts).productLinks).toHaveLength(20);
  });

  it('drops an invalid item with a warning and keeps valid siblings', () => {
    const result = normalize({
      data: [{ item: { desc: 'No id' } }, { item: { id: 'valid-1', desc: 'Kept' } }],
    });

    expect(result.posts).toHaveLength(1);
    expect(result.posts[0]?.externalId).toBe('valid-1');
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/id/);
  });

  it('returns one warning and no records for an unknown response shape', () => {
    for (const body of [null, {}, { data: 'not-an-array' }]) {
      const result = normalize(body);

      expect(result.posts).toEqual([]);
      expect(result.comments).toEqual([]);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toMatch(/data/);
    }
  });
});
