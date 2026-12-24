// @vitest-environment node
import { SocialCaptureCommentSchema, SocialCaptureRecordSchema } from '@openscout/contracts';
import { describe, expect, it } from 'vitest';

import { loadSocialFixture } from '../../../../../tests/setup/social-fixtures.ts';
import { createYoutubeAdapter } from './page.ts';

const adapter = createYoutubeAdapter();
const pageUrl = new URL('https://www.youtube.com/results?search_query=ceramic+mug');
const capturedAt = '2026-12-12T05:32:18.520Z';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function collectVideoRenderers(body: unknown): Record<string, unknown>[] {
  const renderers: Record<string, unknown>[] = [];
  const pending: unknown[] = [body];

  while (pending.length > 0) {
    const value = pending.pop();
    if (value === null || typeof value !== 'object') {
      continue;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        pending.push(item);
      }
      continue;
    }
    const record = value as Record<string, unknown>;
    if (isRecord(record['videoRenderer'])) {
      renderers.push(record['videoRenderer']);
    }
    for (const key of Object.keys(record)) {
      pending.push(record[key]);
    }
  }

  return renderers;
}

function normalize(
  body: unknown,
  sourceUrl = 'https://www.youtube.com/youtubei/v1/search',
  pageUrlOverride: URL = pageUrl,
) {
  return adapter.normalize({
    url: new URL(sourceUrl),
    body,
    pageUrl: pageUrlOverride,
    capturedAt,
  });
}

