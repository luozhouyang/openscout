// @vitest-environment node

import { SocialCaptureCommentSchema, SocialCaptureRecordSchema } from '@product-scout/contracts';
import { describe, expect, it } from 'vitest';

import { loadSocialFixture } from '../../../../tests/setup/social-fixtures.ts';
import { createInstagramAdapter } from './instagram.ts';

const adapter = createInstagramAdapter();
const PAGE_URL = new URL('https://www.instagram.com/explore/search/keyword/?q=ceramic+mug');
const RESPONSE_URL = new URL('https://www.instagram.com/api/graphql');
const FIXTURE_POST_COUNT = 24;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error(`Expected an object, got ${String(value)}`);
  }
  return value;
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

function collectMediaItems(body: unknown): Record<string, unknown>[] {
  const edges = readPath(body, ['data', 'xdt_fbsearch__top_serp_graphql', 'edges']);
  if (!Array.isArray(edges)) {
    return [];
  }

  const items: Record<string, unknown>[] = [];
  for (const edge of edges) {
    const node = isRecord(edge) ? edge['node'] : undefined;
    if (!isRecord(node) || !Array.isArray(node['items'])) {
      continue;
    }
    for (const item of node['items']) {
      if (isRecord(item)) {
        items.push(item);
      }
    }
  }
  return items;
}

function firstDetailItem(body: unknown): Record<string, unknown> {
  const items = readPath(body, ['data', 'xdt_api__v1__media__shortcode__web_info', 'items']);
  if (!Array.isArray(items)) {
    throw new Error('Detail fixture has no items array');
  }
  return asRecord(items[0]);
}

function commentNodes(body: unknown): Record<string, unknown>[] {
  const edges = readPath(body, ['data', 'comments_media', 'comments_connection', 'edges']);
  if (!Array.isArray(edges)) {
    return [];
  }
  return edges.map((edge) => asRecord(asRecord(edge)['node']));
}

