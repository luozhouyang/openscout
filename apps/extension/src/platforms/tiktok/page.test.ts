// @vitest-environment node

import {
  SocialCaptureCommentSchema,
  SocialCaptureRecordSchema,
  type SocialCaptureComment,
  type SocialCaptureRecord,
} from '@product-scout/contracts';
import { describe, expect, it } from 'vitest';

import { loadSocialFixture } from '../../../../../tests/setup/social-fixtures.ts';
import { createTiktokAdapter } from './page.ts';

const adapter = createTiktokAdapter();
const pageUrl = new URL('https://www.tiktok.com/search?q=ceramic+mug');
const capturedAt = '2026-12-12T05:33:31.036Z';
const responseUrl = 'https://www.tiktok.com/api/search/general/full/';
const detailResponseUrl = 'https://www.tiktok.com/api/item/detail/';
const commentsResponseUrl = 'https://www.tiktok.com/api/comment/list/';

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

function normalizeAt(
  body: unknown,
  sourceUrl: string | URL,
  page: string | URL = pageUrl,
  captured = capturedAt,
) {
  return adapter.normalize({
    url: sourceUrl instanceof URL ? sourceUrl : new URL(sourceUrl),
    body,
    pageUrl: page instanceof URL ? page : new URL(page),
    capturedAt: captured,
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

async function loadDetailFixture(): Promise<{
  body: unknown;
  capturedAt: string;
  sourceUrl: string;
}> {
  const fixture = await loadSocialFixture('tiktok', 'detail');
  return {
    body: fixture.body,
    capturedAt: fixture.entry.capturedAt,
    sourceUrl: fixture.entry.sourceUrl,
  };
}

async function loadCommentsFixture(): Promise<{
  body: unknown;
  capturedAt: string;
  sourceUrl: string;
}> {
  const fixture = await loadSocialFixture('tiktok', 'comments');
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

/** Reads the captured detail item from either supported detail envelope. */
function readDetailItem(body: unknown): Record<string, unknown> {
  if (!isRecord(body)) {
    throw new Error('TikTok detail fixture body is not an object');
  }

  const itemInfo = body['itemInfo'];
  if (isRecord(itemInfo) && isRecord(itemInfo['itemStruct'])) {
    return itemInfo['itemStruct'];
  }
  if (isRecord(body['itemStruct'])) {
    return body['itemStruct'];
  }
  throw new Error('TikTok detail fixture has no itemStruct');
}

/** Builds a detail page URL whose video id matches the captured item id. */
function detailPageUrl(item: Record<string, unknown>): URL {
  return new URL(`https://www.tiktok.com/@demo/video/${String(item['id'])}`);
}

function readRootComments(body: unknown): Record<string, unknown>[] {
  if (!isRecord(body) || !Array.isArray(body['comments'])) {
    throw new Error('TikTok comments fixture has no comments array');
  }

  const roots: Record<string, unknown>[] = [];
  for (const entry of body['comments']) {
    if (isRecord(entry)) {
      roots.push(entry);
    }
  }
  return roots;
}

interface EmbeddedPreview {
  readonly root: Record<string, unknown>;
  readonly preview: Record<string, unknown>;
}

/** The full reply previews a fixture embeds on its root comments. */
function readEmbeddedPreviews(body: unknown): EmbeddedPreview[] {
  const previews: EmbeddedPreview[] = [];
  for (const root of readRootComments(body)) {
    const raw = root['reply_comment'];
    const list = Array.isArray(raw) ? raw : isRecord(raw) ? [raw] : [];
    for (const preview of list) {
      if (
        isRecord(preview) &&
        typeof preview['cid'] === 'string' &&
        preview['cid'].trim().length > 0 &&
        typeof preview['text'] === 'string' &&
        preview['text'].trim().length > 0
      ) {
        previews.push({ root, preview });
      }
    }
  }
  return previews;
}

function requiredComment(
  comments: readonly SocialCaptureComment[],
  externalId: unknown,
): SocialCaptureComment {
  const comment = comments.find((candidate) => candidate.externalId === externalId);
  if (comment === undefined) {
    throw new Error(`TikTok adapter produced no comment "${String(externalId)}"`);
  }
  return comment;
}

describe('TikTok adapter identity', () => {
  it('advertises search, detail and comment capabilities for the replayed fixtures', () => {
    expect(adapter.platform).toBe('tiktok');
    expect(adapter.version).toBe('2');
    expect(adapter.capabilities).toEqual({ search: true, detail: true, comments: true });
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

  it('matches exactly the captured search, detail and comment endpoints over https', () => {
    const positives = [
      'https://www.tiktok.com/api/search/general/full',
      'https://www.tiktok.com/api/search/general/full/',
      'https://m.tiktok.com/api/search/general/full/?keyword=mug',
      'https://www.tiktok.com/api/item/detail',
      'https://www.tiktok.com/api/item/detail/',
      'https://m.tiktok.com/api/item/detail/?item_id=1',
      'https://www.tiktok.com/api/comment/list',
      'https://www.tiktok.com/api/comment/list/',
      'https://m.tiktok.com/api/comment/list/?aweme_id=1',
    ];
    for (const url of positives) {
      expect(adapter.matchesResponse(new URL(url))).toBe(true);
    }

    const negatives = [
      'https://example.test/api/search/general/full/',
      'https://www.tiktok.com.evil.test/api/comment/list/',
      'https://not-tiktok.com/api/item/detail/',
      'http://www.tiktok.com/api/search/general/full/',
      'https://www.tiktok.com/api/search/item/full/',
      'https://www.tiktok.com/api/search/general/full/continuation',
      'https://www.tiktok.com/api/comment/list/extra',
      'https://www.tiktok.com/api/item/detail/extra',
      'https://www.tiktok.com/api/comment/thread/',
    ];
    for (const url of negatives) {
      expect(adapter.matchesResponse(new URL(url))).toBe(false);
    }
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

describe('TikTok detail fixture replay', () => {
  it('maps exactly the captured item to one schema-valid post', async () => {
    const fixture = await loadDetailFixture();
    const item = readDetailItem(fixture.body);
    const page = detailPageUrl(item);

    const result = normalizeAt(fixture.body, fixture.sourceUrl, page, fixture.capturedAt);

    expect(result.posts).toHaveLength(1);
    expect(result.comments).toEqual([]);
    expect(result.warnings).toEqual([]);

    const post = requiredPost(result.posts);
    expect(SocialCaptureRecordSchema.safeParse(post).success).toBe(true);
    expect(post).toMatchObject({
      schemaVersion: 1,
      captureId: `social-capture:tiktok:${String(item['id'])}`,
      platform: 'tiktok',
      externalId: item['id'],
      kind: 'video',
      text: item['desc'],
      provenance: {
        accessMethod: 'user-assisted',
        provider: 'chrome-extension',
        sourceUrl: page.href,
        capturedAt: fixture.capturedAt,
      },
    });
  });

  it('emits only when the page video id matches the item id', async () => {
    const fixture = await loadDetailFixture();
    const item = readDetailItem(fixture.body);
    const itemId = String(item['id']);

    const matching = normalizeAt(
      fixture.body,
      fixture.sourceUrl,
      detailPageUrl(item),
      fixture.capturedAt,
    );
    expect(matching.posts).toHaveLength(1);
    expect(matching.posts[0]?.externalId).toBe(item['id']);
    expect(matching.warnings).toEqual([]);

    const mismatched = normalizeAt(
      fixture.body,
      fixture.sourceUrl,
      new URL('https://www.tiktok.com/@demo/video/999999999999'),
      fixture.capturedAt,
    );
    expect(mismatched.posts).toEqual([]);
    expect(mismatched.comments).toEqual([]);
    expect(mismatched.warnings).toHaveLength(1);
    expect(mismatched.warnings[0]).toContain(itemId);
    expect(mismatched.warnings[0]).toContain('999999999999');
    expect(mismatched.warnings[0]).toMatch(/does not match video/);

    // A page URL without a video id keeps the previous shape-based behavior.
    const noPageId = normalizeAt(fixture.body, fixture.sourceUrl, pageUrl, fixture.capturedAt);
    expect(noPageId.posts).toHaveLength(1);
    expect(noPageId.warnings).toEqual([]);
  });

  it('maps author, publish time, metrics, hashtags, cover and music attributes', async () => {
    const fixture = await loadDetailFixture();
    const item = readDetailItem(fixture.body);
    const result = normalizeAt(
      fixture.body,
      fixture.sourceUrl,
      detailPageUrl(item),
      fixture.capturedAt,
    );
    const post = requiredPost(result.posts);

    const author = item['author'];
    expect(isRecord(author)).toBe(true);
    if (isRecord(author)) {
      const authorStats = item['authorStats'];
      expect(post.author).toEqual({
        externalId: author['id'],
        handle: author['uniqueId'],
        displayName: author['nickname'],
        avatarUrl: author['avatarMedium'],
        bio: author['signature'],
        ...(isRecord(authorStats) && typeof authorStats['followerCount'] === 'number'
          ? { followerCount: authorStats['followerCount'] }
          : {}),
        ...(isRecord(authorStats) && typeof authorStats['followingCount'] === 'number'
          ? { followingCount: authorStats['followingCount'] }
          : {}),
        ...(isRecord(authorStats) && typeof authorStats['videoCount'] === 'number'
          ? { postCount: authorStats['videoCount'] }
          : {}),
        ...(typeof author['verified'] === 'boolean' ? { isVerified: author['verified'] } : {}),
      });
      expect(post.url).toBe(
        `https://www.tiktok.com/@${String(author['uniqueId'])}/video/${String(item['id'])}`,
      );
    }

    const createTime = item['createTime'];
    expect(typeof createTime).toBe('number');
    expect(post.publishedAt).toBe(new Date(Number(createTime) * 1000).toISOString());

    const stats = item['stats'];
    expect(isRecord(stats)).toBe(true);
    if (isRecord(stats)) {
      expect(post.metrics).toEqual({
        viewCount: stats['playCount'],
        likeCount: stats['diggCount'],
        commentCount: stats['commentCount'],
        shareCount: stats['shareCount'],
        saveCount: stats['collectCount'],
      });
    }

    const challenges = item['challenges'];
    expect(Array.isArray(challenges)).toBe(true);
    if (Array.isArray(challenges)) {
      const titles = challenges
        .map((challenge) => (isRecord(challenge) ? challenge['title'] : undefined))
        .filter((title): title is string => typeof title === 'string');
      expect(post.hashtags).toEqual(titles);
    }

    const video = item['video'];
    expect(isRecord(video)).toBe(true);
    if (isRecord(video)) {
      expect(post.media).toEqual([{ type: 'thumbnail', url: video['cover'] }]);
    }

    const music = item['music'];
    expect(isRecord(music)).toBe(true);
    if (isRecord(music)) {
      expect(post.attributes).toMatchObject({
        music: {
          id: music['id'],
          title: music['title'],
          authorName: music['authorName'],
          duration: music['duration'],
        },
      });
    }
  });

  it('accepts both network detail shapes and a numeric-string createTime', async () => {
    const fixture = await loadDetailFixture();
    const item = cloneJson(readDetailItem(fixture.body));
    const page = detailPageUrl(item);

    for (const body of [{ itemInfo: { itemStruct: item } }, { itemStruct: item }]) {
      const result = normalizeAt(body, detailResponseUrl, page, fixture.capturedAt);

      expect(result.posts).toHaveLength(1);
      expect(result.posts[0]?.externalId).toBe(item['id']);
      expect(result.comments).toEqual([]);
      expect(result.warnings).toEqual([]);
    }

    const timestamp = item['createTime'];
    expect(typeof timestamp).toBe('number');
    item['createTime'] = String(timestamp);

    const result = normalizeAt(
      { itemInfo: { itemStruct: item } },
      fixture.sourceUrl,
      page,
      fixture.capturedAt,
    );

    expect(requiredPost(result.posts).publishedAt).toBe(
      new Date(Number(timestamp) * 1000).toISOString(),
    );

    item['createTime'] = 'not-a-timestamp';
    const invalidTime = normalizeAt(
      { itemInfo: { itemStruct: item } },
      fixture.sourceUrl,
      page,
      fixture.capturedAt,
    );
    expect(requiredPost(invalidTime.posts).publishedAt).toBeUndefined();
  });

  it('drops an invalid detail item without throwing', async () => {
    const fixture = await loadDetailFixture();

    const missingItem = normalizeAt(
      { itemInfo: {} },
      detailResponseUrl,
      fixture.sourceUrl,
      fixture.capturedAt,
    );
    expect(missingItem.posts).toEqual([]);
    expect(missingItem.warnings).toHaveLength(1);
    expect(missingItem.warnings[0]).toMatch(/itemInfo\.itemStruct|itemStruct/);

    const missingId = normalizeAt(
      { itemInfo: { itemStruct: { desc: 'No id' } } },
      detailResponseUrl,
      fixture.sourceUrl,
      fixture.capturedAt,
    );
    expect(missingId.posts).toEqual([]);
    expect(missingId.warnings).toHaveLength(1);
    expect(missingId.warnings[0]).toMatch(/id/);
  });
});

describe('TikTok comments fixture replay', () => {
  it('maps every root comment and embedded reply preview to schema-valid comments', async () => {
    const fixture = await loadCommentsFixture();
    const detailFixture = await loadDetailFixture();
    const roots = readRootComments(fixture.body);
    const previews = readEmbeddedPreviews(fixture.body);

    const result = normalizeAt(
      fixture.body,
      fixture.sourceUrl,
      detailFixture.sourceUrl,
      fixture.capturedAt,
    );

    expect(result.posts).toEqual([]);
    expect(result.comments).toHaveLength(roots.length + previews.length);
    expect(
      result.comments.filter((comment) => comment.parentExternalId === undefined),
    ).toHaveLength(roots.length);
    expect(
      result.comments.filter((comment) => comment.parentExternalId !== undefined),
    ).toHaveLength(previews.length);

    for (const comment of result.comments) {
      expect(SocialCaptureCommentSchema.safeParse(comment).success).toBe(true);
      expect(comment.postExternalId.length).toBeGreaterThan(0);
      expect(comment.text.trim().length).toBeGreaterThan(0);
    }
    expect(result.warnings).toEqual([]);
    // `total` and `has_more` are pagination facts, never records.
    expect(result.comments).toHaveLength(roots.length + previews.length);
  });

  it('maps cid, post id, text, author, publish time and like count from real fields', async () => {
    const fixture = await loadCommentsFixture();
    const detailFixture = await loadDetailFixture();
    const roots = readRootComments(fixture.body);

    const result = normalizeAt(
      fixture.body,
      fixture.sourceUrl,
      detailFixture.sourceUrl,
      fixture.capturedAt,
    );

    for (const root of roots) {
      const comment = requiredComment(result.comments, root['cid']);
      const user = root['user'];
      const createTime = root['create_time'];

      expect(comment).toMatchObject({
        schemaVersion: 1,
        captureId: `social-capture:tiktok:${String(root['cid'])}`,
        platform: 'tiktok',
        externalId: root['cid'],
        postExternalId: root['aweme_id'],
        text: root['text'],
        publishedAt: new Date(Number(createTime) * 1000).toISOString(),
      });
      expect(comment.parentExternalId).toBeUndefined();

      if (isRecord(user)) {
        const avatarThumb = isRecord(user['avatar_thumb']) ? user['avatar_thumb'] : undefined;
        const avatarUrls = avatarThumb?.['url_list'];
        const avatarUrl =
          Array.isArray(avatarUrls) && typeof avatarUrls[0] === 'string'
            ? avatarUrls[0]
            : undefined;
        expect(comment.author).toEqual({
          externalId: user['uid'],
          handle: user['unique_id'],
          displayName: user['nickname'],
          ...(avatarUrl === undefined ? {} : { avatarUrl }),
        });
      }

      const diggCount = root['digg_count'];
      if (typeof diggCount === 'number') {
        expect(comment.metrics).toEqual({ likeCount: diggCount });
      } else {
        expect(comment.metrics).toBeUndefined();
      }
    }
  });

  it('links each embedded preview to its root comment', async () => {
    const fixture = await loadCommentsFixture();
    const detailFixture = await loadDetailFixture();
    const previews = readEmbeddedPreviews(fixture.body);

    const result = normalizeAt(
      fixture.body,
      fixture.sourceUrl,
      detailFixture.sourceUrl,
      fixture.capturedAt,
    );

    for (const { root, preview } of previews) {
      const child = requiredComment(result.comments, preview['cid']);
      expect(child).toMatchObject({
        externalId: preview['cid'],
        parentExternalId: root['cid'],
        text: preview['text'],
      });
      expect(child.postExternalId).toBe(root['aweme_id']);
    }
  });

  it('falls back to the video id in the page URL when aweme_id is absent', async () => {
    const fixture = await loadCommentsFixture();
    const body = cloneJson(fixture.body);
    const roots = readRootComments(body);

    for (const root of roots) {
      delete root['aweme_id'];
      const raw = root['reply_comment'];
      const list = Array.isArray(raw) ? raw : isRecord(raw) ? [raw] : [];
      for (const preview of list) {
        if (isRecord(preview)) {
          delete preview['aweme_id'];
        }
      }
    }

    // The committed detail manifest uses a neutral page URL so the capture
    // does not leak the creator handle; this test supplies the video URL shape
    // the adapter sees in production.
    const page = new URL('https://www.tiktok.com/@creator/video/123456789');
    const expectedPostId = '123456789';

    const result = normalizeAt(body, fixture.sourceUrl, page, fixture.capturedAt);
    const previews = readEmbeddedPreviews(body);

    expect(result.posts).toEqual([]);
    expect(result.comments).toHaveLength(roots.length + previews.length);
    expect(result.comments.every((comment) => comment.postExternalId === expectedPostId)).toBe(
      true,
    );
  });

  it('skips malformed entries with bounded warnings', async () => {
    const fixture = await loadCommentsFixture();
    const detailFixture = await loadDetailFixture();
    const body = cloneJson(fixture.body);
    const roots = readRootComments(body);
    const previews = readEmbeddedPreviews(body);
    const comments = (body as Record<string, unknown>)['comments'];
    if (!Array.isArray(comments)) {
      throw new Error('TikTok comments fixture has no comments array');
    }

    comments.push(null, 'not-a-comment', { text: 'No cid' }, { cid: 'str:malformed', text: '   ' });

    const result = normalizeAt(
      body,
      fixture.sourceUrl,
      detailFixture.sourceUrl,
      fixture.capturedAt,
    );

    expect(result.posts).toEqual([]);
    expect(result.comments).toHaveLength(roots.length + previews.length);
    expect(result.warnings.length).toBeGreaterThan(0);
    expect(result.warnings.length).toBeLessThanOrEqual(50);
    for (const warning of result.warnings) {
      expect(warning.length).toBeLessThanOrEqual(500);
    }
  });

  it('dedupes by id, ignores reply_id="0" and the post id, and keeps real parents', () => {
    const result = normalizeAt(
      {
        comments: [
          { cid: 'root-1', text: 'Root one', aweme_id: 'post-1', reply_id: '0' },
          { cid: 'root-2', text: 'Root two', aweme_id: 'post-1', reply_id: 'post-1' },
          { cid: 'root-3', text: 'A real reply', aweme_id: 'post-1', reply_id: 'parent-9' },
          { cid: 'root-1', text: 'Duplicate root', aweme_id: 'post-1' },
          {
            cid: 'root-4',
            text: 'Root with previews',
            aweme_id: 'post-1',
            reply_comment: [
              { cid: 'child-1', text: 'Child once', aweme_id: 'post-1' },
              { cid: 'child-1', text: 'Child twice', aweme_id: 'post-1' },
              { cid: 'child-2', text: '   ', aweme_id: 'post-1' },
            ],
          },
        ],
      },
      commentsResponseUrl,
      'https://www.tiktok.com/@mug.maker/video/123456',
    );

    expect(result.comments.map((comment) => comment.externalId)).toEqual([
      'root-1',
      'root-2',
      'root-3',
      'root-4',
      'child-1',
    ]);
    expect(requiredComment(result.comments, 'root-1').parentExternalId).toBeUndefined();
    expect(requiredComment(result.comments, 'root-2').parentExternalId).toBeUndefined();
    expect(requiredComment(result.comments, 'root-3').parentExternalId).toBe('parent-9');
    expect(requiredComment(result.comments, 'child-1')).toMatchObject({
      parentExternalId: 'root-4',
      postExternalId: 'post-1',
      text: 'Child once',
    });
    expect(result.warnings.length).toBeGreaterThan(0);
    expect(result.warnings.length).toBeLessThanOrEqual(50);
  });

  it('returns one warning for an unknown comments shape', () => {
    const result = normalizeAt({ total: 1, has_more: 0 }, commentsResponseUrl);

    expect(result.posts).toEqual([]);
    expect(result.comments).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/comments/);
  });
});