async function loadSearchFixture(): Promise<{
  body: unknown;
  capturedAt: string;
  sourceUrl: string;
}> {
  const fixture = await loadSocialFixture('youtube', 'search');
  return {
    body: fixture.body,
    capturedAt: fixture.entry.capturedAt,
    sourceUrl: fixture.entry.sourceUrl,
  };
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function rendererBody(renderer: Record<string, unknown>): unknown {
  return {
    onResponseReceivedCommands: [
      {
        appendContinuationItemsAction: {
          continuationItems: [
            {
              itemSectionRenderer: {
                contents: [{ videoRenderer: renderer }],
              },
            },
          ],
        },
      },
    ],
  };
}

describe('YouTube adapter identity', () => {
  it('advertises search, detail and comments backed by captured fixtures', () => {
    expect(adapter.platform).toBe('youtube');
    expect(adapter.version).toBe('2');
    expect(adapter.capabilities).toEqual({ search: true, detail: true, comments: true });
  });

  it('recognizes YouTube search, detail and unknown pages', () => {
    const cases: readonly [string, 'search' | 'detail' | 'unknown'][] = [
      ['https://www.youtube.com/results?search_query=mug', 'search'],
      ['https://m.youtube.com/results?search_query=mug', 'search'],
      ['https://www.youtube.com/watch?v=abc123', 'detail'],
      ['https://m.youtube.com/watch?v=abc123', 'detail'],
      ['https://www.youtube.com/shorts/abc123', 'detail'],
      ['https://www.youtube.com/@channel', 'unknown'],
      ['https://www.youtube.com/feed/trending', 'unknown'],
      ['https://vimeo.com/results', 'unknown'],
      ['https://www.youtube.com.evil.test/results', 'unknown'],
    ];

    for (const [url, kind] of cases) {
      expect(adapter.matchesPage(new URL(url))).toBe(kind);
    }
  });

  it('builds an encoded search URL', () => {
    expect(adapter.buildSearchUrl('ceramic mug & "tea"')).toBe(
      'https://www.youtube.com/results?search_query=ceramic%20mug%20%26%20%22tea%22',
    );
    expect(adapter.buildSearchUrl('  ')).toBeUndefined();
  });

  it('matches exactly the captured search, player and next endpoints', () => {
    const matched = [
      'https://www.youtube.com/youtubei/v1/search?prettyPrint=false',
      'https://m.youtube.com/youtubei/v1/search/',
      'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
      'https://www.youtube.com/youtubei/v1/player/',
      'https://m.youtube.com/youtubei/v1/next?prettyPrint=false',
      'https://www.youtube.com/youtubei/v1/next/',
    ];
    for (const url of matched) {
      expect(adapter.matchesResponse(new URL(url))).toBe(true);
    }

    const rejected = [
      'https://www.youtube.com/results?search_query=mug',
      'https://www.youtube.com/youtubei/v1/player/extra',
      'https://www.youtube.com/youtubei/v1/next/extra',
      'https://www.youtube.com/youtubei/v1/search/continuation',
      'https://www.youtube.com/youtubei/v1/browse',
      'https://youtube.com.evil.test/youtubei/v1/player',
      'https://notyoutube.com/youtubei/v1/next',
      'https://example.test/youtubei/v1/search',
      'http://www.youtube.com/youtubei/v1/player',
    ];
    for (const url of rejected) {
      expect(adapter.matchesResponse(new URL(url))).toBe(false);
    }
  });
});

describe('YouTube search fixture replay', () => {
  it('accepts embedded ytInitialData on a results page', async () => {
    const fixture = await loadSearchFixture();
    const result = adapter.normalize({
      url: pageUrl,
      pageUrl,
      body: fixture.body,
      capturedAt: fixture.capturedAt,
      source: 'embedded',
    });

    expect(result.warnings).toEqual([]);
    expect(result.posts.length).toBeGreaterThan(0);
    expect(result.comments).toEqual([]);
  });
  it('maps every captured videoRenderer to a schema-valid post', async () => {
    const fixture = await loadSearchFixture();
    const renderers = collectVideoRenderers(fixture.body);
    expect(renderers.length).toBeGreaterThan(0);

    const result = normalize(fixture.body, fixture.sourceUrl);

    expect(result.posts).toHaveLength(renderers.length);
    for (const post of result.posts) {
      expect(SocialCaptureRecordSchema.safeParse(post).success).toBe(true);
    }
    expect(result.comments).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it('produces canonical ids, URLs, titles, authors and provenance', async () => {
    const fixture = await loadSearchFixture();
    const renderers = collectVideoRenderers(fixture.body);
    const firstRenderer = renderers[0];
    if (firstRenderer === undefined) {
      throw new Error('YouTube search fixture has no videoRenderer');
    }

    const result = normalize(fixture.body, fixture.sourceUrl);
    const firstPost = result.posts[0];
    if (firstPost === undefined) {
      throw new Error('YouTube adapter produced no post for the fixture');
    }

    const videoId = firstRenderer['videoId'];
    expect(typeof videoId).toBe('string');
    expect(firstPost).toMatchObject({
      schemaVersion: 1,
      platform: 'youtube',
      externalId: videoId,
      kind: 'video',
      url: `https://www.youtube.com/watch?v=${String(videoId)}`,
      captureId: `social-capture:youtube:${String(videoId)}`,
      provenance: {
        accessMethod: 'user-assisted',
        provider: 'chrome-extension',
        sourceUrl: pageUrl.href,
        capturedAt: fixture.capturedAt,
      },
    });
    expect(firstPost.title).toBeTruthy();
    expect(firstPost.author?.externalId).toBeTruthy();
    expect(firstPost.publishedAt).toBeUndefined();
  });

  it('leaves a deleted title absent instead of inventing one', async () => {
    const fixture = await loadSearchFixture();
    const body = cloneJson(fixture.body);
    const firstRenderer = collectVideoRenderers(body)[0];
    if (firstRenderer === undefined) {
      throw new Error('YouTube search fixture has no videoRenderer');
    }
    const videoId = firstRenderer['videoId'];
    delete firstRenderer['title'];

    const result = normalize(body, fixture.sourceUrl);
    const post = result.posts.find((candidate) => candidate.externalId === videoId);

    expect(post).toBeDefined();
    expect(post?.title).toBeUndefined();
    expect(post === undefined || !('title' in post)).toBe(true);
  });

  it('returns one warning and no records for an unknown response shape', () => {
    const result = normalize({ foo: 1 });

    expect(result.posts).toEqual([]);
    expect(result.comments).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/videoRenderer/);
  });
});

describe('YouTube renderer mapping', () => {
  it('captures the enriched channel fields a videoRenderer exposes', () => {
    const renderer = {
      videoId: 'dQw4w9WgXcQ',
      title: { runs: [{ text: 'A ceramic mug review' }] },
      ownerText: {
        runs: [
          {
            text: '@studio',
            navigationEndpoint: {
              browseEndpoint: { browseId: 'UC-123', canonicalBaseUrl: '/@studio' },
            },
          },
        ],
      },
      channelThumbnailSupportedRenderers: {
        channelThumbnailWithLinkRenderer: {
          thumbnail: {
            thumbnails: [{ url: 'https://yt3.ggpht.com/channel.jpg', width: 68, height: 68 }],
          },
        },
      },
      videoOwnerRenderer: {
        ownerBadges: [
          {
            metadataBadgeRenderer: {
              style: 'BADGE_STYLE_TYPE_VERIFIED',
              icon: { iconType: 'CHECK_CIRCLE_THICK' },
            },
          },
        ],
        subscriberCountText: { simpleText: '25,600 subscribers' },
        description: { simpleText: 'Weekly ceramics tutorials.' },
      },
    };

    const result = normalize(rendererBody(renderer));
    const post = result.posts[0];
    if (post === undefined) {
      throw new Error('YouTube adapter produced no post');
    }

    expect(post.author).toEqual({
      externalId: 'UC-123',
      displayName: '@studio',
      profileUrl: 'https://www.youtube.com/@studio',
      avatarUrl: 'https://yt3.ggpht.com/channel.jpg',
      isVerified: true,
      followerCount: 25_600,
      bio: 'Weekly ceramics tutorials.',
    });
  });

  it('parses compact and grouped subscriber counters, skipping unknown formats', () => {
    const authorFor = (subscriberText: string) => {
      const result = normalize(
        rendererBody({
          videoId: 'video-count',
          ownerText: {
            runs: [
              {
                text: '@studio',
                navigationEndpoint: { browseEndpoint: { browseId: 'UC-count' } },
              },
            ],
          },
          videoOwnerRenderer: { subscriberCountText: { simpleText: subscriberText } },
        }),
      );
      return result.posts[0]?.author;
    };

    expect(authorFor('1.2M subscribers')?.followerCount).toBe(1_200_000);
    expect(authorFor('12,345 subscribers')?.followerCount).toBe(12_345);
    expect(authorFor('1.234 visualizaciones')?.followerCount).toBeUndefined();
  });

  it('maps metrics, duration, author, thumbnail and product links from real field paths', () => {
    const renderer = {
      videoId: 'dQw4w9WgXcQ',
      title: { runs: [{ text: 'A ceramic' }, { text: ' mug review' }] },
      ownerText: {
        runs: [
          {
            text: '@studio',
            navigationEndpoint: {
              browseEndpoint: { browseId: 'UC-123' },
            },
          },
        ],
      },
      publishedTimeText: { simpleText: '3 days ago' },
      viewCountText: { simpleText: '1.2M views' },
      shortViewCountText: { simpleText: '1.2M views' },
      lengthText: { simpleText: '1:02:03' },
      thumbnail: {
        thumbnails: [{ url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg' }],
      },
      detailedMetadataSnippets: [
        {
          snippetText: {
            runs: [{ text: 'Shop https://example.com/mug and https://example.com/plate.' }],
          },
        },
      ],
    };

    const result = normalize(rendererBody(renderer));
    const post = result.posts[0];
    if (post === undefined) {
      throw new Error('YouTube adapter produced no post');
    }

    expect(post.title).toBe('A ceramic mug review');
    expect(post.author).toEqual({ externalId: 'UC-123', displayName: '@studio' });
    expect(post.metrics).toEqual({ viewCount: 1_200_000 });
    expect(post.attributes).toEqual({
      publishedTimeText: '3 days ago',
      lengthText: '1:02:03',
      lengthSeconds: 3723,
    });
    expect(post.media).toEqual([
      { type: 'thumbnail', url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg' },
    ]);
    expect(post.productLinks).toEqual(['https://example.com/mug', 'https://example.com/plate']);
    expect(result.warnings).toEqual([]);
  });

  it.each([
    ['1,234 views', 1234],
    ['1.2M views', 1_200_000],
    ['1.2M', 1_200_000],
    ['No views', 0],
  ])('parses the English view counter %s', (viewText, expected) => {
    const result = normalize(
      rendererBody({
        videoId: 'counter-test',
        title: { runs: [{ text: 'Counter' }] },
        viewCountText: { simpleText: viewText },
      }),
    );

    expect(result.posts[0]?.metrics).toEqual({ viewCount: expected });
  });

  it.each(['1.234 visualizaciones', '1,2 mil visualizações', '1万回視聴'])(
    'does not fabricate a view count from %s',
    (viewText) => {
      const result = normalize(
        rendererBody({
          videoId: 'locale-counter-test',
          title: { runs: [{ text: 'Counter' }] },
          viewCountText: { simpleText: viewText },
        }),
      );

      expect(result.posts).toHaveLength(1);
      expect(result.posts[0]?.metrics).toBeUndefined();
    },
  );

  it('preserves the supplied authState in provenance', () => {
    const result = adapter.normalize({
      url: new URL('https://www.youtube.com/youtubei/v1/search'),
      body: rendererBody({ videoId: 'auth-state' }),
      pageUrl,
      capturedAt,
      authState: 'authenticated',
    });

    expect(result.posts[0]?.provenance).toMatchObject({
      accessMethod: 'user-assisted',
      provider: 'chrome-extension',
      authState: 'authenticated',
    });
  });

  it('falls back to shortViewCountText when viewCountText is unparseable', () => {
    const result = normalize(
      rendererBody({
        videoId: 'short-counter',
        viewCountText: { simpleText: 'text:not-a-count' },
        shortViewCountText: { simpleText: '2.5K views' },
      }),
    );

    expect(result.posts[0]?.metrics).toEqual({ viewCount: 2500 });
  });

  it('drops an invalid renderer with a warning and keeps valid siblings', () => {
    const body = {
      contents: [
        { videoRenderer: { videoId: 'valid-1' } },
        { videoRenderer: { title: { runs: [{ text: 'No id' }] } } },
      ],
    };

    const result = normalize(body);

    expect(result.posts).toHaveLength(1);
    expect(result.posts[0]?.externalId).toBe('valid-1');
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/videoId/);
  });

  it('keeps at most 20 product links', () => {
    const links = Array.from({ length: 25 }, (_, index) => `https://e.co/${index}`);
    const result = normalize(
      rendererBody({
        videoId: 'many-links',
        title: { runs: [{ text: 'Many links' }] },
        detailedMetadataSnippets: [{ snippetText: { runs: [{ text: links.join(' ') }] } }],
      }),
    );

    expect(result.posts[0]?.productLinks).toHaveLength(20);
  });

  it('never throws on a cyclic body', () => {
    const renderer: Record<string, unknown> = {
      videoId: 'cyclic',
      title: { runs: [{ text: 'Cyclic' }] },
    };
    renderer['self'] = renderer;

    expect(() => normalize(rendererBody(renderer))).not.toThrow();
    expect(normalize(rendererBody(renderer)).posts).toHaveLength(1);
  });
});

const PLAYER_URL = 'https://www.youtube.com/youtubei/v1/player';
const NEXT_URL = 'https://www.youtube.com/youtubei/v1/next';

function recordOf(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error(`YouTube fixture has no ${label} object`);
  }
  return value;
}

function arrayOf(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new Error(`YouTube fixture has no ${label} array`);
  }
  return value;
}

function watchUrl(videoId: string): URL {
  const url = new URL('https://www.youtube.com/watch');
  url.searchParams.set('v', videoId);
  return url;
}

describe('YouTube detail fixture replay', () => {
  it('maps the real player response to exactly one schema-valid video', async () => {
    const fixture = await loadSocialFixture('youtube', 'detail');
    const body = recordOf(fixture.body, 'player body');
    const videoDetails = recordOf(body['videoDetails'], 'videoDetails');
    const microformat = recordOf(
      recordOf(body['microformat'], 'microformat')['playerMicroformatRenderer'],
      'playerMicroformatRenderer',
    );
    const externalId = String(videoDetails['videoId']);

    const result = normalize(body, fixture.entry.sourceUrl, watchUrl(externalId));

    expect(result.posts).toHaveLength(1);
    expect(result.comments).toEqual([]);
    expect(result.warnings).toEqual([]);

    const post = result.posts[0];
    if (post === undefined) {
      throw new Error('YouTube adapter produced no detail post');
    }

    expect(SocialCaptureRecordSchema.safeParse(post).success).toBe(true);
    expect(post).toMatchObject({
      schemaVersion: 1,
      platform: 'youtube',
      externalId,
      kind: 'video',
      url: `https://www.youtube.com/watch?v=${externalId}`,
      captureId: `social-capture:youtube:${externalId}`,
      provenance: {
        accessMethod: 'user-assisted',
        provider: 'chrome-extension',
        sourceUrl: watchUrl(externalId).href,
        capturedAt,
      },
    });
    expect(post.title).toBe(videoDetails['title']);
    expect(post.text).toBe(videoDetails['shortDescription']);
    expect(post.publishedAt).toBe(new Date(String(microformat['publishDate'])).toISOString());
    expect(post.metrics).toEqual({
      viewCount: videoDetails['viewCount'],
      likeCount: microformat['likeCount'],
    });
    expect(post.attributes).toEqual({
      lengthSeconds: videoDetails['lengthSeconds'],
      category: microformat['category'],
      keywords: videoDetails['keywords'],
    });

    const thumbnails = arrayOf(
      recordOf(videoDetails['thumbnail'], 'thumbnail')['thumbnails'],
      'thumbnails',
    );
    expect(post.media).toEqual(
      thumbnails.map((thumbnail) => ({ type: 'thumbnail', ...recordOf(thumbnail, 'thumbnail') })),
    );
    // The capture tool redacts channelId/author before sanitization, so the
    // committed detail fixture has no stable channel id to build an author.
    expect(post.author).toBeUndefined();
  });

  it('accepts a date-only publishDate from the player microformat', () => {
    const body = {
      videoDetails: {
        videoId: 'video-date',
        title: 'A date-only upload',
        channelId: 'UC-studio',
      },
      microformat: {
        playerMicroformatRenderer: {
          publishDate: '2026-01-02',
          uploadDate: '2026-01-02',
        },
      },
    };

    const result = normalize(body, PLAYER_URL, watchUrl('video-date'));
    expect(result.posts[0]?.publishedAt).toBe('2026-01-02T00:00:00.000Z');
  });

  it('maps numeric strings, author, publish time, media and description links', () => {
    const body = {
      videoDetails: {
        videoId: 'video-1',
        title: 'A ceramic mug review',
        shortDescription: 'Shop https://example.com/mug and https://example.com/plate.',
        channelId: 'UC-studio',
        author: 'Studio',
        viewCount: '1234',
        lengthSeconds: '3723',
        keywords: ['mug', 'ceramic'],
        thumbnail: {
          thumbnails: [
            { url: 'https://i.ytimg.com/vi/video-1/hqdefault.jpg', width: 480, height: 360 },
          ],
        },
      },
      microformat: {
        playerMicroformatRenderer: {
          title: { simpleText: 'A ceramic mug review' },
          description: {
            simpleText: 'Shop https://example.com/mug and https://example.com/plate.',
          },
          publishDate: '2026-01-02T03:04:05+00:00',
          uploadDate: '2026-01-02T03:04:05+00:00',
          viewCount: '1234',
          likeCount: '42',
          category: 'Education',
          ownerChannelName: 'Studio',
        },
      },
    };

    const result = normalize(body, PLAYER_URL, watchUrl('video-1'));
    const post = result.posts[0];
    if (post === undefined) {
      throw new Error('YouTube adapter produced no detail post');
    }

    expect(result.warnings).toEqual([]);
    expect(post.author).toEqual({ externalId: 'UC-studio', displayName: 'Studio' });
    expect(post.publishedAt).toBe('2026-01-02T03:04:05.000Z');
    expect(post.metrics).toEqual({ viewCount: 1234, likeCount: 42 });
    expect(post.media).toEqual([
      {
        type: 'thumbnail',
        url: 'https://i.ytimg.com/vi/video-1/hqdefault.jpg',
        width: 480,
        height: 360,
      },
    ]);
    expect(post.attributes).toEqual({
      lengthSeconds: 3723,
      category: 'Education',
      keywords: ['mug', 'ceramic'],
    });
    expect(post.productLinks).toEqual(['https://example.com/mug', 'https://example.com/plate']);
  });

  it('emits a player response whose video id matches the watch page', () => {
    const result = normalize(
      { videoDetails: { videoId: 'video-match', title: 'Matching' } },
      PLAYER_URL,
      watchUrl('video-match'),
    );

    expect(result.warnings).toEqual([]);
    expect(result.posts).toHaveLength(1);
    expect(result.posts[0]?.externalId).toBe('video-match');
  });

  it('skips a prefetched player response for a different video', () => {
    const result = normalize(
      {
        videoDetails: {
          videoId: 'video-related',
          title: 'A prefetched related video',
          viewCount: 10,
        },
      },
      PLAYER_URL,
      watchUrl('video-open'),
    );

    expect(result.posts).toEqual([]);
    expect(result.comments).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/video-related/);
    expect(result.warnings[0]).toMatch(/video-open/);
  });

  it('derives the expected video id from a /shorts/<id> page', () => {
    const result = normalize(
      { videoDetails: { videoId: 'short-match', title: 'A short' } },
      PLAYER_URL,
      new URL('https://www.youtube.com/shorts/short-match'),
    );

    expect(result.warnings).toEqual([]);
    expect(result.posts).toHaveLength(1);
    expect(result.posts[0]?.externalId).toBe('short-match');
  });

  it('accepts a player response when the page URL has no video id', () => {
    const result = normalize(
      { videoDetails: { videoId: 'video-any', title: 'Direct URL context' } },
      PLAYER_URL,
      pageUrl,
    );

    expect(result.warnings).toEqual([]);
    expect(result.posts).toHaveLength(1);
    expect(result.posts[0]?.externalId).toBe('video-any');
  });

  it.each([
    ['a non-object body', null],
    ['a body without videoDetails', { foo: 1 }],
    ['videoDetails without a videoId', { videoDetails: { title: 'missing id' } }],
  ])('warns and returns empty for %s', (_label, body) => {
    const result = normalize(body, PLAYER_URL, watchUrl('video-1'));

    expect(result.posts).toEqual([]);
    expect(result.comments).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/videoDetails|videoId|shape|object/);
  });
});