function replyNodes(body: unknown): Record<string, unknown>[] {
  const edges = readPath(body, ['data', 'fetch__XIGComment', 'child_comments_connection', 'edges']);
  if (!Array.isArray(edges)) {
    return [];
  }
  return edges.map((edge) => asRecord(asRecord(edge)['node']));
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function required<T>(value: T | undefined, label: string): T {
  if (value === undefined) {
    throw new Error(`Fixture is missing ${label}`);
  }
  return value;
}

async function loadFixture(name: string): Promise<{
  body: unknown;
  capturedAt: string;
  sourceUrl: string;
}> {
  const fixture = await loadSocialFixture('instagram', name);
  return {
    body: fixture.body,
    capturedAt: fixture.entry.capturedAt,
    sourceUrl: fixture.entry.sourceUrl,
  };
}

function loadSearchFixture() {
  return loadFixture('search');
}

function normalizeWith(
  target: ReturnType<typeof createInstagramAdapter>,
  body: unknown,
  sourceUrl = RESPONSE_URL.href,
  pageUrl = PAGE_URL,
) {
  return target.normalize({
    url: new URL(sourceUrl),
    body,
    pageUrl,
    capturedAt: '2026-12-13T04:54:45.342Z',
  });
}

function normalize(body: unknown, sourceUrl = RESPONSE_URL.href, pageUrl = PAGE_URL) {
  return normalizeWith(adapter, body, sourceUrl, pageUrl);
}

describe('createInstagramAdapter', () => {
  it('declares the proven search, detail and comments capabilities', () => {
    expect(adapter.platform).toBe('instagram');
    expect(adapter.version).toBe('2');
    expect(adapter.capabilities).toEqual({ search: true, detail: true, comments: true });
  });

  it('recognizes keyword search, post and reel pages only', () => {
    const cases: readonly [string, 'search' | 'detail' | 'unknown'][] = [
      ['https://www.instagram.com/explore/search/keyword/', 'search'],
      ['https://www.instagram.com/explore/search/keyword/?q=mug', 'search'],
      ['https://www.instagram.com/explore/search/keyword', 'search'],
      ['https://m.instagram.com/explore/search/keyword/', 'search'],
      ['https://www.instagram.com/p/ABC123/', 'detail'],
      ['https://www.instagram.com/p/ABC123', 'detail'],
      ['https://www.instagram.com/p/ABC123/?hl=en', 'detail'],
      ['https://www.instagram.com/reel/XYZ789/', 'detail'],
      ['https://m.instagram.com/reel/XYZ789', 'detail'],
      ['https://www.instagram.com/explore/tags/ceramicmug/', 'unknown'],
      ['https://www.instagram.com/p/ABC123/extra/', 'unknown'],
      ['https://www.instagram.com/reels/audio/123/', 'unknown'],
      ['https://www.instagram.com/', 'unknown'],
      ['https://example.test/p/ABC123/', 'unknown'],
      ['https://www.instagram.com.evil.test/p/ABC123/', 'unknown'],
      ['https://notinstagram.com/p/ABC123/', 'unknown'],
    ];

    for (const [url, kind] of cases) {
      expect(adapter.matchesPage(new URL(url)), url).toBe(kind);
    }
  });

  it('builds the encoded keyword search URL and rejects empty queries', () => {
    expect(adapter.buildSearchUrl('ceramic mug')).toBe(
      'https://www.instagram.com/explore/search/keyword/?q=ceramic+mug',
    );
    expect(adapter.buildSearchUrl('  a&b=c  ')).toBe(
      'https://www.instagram.com/explore/search/keyword/?q=a%26b%3Dc',
    );
    expect(adapter.buildSearchUrl('')).toBeUndefined();
    expect(adapter.buildSearchUrl('   ')).toBeUndefined();
  });

  it('matches only the captured /api/graphql endpoint', () => {
    for (const url of [
      'https://www.instagram.com/api/graphql',
      'https://www.instagram.com/api/graphql/',
      'https://m.instagram.com/api/graphql?query=abc',
      'https://instagram.com/api/graphql/',
    ]) {
      expect(adapter.matchesResponse(new URL(url)), url).toBe(true);
    }

    for (const url of [
      'https://www.instagram.com/graphql/query',
      'https://www.instagram.com/graphql/query/',
      'https://www.instagram.com/api/graphql/extra',
      'https://www.instagram.com/api/graphql//',
      'https://www.instagram.com/api/v1/fbsearch/web/top_serp/',
      'https://example.test/api/graphql',
      'http://www.instagram.com/api/graphql',
      'https://www.instagram.com.evil.test/api/graphql',
      'https://notinstagram.com/api/graphql',
    ]) {
      expect(adapter.matchesResponse(new URL(url)), url).toBe(false);
    }
  });
});

describe('Instagram search fixture replay', () => {
  it('maps all 24 captured media items to schema-valid posts without warnings', async () => {
    const fixture = await loadSearchFixture();
    const items = collectMediaItems(fixture.body);

    expect(items).toHaveLength(FIXTURE_POST_COUNT);

    const result = normalize(fixture.body, fixture.sourceUrl);

    expect(result.warnings).toEqual([]);
    expect(result.comments).toEqual([]);
    expect(result.posts).toHaveLength(FIXTURE_POST_COUNT);

    for (const [index, post] of result.posts.entries()) {
      expect(SocialCaptureRecordSchema.safeParse(post).success).toBe(true);
      expect(post.platform).toBe('instagram');
      expect(post.externalId).toBe(String(items[index]?.['pk']));
      expect(post.url).toMatch(/^https:\/\/www\.instagram\.com\/p\/.+\/$/);
    }
  });

  it('maps the first post ids, URL, text, author, time, metrics and image', async () => {
    const fixture = await loadSearchFixture();
    const firstItem = required(collectMediaItems(fixture.body)[0], 'first media item');

    const result = normalize(fixture.body, fixture.sourceUrl);
    const first = required(result.posts[0], 'first post');

    const user = asRecord(firstItem['user']);
    const caption = asRecord(firstItem['caption']);
    const takenAt = required(firstItem['taken_at'], 'taken_at');

    expect(first).toMatchObject({
      schemaVersion: 1,
      platform: 'instagram',
      externalId: String(firstItem['pk']),
      kind: 'image',
      url: `https://www.instagram.com/p/${String(firstItem['code'])}/`,
      text: caption['text'],
      author: {
        externalId: String(user['pk']),
        handle: user['username'],
        displayName: user['full_name'],
      },
      publishedAt: new Date(Number(takenAt) * 1000).toISOString(),
      metrics: {
        likeCount: firstItem['like_count'],
        commentCount: firstItem['comment_count'],
      },
      attributes: { mediaType: 1 },
      provenance: {
        accessMethod: 'user-assisted',
        provider: 'chrome-extension',
        sourceUrl: PAGE_URL.href,
        capturedAt: fixture.capturedAt,
      },
    });
    expect(first.metrics).not.toHaveProperty('viewCount');

    const candidates = asRecord(firstItem['image_versions2'])['candidates'];
    expect(Array.isArray(candidates)).toBe(true);
    const largest = (candidates as Record<string, unknown>[]).reduce((best, candidate) =>
      Number(candidate['width']) * Number(candidate['height']) >
      Number(best['width']) * Number(best['height'])
        ? candidate
        : best,
    );
    expect(first.media).toEqual([
      {
        type: 'image',
        url: largest['url'],
        width: largest['width'],
        height: largest['height'],
      },
    ]);
  });

  it('captures the enriched profile fields the user object exposes', async () => {
    const fixture = await loadSearchFixture();
    const body = cloneJson(fixture.body);
    const item = required(collectMediaItems(body)[0], 'first media item');
    item['user'] = {
      pk: 'user-42',
      username: 'mug.maker',
      full_name: 'Mug Maker',
      profile_pic_url: 'https://cdn.example.com/avatar.jpg',
      hd_profile_pic_url_info: { url: 'https://cdn.example.com/avatar-hd.jpg' },
      biography: 'Hand-thrown stoneware and speckled glazes',
      follower_count: 12_000,
      following_count: 340,
      media_count: 210,
      is_verified: true,
    };

    const result = normalize(body, fixture.sourceUrl);
    const post = result.posts.find((candidate) => candidate.externalId === String(item['pk']));

    expect(post?.author).toEqual({
      externalId: 'user-42',
      handle: 'mug.maker',
      displayName: 'Mug Maker',
      avatarUrl: 'https://cdn.example.com/avatar-hd.jpg',
      bio: 'Hand-thrown stoneware and speckled glazes',
      followerCount: 12_000,
      followingCount: 340,
      postCount: 210,
      isVerified: true,
    });
  });

  it('maps a video item to kind video with a video media entry', async () => {
    const fixture = await loadSearchFixture();
    const items = collectMediaItems(fixture.body);
    const videoIndex = items.findIndex((item) => item['media_type'] === 2);

    expect(videoIndex).toBeGreaterThanOrEqual(0);

    const result = normalize(fixture.body, fixture.sourceUrl);
    const post = required(result.posts[videoIndex], 'video post');
    const item = required(items[videoIndex], 'video item');
    const versions = item['video_versions'];

    expect(post.kind).toBe('video');
    expect(Array.isArray(versions)).toBe(true);
    const firstVersion = asRecord((versions as unknown[])[0]);

    expect(post.media).toEqual([
      {
        type: 'video',
        url: firstVersion['url'],
        width: firstVersion['width'],
        height: firstVersion['height'],
      },
    ]);
  });

  it('maps a carousel item to kind image with one media entry per child', async () => {
    const fixture = await loadSearchFixture();
    const items = collectMediaItems(fixture.body);
    const carouselIndex = items.findIndex((item) => item['media_type'] === 8);

    expect(carouselIndex).toBeGreaterThanOrEqual(0);

    const result = normalize(fixture.body, fixture.sourceUrl);
    const post = required(result.posts[carouselIndex], 'carousel post');
    const item = required(items[carouselIndex], 'carousel item');
    const children = item['carousel_media'];

    expect(Array.isArray(children)).toBe(true);
    const childList = children as Record<string, unknown>[];

    expect(post.kind).toBe('image');
    expect(post.attributes).toEqual({
      mediaType: 8,
      carouselMediaCount: item['carousel_media_count'],
    });
    expect(post.media).toHaveLength(childList.length);
    expect(post.media?.length).toBeGreaterThan(1);
    expect(post.media?.map((media) => media.type)).toEqual(
      childList.map((child) => (child['media_type'] === 2 ? 'video' : 'image')),
    );
  });

  it('ignores account and header units silently, even with media-like items', () => {
    const mediaLikeItem = {
      pk: 'id:account-post',
      code: 'code123',
      media_type: 1,
      image_versions2: {
        candidates: [{ url: 'https://example.invalid/account', width: 1, height: 1 }],
      },
    };

    const result = normalize({
      data: {
        xdt_fbsearch__top_serp_graphql: {
          edges: [
            {
              node: {
                __typename: 'XDTTopSerpAccountsHCMUnit',
                items: [mediaLikeItem],
              },
            },
            {
              node: {
                __typename: 'XDTTopSerpHeaderUnit',
                items: [mediaLikeItem],
              },
            },
            { node: { __typename: 'str:hashed', items: [{ username: 'mug' }] } },
          ],
        },
      },
    });

    expect(result.posts).toEqual([]);
    expect(result.comments).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it('maps items under the literal live media-grid typename', async () => {
    const fixture = await loadSearchFixture();
    const item = cloneJson(required(collectMediaItems(fixture.body)[0], 'first media item'));

    const result = normalize({
      data: {
        xdt_fbsearch__top_serp_graphql: {
          edges: [
            {
              node: {
                __typename: 'XDTTopSerpMediaGridUnit',
                items: [item],
              },
            },
          ],
        },
      },
    });

    expect(result.warnings).toEqual([]);
    expect(result.posts).toHaveLength(1);
    expect(result.posts[0]?.externalId).toBe(String(item['pk']));
    expect(result.posts[0]?.url).toBe(`https://www.instagram.com/p/${String(item['code'])}/`);
  });

  it('warns once for a malformed media-grid unit', () => {
    for (const node of [
      { __typename: 'XDTTopSerpMediaGridUnit' },
      { __typename: 'XDTTopSerpMediaGridUnit', items: 'not-an-array' },
      { __typename: 'XDTTopSerpMediaGridUnit', items: null },
    ]) {
      const result = normalize({
        data: { xdt_fbsearch__top_serp_graphql: { edges: [{ node }] } },
      });

      expect(result.posts).toEqual([]);
      expect(result.comments).toEqual([]);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toMatch(/media grid unit at edge 0/);
    }
  });

  it('warns once for an edge without a node object', () => {
    for (const edge of [null, {}, { node: 'not-an-object' }]) {
      const result = normalize({
        data: { xdt_fbsearch__top_serp_graphql: { edges: [edge] } },
      });

      expect(result.posts).toEqual([]);
      expect(result.comments).toEqual([]);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toMatch(/edge 0 has no node/);
    }
  });

  it('drops invalid items with warnings and keeps valid siblings', async () => {
    const fixture = await loadSearchFixture();
    const body = cloneJson(fixture.body);
    const items = collectMediaItems(body);
    const firstItem = required(items[0], 'first media item');
    const secondItem = required(items[1], 'second media item');

    firstItem['code'] = '../escape';
    delete secondItem['pk'];
    delete secondItem['id'];

    const result = normalize(body, fixture.sourceUrl);

    expect(result.posts).toHaveLength(FIXTURE_POST_COUNT - 2);
    expect(result.warnings).toHaveLength(2);
    expect(result.warnings[0]).toMatch(/no usable code/);
    expect(result.warnings[1]).toMatch(/no usable post id/);
  });

  it('rejects dot-segment codes and overlong identifiers', async () => {
    const fixture = await loadSearchFixture();
    const body = cloneJson(fixture.body);
    const items = collectMediaItems(body);

    required(items[0], 'first media item')['code'] = '..';
    required(items[1], 'second media item')['code'] = '.';
    const overlong = required(items[2], 'third media item');
    overlong['pk'] = 'p'.repeat(301);
    overlong['id'] = 'i'.repeat(301);

    const result = normalize(body, fixture.sourceUrl);

    expect(result.posts).toHaveLength(FIXTURE_POST_COUNT - 3);
    expect(result.warnings).toHaveLength(3);
    expect(result.warnings[0]).toMatch(/no usable code/);
    expect(result.warnings[1]).toMatch(/no usable code/);
    expect(result.warnings[2]).toMatch(/no usable post id/);
  });

  it('omits media URLs longer than the 2048-character cap', async () => {
    const fixture = await loadSearchFixture();
    const body = cloneJson(fixture.body);
    const firstItem = required(collectMediaItems(body)[0], 'first media item');

    firstItem['image_versions2'] = {
      candidates: [
        {
          url: `https://example.invalid/${'a'.repeat(2100)}`,
          width: 100,
          height: 100,
        },
      ],
    };
    delete firstItem['video_versions'];

    const result = normalize(body, fixture.sourceUrl);

    expect(result.posts).toHaveLength(FIXTURE_POST_COUNT);
    expect(required(result.posts[0], 'first post').media).toBeUndefined();
  });

  it('stops nested carousel recursion at the depth cap', async () => {
    const fixture = await loadSearchFixture();
    const body = cloneJson(fixture.body);
    const item = required(collectMediaItems(body)[0], 'first media item');

    // Media exists only at the third nesting level. With MAX_CAROUSEL_DEPTH = 2
    // the adapter must stop before it; an always-true depth check would reach it.
    item['media_type'] = 8;
    delete item['image_versions2'];
    delete item['video_versions'];

    const firstLevel: Record<string, unknown> = { media_type: 8, carousel_media: [] as unknown[] };
    const secondLevel: Record<string, unknown> = {
      media_type: 8,
      carousel_media: [] as unknown[],
    };
    const thirdLevel = {
      media_type: 1,
      image_versions2: {
        candidates: [{ url: 'https://example.invalid/level-3', width: 1, height: 1 }],
      },
    };

    (secondLevel['carousel_media'] as unknown[]).push(thirdLevel);
    (firstLevel['carousel_media'] as unknown[]).push(secondLevel);
    item['carousel_media'] = [firstLevel];
    item['carousel_media_count'] = 1;

    const result = normalize(body, fixture.sourceUrl);
    const post = required(result.posts[0], 'first post');

    expect(post.media).toBeUndefined();
  });

  it('falls back to the id and omits a missing author', async () => {
    const fixture = await loadSearchFixture();
    const body = cloneJson(fixture.body);
    const firstItem = required(collectMediaItems(body)[0], 'first media item');

    const fallbackId = String(firstItem['id']);
    delete firstItem['pk'];
    delete firstItem['user'];

    const result = normalize(body, fixture.sourceUrl);
    const first = required(result.posts[0], 'first post');

    expect(first.externalId).toBe(fallbackId);
    expect(first.author).toBeUndefined();
  });

  it('keeps zero counters and drops negative, fractional and string counters', async () => {
    const fixture = await loadSearchFixture();
    const body = cloneJson(fixture.body);
    const firstItem = required(collectMediaItems(body)[0], 'first media item');

    firstItem['like_count'] = 0;
    firstItem['comment_count'] = 0;
    firstItem['view_count'] = 0;
    const zeroed = normalize(body, fixture.sourceUrl);
    expect(required(zeroed.posts[0], 'zeroed post').metrics).toEqual({
      likeCount: 0,
      commentCount: 0,
      viewCount: 0,
    });

    firstItem['like_count'] = -1;
    firstItem['comment_count'] = 1.5;
    firstItem['view_count'] = '10';
    const dropped = normalize(body, fixture.sourceUrl);
    expect(required(dropped.posts[0], 'dropped post').metrics).toBeUndefined();
  });

  it('rejects invalid and out-of-range taken_at values without dropping the post', async () => {
    const fixture = await loadSearchFixture();
    const body = cloneJson(fixture.body);
    const items = collectMediaItems(body);

    required(items[0], 'first media item')['taken_at'] = 0;
    required(items[1], 'second media item')['taken_at'] = 1.5;
    required(items[2], 'third media item')['taken_at'] = 4102444800;

    const result = normalize(body, fixture.sourceUrl);

    expect(result.posts).toHaveLength(FIXTURE_POST_COUNT);
    expect(result.posts[0]?.publishedAt).toBeUndefined();
    expect(result.posts[1]?.publishedAt).toBeUndefined();
    expect(result.posts[2]?.publishedAt).toBeUndefined();
  });

  it('drops relative and non-http media URLs instead of inventing one', async () => {
    const fixture = await loadSearchFixture();
    const body = cloneJson(fixture.body);
    const firstItem = required(collectMediaItems(body)[0], 'first media item');

    firstItem['image_versions2'] = {
      candidates: [
        { url: 'data:image/png;base64,AAAA', width: 100, height: 100 },
        { url: '/media/mug.jpg', width: 200, height: 200 },
      ],
    };
    delete firstItem['video_versions'];

    const result = normalize(body, fixture.sourceUrl);

    expect(required(result.posts[0], 'first post').media).toBeUndefined();
  });

  it('bounds carousel media to 20 entries', async () => {
    const fixture = await loadSearchFixture();
    const body = cloneJson(fixture.body);
    const items = collectMediaItems(body);
    const carouselIndex = items.findIndex((item) => item['media_type'] === 8);
    const carousel = required(items[carouselIndex], 'carousel item');

    carousel['carousel_media'] = Array.from({ length: 25 }, (_, index) => ({
      media_type: 1,
      image_versions2: {
        candidates: [{ url: `https://example.invalid/carousel-${index}`, width: 100, height: 100 }],
      },
    }));
    carousel['carousel_media_count'] = 25;

    const result = normalize(body, fixture.sourceUrl);
    const post = required(result.posts[carouselIndex], 'carousel post');

    expect(post.media).toHaveLength(20);
    expect(post.media?.every((media) => media.type === 'image')).toBe(true);
  });

  it('returns one warning and no records for an unknown GraphQL operation', () => {
    for (const body of [
      null,
      {},
      { data: {} },
      { data: { some_other_operation: {} } },
      { edges: [] },
    ]) {
      const result = normalize(body);

      expect(result.posts).toEqual([]);
      expect(result.comments).toEqual([]);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toMatch(/recognized|unknown/);
    }
  });

  it('returns a search-shape warning for a malformed search envelope', () => {
    for (const body of [
      { data: { xdt_fbsearch__top_serp_graphql: {} } },
      { data: { xdt_fbsearch__top_serp_graphql: { edges: 'not-an-array' } } },
    ]) {
      const result = normalize(body);

      expect(result.posts).toEqual([]);
      expect(result.comments).toEqual([]);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toMatch(/xdt_fbsearch__top_serp_graphql\.edges/);
    }
  });
});

describe('Instagram detail fixture replay', () => {
  it('maps the captured detail item to a schema-valid video post', async () => {
    const fixture = await loadFixture('detail');
    const item = firstDetailItem(fixture.body);
    const user = asRecord(item['user']);
    const caption = asRecord(item['caption']);
    const takenAt = required(item['taken_at'], 'detail taken_at');
    const firstVideo = asRecord((item['video_versions'] as unknown[])[0]);

    const result = normalize(fixture.body, fixture.sourceUrl);
    const post = required(result.posts[0], 'detail post');

    expect(result.comments).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.posts).toHaveLength(1);
    expect(SocialCaptureRecordSchema.safeParse(post).success).toBe(true);
    expect(post).toMatchObject({
      schemaVersion: 1,
      platform: 'instagram',
      externalId: String(item['pk']),
      kind: 'video',
      url: `https://www.instagram.com/p/${String(item['code'])}/`,
      text: caption['text'],
      author: {
        externalId: String(user['id']),
        handle: user['username'],
        displayName: user['full_name'],
      },
      publishedAt: new Date(Number(takenAt) * 1000).toISOString(),
      metrics: {
        likeCount: item['like_count'],
        commentCount: item['comment_count'],
      },
      attributes: {
        mediaType: item['media_type'],
        productType: item['product_type'],
      },
    });
    expect(post.metrics).not.toHaveProperty('viewCount');
    expect(post.media).toEqual([
      {
        type: 'video',
        url: firstVideo['url'],
        width: firstVideo['width'],
        height: firstVideo['height'],
      },
    ]);
  });

  it('maps detail carousel children with the first candidate and rendition', async () => {
    const fixture = await loadFixture('detail');
    const body = cloneJson(fixture.body);
    const item = firstDetailItem(body);

    item['media_type'] = 8;
    item['carousel_media'] = [
      {
        media_type: 1,
        image_versions2: {
          candidates: [
            { url: 'https://example.invalid/first-image', width: 10, height: 10 },
            { url: 'https://example.invalid/larger-image', width: 99, height: 99 },
          ],
        },
      },
      {
        media_type: 2,
        image_versions2: {
          candidates: [{ url: 'https://example.invalid/video-cover', width: 5, height: 5 }],
        },
        video_versions: [
          { url: 'https://example.invalid/first-video', width: 11, height: 12 },
          { url: 'https://example.invalid/larger-video', width: 100, height: 100 },
        ],
      },
    ];
    item['carousel_media_count'] = 2;

    const result = normalize(body, fixture.sourceUrl);
    const post = required(result.posts[0], 'detail carousel post');

    expect(post.kind).toBe('image');
    expect(post.media).toEqual([
      { type: 'image', url: 'https://example.invalid/first-image', width: 10, height: 10 },
      { type: 'video', url: 'https://example.invalid/first-video', width: 11, height: 12 },
    ]);
  });

  it('maps play_count to viewCount when view_count is absent', async () => {
    const fixture = await loadFixture('detail');
    const body = cloneJson(fixture.body);
    const item = firstDetailItem(body);

    item['view_count'] = null;
    item['play_count'] = 4321;

    const result = normalize(body, fixture.sourceUrl);
    const post = required(result.posts[0], 'detail post');

    expect(post.metrics).toEqual({
      likeCount: item['like_count'],
      commentCount: item['comment_count'],
      viewCount: 4321,
    });
  });

  it('extracts unique absolute product links from the detail caption', async () => {
    const fixture = await loadFixture('detail');
    const body = cloneJson(fixture.body);
    const item = firstDetailItem(body);
    asRecord(item['caption'])['text'] =
      'Shop https://example.com/mug, then https://example.com/mug and https://example.org/plate. Ignore ftp://example.org/file';

    const result = normalize(body, fixture.sourceUrl);
    const post = required(result.posts[0], 'detail post');

    expect(post.productLinks).toEqual(['https://example.com/mug', 'https://example.org/plate']);
  });

  it('rejects an unsafe detail shortcode', async () => {
    const fixture = await loadFixture('detail');
    const body = cloneJson(fixture.body);
    firstDetailItem(body)['code'] = '..';

    const result = normalize(body, fixture.sourceUrl);

    expect(result.posts).toEqual([]);
    expect(result.comments).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/no usable code/);
  });

  it('skips a detail item whose code differs from a /p/ or /reel/ page', async () => {
    const fixture = await loadFixture('detail');
    const item = firstDetailItem(fixture.body);
    const code = String(item['code']);

    for (const path of ['/p/other-code/', '/reel/other-code/']) {
      const result = normalize(
        fixture.body,
        fixture.sourceUrl,
        new URL(`https://www.instagram.com${path}`),
      );

      expect(result.posts).toEqual([]);
      expect(result.comments).toEqual([]);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toMatch(/code .* page/);
    }

    for (const path of [`/p/${code}/`, `/reel/${code}/`]) {
      const result = normalize(
        fixture.body,
        fixture.sourceUrl,
        new URL(`https://www.instagram.com${path}`),
      );

      expect(result.warnings).toEqual([]);
      expect(result.posts).toHaveLength(1);
      expect(result.posts[0]?.url).toBe(`https://www.instagram.com/p/${code}/`);
    }

    // A page without a shortcode keeps the captured detail item.
    const noCode = normalize(
      fixture.body,
      fixture.sourceUrl,
      new URL('https://www.instagram.com/explore/tags/ceramicmug/'),
    );
    expect(noCode.warnings).toEqual([]);
    expect(noCode.posts).toHaveLength(1);
  });
  it('warns for a malformed detail envelope', () => {
    for (const body of [
      { data: { xdt_api__v1__media__shortcode__web_info: {} } },
      { data: { xdt_api__v1__media__shortcode__web_info: { items: 'not-an-array' } } },
    ]) {
      const result = normalize(body);

      expect(result.posts).toEqual([]);
      expect(result.comments).toEqual([]);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toMatch(/xdt_api__v1__media__shortcode__web_info\.items/);
    }
  });
});

describe('Instagram comments fixture replay', () => {
  it('maps all 10 top-level comments with authors, times, metrics and post id', async () => {
    const fixture = await loadFixture('comments');
    const media = asRecord(readPath(fixture.body, ['data', 'comments_media']));
    const detail = await loadFixture('detail');
    const detailItems = readPath(detail.body, [
      'data',
      'xdt_api__v1__media__shortcode__web_info',
      'items',
    ]);
    const detailItem = asRecord(Array.isArray(detailItems) ? detailItems[0] : undefined);
    const nodes = commentNodes(fixture.body);
    const result = normalize(fixture.body, fixture.sourceUrl);

    expect(nodes).toHaveLength(10);
    expect(result.posts).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.comments).toHaveLength(10);

    for (const [index, comment] of result.comments.entries()) {
      const node = required(nodes[index], `comment node ${index}`);
      const user = asRecord(node['user']);

      expect(SocialCaptureCommentSchema.safeParse(comment).success).toBe(true);
      expect(comment.platform).toBe('instagram');
      expect(comment.postExternalId).toBe(String(media['id']));
      // The detail record uses the media pk; comments must join that same id.
      expect(comment.postExternalId).toBe(String(detailItem['pk']));
      expect(comment.externalId).toBe(String(node['id']));
      expect(comment.text).toBe(node['text']);
      expect(comment.author).toEqual({
        externalId: String(user['pk']),
        handle: user['username'],
        avatarUrl: user['profile_pic_url'],
        isVerified: user['is_verified'],
      });
      expect(comment.publishedAt).toBe(new Date(Number(node['created_at']) * 1000).toISOString());
      expect(comment.metrics).toEqual({ likeCount: node['comment_like_count'] });
      expect(comment).not.toHaveProperty('parentExternalId');
    }
  });

  it('warns for malformed comments envelopes', () => {
    for (const body of [
      { data: { comments_media: {} } },
      { data: { comments_media: { id: 'id:media-1' } } },
      { data: { comments_media: { id: 'id:media-1', comments_connection: {} } } },
    ]) {
      const result = normalize(body);

      expect(result.posts).toEqual([]);
      expect(result.comments).toEqual([]);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toMatch(/comments_media/);
    }
  });
});

