// @vitest-environment node
import { SocialCaptureRecordSchema } from '@product-scout/contracts';
import { describe, expect, it } from 'vitest';

import { loadSocialFixture } from '../../../../tests/setup/social-fixtures.ts';
import { createYoutubeAdapter } from './youtube.ts';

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

function normalize(body: unknown, sourceUrl = 'https://www.youtube.com/youtubei/v1/search') {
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
  it('advertises only the search capability this slice proves', () => {
    expect(adapter.platform).toBe('youtube');
    expect(adapter.version).toBe('1');
    expect(adapter.capabilities).toEqual({ search: true, detail: false, comments: false });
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

  it('matches only the YouTube search endpoint', () => {
    expect(
      adapter.matchesResponse(
        new URL('https://www.youtube.com/youtubei/v1/search?prettyPrint=false'),
      ),
    ).toBe(true);
    expect(adapter.matchesResponse(new URL('https://m.youtube.com/youtubei/v1/search'))).toBe(true);
    expect(
      adapter.matchesResponse(new URL('https://www.youtube.com/results?search_query=mug')),
    ).toBe(false);
    expect(
      adapter.matchesResponse(
        new URL('https://www.youtube.com/youtubei/v1/next?prettyPrint=false'),
      ),
    ).toBe(false);
    expect(adapter.matchesResponse(new URL('https://example.test/youtubei/v1/search'))).toBe(false);
  });
});

describe('YouTube search fixture replay', () => {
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