function commentMutations(body: unknown): Record<string, unknown>[] {
  const root = recordOf(body, 'comments body');
  const entityBatchUpdate = recordOf(
    recordOf(root['frameworkUpdates'], 'frameworkUpdates')['entityBatchUpdate'],
    'entityBatchUpdate',
  );
  return arrayOf(entityBatchUpdate['mutations'], 'mutations').map((mutation) =>
    recordOf(mutation, 'mutation'),
  );
}

function commentPayload(mutation: Record<string, unknown>): Record<string, unknown> | undefined {
  const payload = mutation['payload'];
  return isRecord(payload) && isRecord(payload['commentEntityPayload'])
    ? payload['commentEntityPayload']
    : undefined;
}

function fixtureVideoId(body: unknown): string {
  for (const mutation of commentMutations(body)) {
    const payload = mutation['payload'];
    if (!isRecord(payload) || !isRecord(payload['commentSurfaceEntityPayload'])) {
      continue;
    }
    const surface = payload['commentSurfaceEntityPayload'];
    const command = recordOf(surface['publishedTimeCommand'], 'publishedTimeCommand');
    const innertubeCommand = recordOf(command['innertubeCommand'], 'innertubeCommand');
    const watchEndpoint = recordOf(innertubeCommand['watchEndpoint'], 'watchEndpoint');
    if (typeof watchEndpoint['videoId'] === 'string') {
      return watchEndpoint['videoId'];
    }
  }
  throw new Error('YouTube comments fixture has no watchEndpoint videoId');
}