describe('Instagram reply comments fixtures', () => {
  it('replays the one-child replies response without inventing a post id', async () => {
    const fixture = await loadFixture('comments-replies-primary');
    const nodes = replyNodes(fixture.body);
    const result = normalizeWith(createInstagramAdapter(), fixture.body, fixture.sourceUrl);

    expect(nodes).toHaveLength(1);
    expect(result.posts).toEqual([]);
    expect(result.comments).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/provable post id|media_id/);
  });

  it('replays the five-child replies response without inventing a post id', async () => {
    const fixture = await loadFixture('comments-replies');
    const nodes = replyNodes(fixture.body);
    const result = normalizeWith(createInstagramAdapter(), fixture.body, fixture.sourceUrl);

    expect(nodes).toHaveLength(5);
    expect(result.posts).toEqual([]);
    expect(result.comments).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/provable post id|media_id/);
  });

  it('joins replies to the post after the comments page populated the cache', async () => {
    // The captured reply parent is not on the first comments page, so point
    // each reply fixture at a comment id the comments fixture actually returned.
    const correlated = createInstagramAdapter();
    const commentsFixture = await loadFixture('comments');
    const commentsResult = normalizeWith(
      correlated,
      commentsFixture.body,
      commentsFixture.sourceUrl,
    );

    expect(commentsResult.warnings).toEqual([]);
    expect(commentsResult.comments).toHaveLength(10);

    const cachedParent = String(
      required(commentNodes(commentsFixture.body)[0], 'cached parent')['id'],
    );
    const expectedPostId = required(commentsResult.comments[0], 'cached comment').postExternalId;

    for (const [name, expectedCount] of [
      ['comments-replies-primary', 1],
      ['comments-replies', 5],
    ] as const) {
      const fixture = await loadFixture(name);
      const body = cloneJson(fixture.body);
      const fetch = asRecord(readPath(body, ['data', 'fetch__XIGComment']));
      fetch['id'] = cachedParent;

      const children = replyNodes(body);
      for (const child of children) {
        child['parent_comment_id'] = cachedParent;
      }

      const result = normalizeWith(correlated, body, fixture.sourceUrl);

      expect(result.posts).toEqual([]);
      expect(result.warnings).toEqual([]);
      expect(result.comments).toHaveLength(expectedCount);
      for (const [index, comment] of result.comments.entries()) {
        const child = required(children[index], `reply child ${index}`);
        expect(SocialCaptureCommentSchema.safeParse(comment).success).toBe(true);
        expect(comment.postExternalId).toBe(expectedPostId);
        expect(comment.externalId).toBe(String(child['id']));
        expect(comment.parentExternalId).toBe(cachedParent);
      }
    }
  });

  it('emits reply comments when the response carries a provable media id', async () => {
    for (const mediaIdKey of ['media_id', 'mediaId']) {
      const fixture = await loadFixture('comments-replies-primary');
      const body = cloneJson(fixture.body);
      const fetch = asRecord(readPath(body, ['data', 'fetch__XIGComment']));
      const node = required(replyNodes(body)[0], 'reply node');
      fetch[mediaIdKey] = 'id:provable-media';

      const result = normalize(body, fixture.sourceUrl);
      const comment = required(result.comments[0], 'reply comment');

      expect(result.warnings).toEqual([]);
      expect(result.posts).toEqual([]);
      expect(result.comments).toHaveLength(1);
      expect(SocialCaptureCommentSchema.safeParse(comment).success).toBe(true);
      expect(comment.postExternalId).toBe('id:provable-media');
      expect(comment.externalId).toBe(String(node['id']));
      expect(comment.parentExternalId).toBe(String(node['parent_comment_id']));
    }
  });

  it('warns when a provable media id exists but the reply edges are malformed', () => {
    const result = normalize({
      data: { fetch__XIGComment: { id: 'id:parent', media_id: 'id:media-1' } },
    });

    expect(result.comments).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/child_comments_connection\.edges/);
  });
});