describe('YouTube comments fixture replay', () => {
  it('maps every top-level thread once with its payload, text and metrics', async () => {
    const fixture = await loadSocialFixture('youtube', 'comments');
    const videoId = fixtureVideoId(fixture.body);
    const page = watchUrl(videoId);

    const result = normalize(fixture.body, fixture.entry.sourceUrl, page);

    const expectedIds = commentMutations(fixture.body)
      .map((mutation) => commentPayload(mutation))
      .map((payload) => {
        const properties = payload?.['properties'];
        return isRecord(properties) ? properties['commentId'] : undefined;
      })
      .filter((id): id is string => typeof id === 'string');

    expect(result.posts).toEqual([]);
    expect(result.comments).toHaveLength(20);
    expect(expectedIds).toHaveLength(20);
    expect(result.warnings).toEqual([]);

    for (const comment of result.comments) {
      expect(SocialCaptureCommentSchema.safeParse(comment).success).toBe(true);
      expect(comment.postExternalId).toBe(videoId);
      expect(comment.text.trim().length).toBeGreaterThan(0);
      expect(comment.metrics?.likeCount).toBeTypeOf('number');
      expect(comment.parentExternalId).toBeUndefined();
      expect(comment.captureId).toBe(`social-capture:youtube:comment:${comment.externalId}`);
      expect(comment.provenance).toMatchObject({
        accessMethod: 'user-assisted',
        provider: 'chrome-extension',
        sourceUrl: page.href,
        capturedAt,
      });
      // The fixture only carries relative human text such as "3 months ago".
      expect(comment.publishedAt).toBeUndefined();
    }

    const actualIds = result.comments.map((comment) => comment.externalId);
    expect(new Set(actualIds).size).toBe(actualIds.length);
    expect([...new Set(actualIds)].sort()).toEqual([...new Set(expectedIds)].sort());
  });

  it('leaves the redacted comment author absent', async () => {
    const fixture = await loadSocialFixture('youtube', 'comments');
    const result = normalize(
      fixture.body,
      fixture.entry.sourceUrl,
      watchUrl(fixtureVideoId(fixture.body)),
    );

    expect(result.comments.every((comment) => comment.author === undefined)).toBe(true);
  });

  it('maps a reply child to its enclosing comment and ignores continuation items', () => {
    const body = {
      frameworkUpdates: {
        entityBatchUpdate: {
          mutations: [
            {
              payload: {
                commentEntityPayload: {
                  key: 'parent-key',
                  properties: {
                    commentId: 'comment-parent',
                    content: { content: 'Parent comment' },
                    author: { channelId: 'UC-parent', displayName: 'Parent' },
                    publishedTime: '3 months ago',
                  },
                  toolbar: { likeCountNotliked: '7', likeCountLiked: '8' },
                },
              },
            },
            {
              payload: {
                commentEntityPayload: {
                  key: 'child-key',
                  properties: {
                    commentId: 'comment-child',
                    content: { content: 'Child reply' },
                  },
                  toolbar: { likeCountLiked: '2' },
                },
              },
            },
          ],
        },
      },
      onResponseReceivedEndpoints: [
        {
          reloadContinuationItemsCommand: {
            continuationItems: [
              {
                commentThreadRenderer: {
                  commentViewModel: { commentViewModel: { commentKey: 'parent-key' } },
                  replies: {
                    commentRepliesRenderer: {
                      contents: [
                        {
                          commentThreadRenderer: {
                            commentViewModel: {
                              commentViewModel: { commentKey: 'child-key' },
                            },
                          },
                        },
                        { continuationItemRenderer: { trigger: 'CONTINUATION_TRIGGER' } },
                      ],
                    },
                  },
                },
              },
            ],
          },
        },
      ],
    };

    const result = normalize(body, NEXT_URL, watchUrl('video-1'));

    expect(result.posts).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.comments).toHaveLength(2);

    const parent = result.comments.find((comment) => comment.externalId === 'comment-parent');
    const child = result.comments.find((comment) => comment.externalId === 'comment-child');
    expect(parent).toMatchObject({
      postExternalId: 'video-1',
      text: 'Parent comment',
      author: { externalId: 'UC-parent', displayName: 'Parent' },
      metrics: { likeCount: 7 },
    });
    expect(parent?.parentExternalId).toBeUndefined();
    expect(parent?.publishedAt).toBeUndefined();
    expect(child).toMatchObject({
      postExternalId: 'video-1',
      parentExternalId: 'comment-parent',
      text: 'Child reply',
      metrics: { likeCount: 2 },
    });
  });

  it('warns and returns empty when the page URL has no video id', async () => {
    const fixture = await loadSocialFixture('youtube', 'comments');
    const result = normalize(fixture.body, fixture.entry.sourceUrl, pageUrl);

    expect(result.comments).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/video id|v video/);
  });

  it('warns and returns empty for an unknown next shape', () => {
    const result = normalize({ foo: 1 }, NEXT_URL, watchUrl('video-1'));

    expect(result.comments).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/commentThreadRenderer/);
  });

  it('bounds warnings when many threads have no payload', () => {
    const continuationItems = Array.from({ length: 60 }, (_, index) => ({
      commentThreadRenderer: {
        commentViewModel: { commentViewModel: { commentKey: `missing-${index}` } },
      },
    }));
    const body = {
      frameworkUpdates: {
        entityBatchUpdate: {
          mutations: [
            {
              payload: {
                commentEntityPayload: {
                  key: 'present-key',
                  properties: { commentId: 'present', content: { content: 'Present' } },
                },
              },
            },
          ],
        },
      },
      onResponseReceivedEndpoints: [{ reloadContinuationItemsCommand: { continuationItems } }],
    };

    const result = normalize(body, NEXT_URL, watchUrl('video-1'));

    expect(result.comments).toEqual([]);
    expect(result.warnings.length).toBeGreaterThan(0);
    expect(result.warnings.length).toBeLessThanOrEqual(50);
  });
});

describe('YouTube response dispatch', () => {
  it('returns one clear warning for an endpoint without a branch', () => {
    const result = normalize({}, 'https://www.youtube.com/youtubei/v1/browse');

    expect(result.posts).toEqual([]);
    expect(result.comments).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/no search, detail or comments branch/);
  });
});
