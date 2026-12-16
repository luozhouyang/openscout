// @vitest-environment jsdom
import { SocialCaptureCommentSchema, SocialCaptureRecordSchema } from '@product-scout/contracts';
import { describe, expect, it } from 'vitest';

import { loadSocialFixture } from '../../../../../tests/setup/social-fixtures.ts';
import { createRedditAdapter, extractRedditDomSnapshot } from './page.ts';

const adapter = createRedditAdapter();
const PAGE_URL = new URL('https://www.reddit.com/search/?q=ceramic+mug&type=posts');
const DETAIL_PAGE_URL = new URL('https://www.reddit.com/r/Ceramics/comments/c2d14dae75f4/');
const RESPONSE_URL = new URL(
  'https://www.reddit.com/svc/shreddit/search/?q=ceramic+mug&type=posts',
);
const CAPTURED_AT = '2026-12-13T00:00:00.000Z';
const FIXTURE_CARD_COUNT = 7;
const FIXTURE_THUMBNAIL_COUNT = 5;
const FIXTURE_COMMENT_NODE_COUNT = 29;
const FIXTURE_COMMENT_COUNT = 28;

interface RedditFixtureBody {
  status?: number;
  contentType: string;
  capturedAt: string;
  body: string;
}

interface RedditDetailFixtureBody {
  platform: string;
  method: string;
  sourceUrl: string;
  capturedAt: string;
  post: {
    id: string;
    permalink: string;
    title: string;
    author: string;
    timestamp: string;
    score: number;
    commentCount: number;
    subreddit: string;
    postType: string;
    text?: string;
    media?: {
      domain?: string;
      hasPlayer?: boolean;
      type?: string;
      url?: string;
    };
  };
  comments: Array<{
    id: string;
    parentId?: string;
    author?: string;
    timestamp?: string;
    score?: number;
    text?: string;
    depth?: number;
    order?: number;
    permalink?: string;
  }>;
  stats: {
    commentNodes: number;
    withText: number;
    depths?: Record<string, number>;
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`Expected an object, got ${String(value)}`);
  }
  return value as Record<string, unknown>;
}

function readPath(value: unknown, path: readonly string[]): unknown {
  let current: unknown = value;
  for (const key of path) {
    if (typeof current !== 'object' || current === null || Array.isArray(current)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

function normalize(body: unknown) {
  return adapter.normalize({
    url: RESPONSE_URL,
    body,
    pageUrl: PAGE_URL,
    capturedAt: CAPTURED_AT,
  });
}

async function loadFixture(): Promise<RedditFixtureBody> {
  const fixture = await loadSocialFixture<RedditFixtureBody>('reddit', 'search');
  return fixture.body;
}

async function loadDetailFixture(name: 'detail' | 'comments'): Promise<RedditDetailFixtureBody> {
  const fixture = await loadSocialFixture<RedditDetailFixtureBody>('reddit', name);
  return fixture.body;
}

function detailPageUrlFor(postId: string): URL {
  const bare = postId.replace(/^reddit:post:/, '').replace(/^t3_/, '');
  return new URL(`https://www.reddit.com/r/Ceramics/comments/${bare}/`);
}

function normalizeDetail(body: unknown, pageUrl: URL = DETAIL_PAGE_URL) {
  return adapter.normalize({
    url: pageUrl,
    body,
    pageUrl,
    capturedAt: CAPTURED_AT,
    source: 'dom',
  });
}

function parseFixture(fixture: RedditFixtureBody): Document {
  return new DOMParser().parseFromString(fixture.body, 'text/html');
}

function trackingContext(card: Element): Record<string, unknown> {
  for (const tracker of card.querySelectorAll('[data-faceplate-tracking-context]')) {
    const raw = tracker.getAttribute('data-faceplate-tracking-context');
    if (raw === null) {
      continue;
    }
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      const context = parsed as Record<string, unknown>;
      if (readPath(context, ['post', 'id']) !== undefined) {
        return context;
      }
    }
  }
  throw new Error('Fixture card has no tracking context with a post id');
}

function counterNumbers(card: Element): number[] {
  return [
    ...card.querySelectorAll('[data-testid="search-counter-row"] faceplate-number[number]'),
  ].map((element) => Number(element.getAttribute('number')));
}

describe('createRedditAdapter', () => {
  it('declares the proven search, detail and comments capabilities and version', () => {
    expect(adapter.platform).toBe('reddit');
    expect(adapter.version).toBe('2');
    expect(adapter.capabilities).toEqual({ search: true, detail: true, comments: true });
  });

  it('recognizes Reddit search and detail pages only', () => {
    const cases: readonly [string, 'search' | 'detail' | 'unknown'][] = [
      ['https://www.reddit.com/search/?q=mug', 'search'],
      ['https://www.reddit.com/search', 'search'],
      ['https://old.reddit.com/search/?q=mug', 'search'],
      ['https://www.reddit.com/r/Ceramics/comments/abc123/title/', 'detail'],
      ['https://www.reddit.com/r/Ceramics/', 'unknown'],
      ['https://www.reddit.com/', 'unknown'],
      ['https://example.test/search/', 'unknown'],
      ['https://notreddit.com/search/', 'unknown'],
    ];

    for (const [url, kind] of cases) {
      expect(adapter.matchesPage(new URL(url))).toBe(kind);
    }
  });

  it('builds the captured search URL and encodes the query', () => {
    expect(adapter.buildSearchUrl('ceramic mug')).toBe(
      'https://www.reddit.com/search/?q=ceramic%20mug&type=posts',
    );
    expect(adapter.buildSearchUrl('  a&b=c  ')).toBe(
      'https://www.reddit.com/search/?q=a%26b%3Dc&type=posts',
    );
    expect(adapter.buildSearchUrl('   ')).toBeUndefined();
  });

  it('matches only the https search partial path on reddit.com hosts', () => {
    expect(adapter.matchesResponse(RESPONSE_URL)).toBe(true);
    expect(adapter.matchesResponse(new URL('https://www.reddit.com/svc/shreddit/search/'))).toBe(
      true,
    );
    expect(adapter.matchesResponse(new URL('https://reddit.com/svc/shreddit/search/'))).toBe(true);
    expect(adapter.matchesResponse(new URL('https://old.reddit.com/svc/shreddit/search/'))).toBe(
      true,
    );
    expect(adapter.matchesResponse(new URL('https://www.reddit.com/svc/shreddit/search'))).toBe(
      true,
    );

    for (const url of [
      'http://www.reddit.com/svc/shreddit/search/',
      'https://www.reddit.com/svc/shreddit/search/extra',
      'https://www.reddit.com/svc/shreddit/community-more-posts/best/',
      'https://www.reddit.com/search/',
      'https://notreddit.com/svc/shreddit/search/',
      'https://reddit.com.evil.test/svc/shreddit/search/',
      'https://example.test/svc/shreddit/search/',
    ]) {
      expect(adapter.matchesResponse(new URL(url))).toBe(false);
    }
  });
});

describe('Reddit search fixture replay', () => {
  it('maps every captured search card to a schema-valid post', async () => {
    const fixture = await loadFixture();
    const cards = [
      ...parseFixture(fixture).querySelectorAll(
        'div[data-testid="search-post-with-content-preview"]',
      ),
    ];

    expect(fixture.contentType).toBe('text/vnd.reddit.partial+html');
    expect(typeof fixture.body).toBe('string');
    expect(cards).toHaveLength(FIXTURE_CARD_COUNT);

    const result = normalize(fixture);
    expect(result.comments).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.posts).toHaveLength(FIXTURE_CARD_COUNT);

    for (const [index, card] of cards.entries()) {
      const post = result.posts[index];
      expect(post).toBeDefined();
      if (post === undefined) {
        continue;
      }

      expect(SocialCaptureRecordSchema.safeParse(post).success).toBe(true);
      expect(post.platform).toBe('reddit');
      expect(post.kind).toBe('post');

      const context = trackingContext(card);
      const postContext = asRecord(context['post']);
      const profile = asRecord(context['profile']);
      const subreddit = asRecord(context['subreddit']);
      const search = asRecord(context['search']);
      const titleAnchor = card.querySelector('a[data-testid="post-title"]');
      const timestamp = card.querySelector('faceplate-timeago[ts]')?.getAttribute('ts');
      const thumbnail = card
        .querySelector('[data-testid="search_post_thumbnail"]')
        ?.getAttribute('src');
      const [score, commentCount] = counterNumbers(card);

      expect(post.externalId).toBe(postContext['id']);
      expect(post.title).toBe(postContext['title']);
      expect(post.url).toBe(`https://www.reddit.com${titleAnchor?.getAttribute('href') ?? ''}`);
      expect(post.publishedAt).toBe(timestamp);
      expect(post.author).toEqual({
        externalId: profile['id'],
        handle: profile['name'],
      });
      expect(post.metrics).toEqual({ score, commentCount });
      expect(post.attributes).toMatchObject({
        subreddit: subreddit['name'],
        subredditId: subreddit['id'],
        subredditNsfw: subreddit['nsfw'],
        quarantined: subreddit['quarantined'],
        nsfw: postContext['nsfw'],
        spoiler: postContext['spoiler'],
        snippet: search['snippet'],
      });
      expect(post.text).toBeUndefined();
      expect(post.productLinks).toBeUndefined();

      if (thumbnail === null || thumbnail === undefined) {
        expect(post.media).toBeUndefined();
      } else {
        expect(post.media).toEqual([{ type: 'thumbnail', url: thumbnail }]);
      }
    }
  });

  it('covers every explicit field the captured cards expose', async () => {
    const result = normalize(await loadFixture());
    const posts = result.posts;

    expect(posts).toHaveLength(FIXTURE_CARD_COUNT);
    expect(posts.filter((post) => post.externalId.startsWith('t3_'))).toHaveLength(7);
    expect(posts.filter((post) => post.title !== undefined)).toHaveLength(7);
    expect(posts.filter((post) => post.author?.externalId !== undefined)).toHaveLength(7);
    expect(posts.filter((post) => post.author?.handle !== undefined)).toHaveLength(7);
    expect(posts.filter((post) => post.attributes?.['subreddit'] !== undefined)).toHaveLength(7);
    expect(posts.filter((post) => post.attributes?.['subredditId'] !== undefined)).toHaveLength(7);
    expect(posts.filter((post) => post.attributes?.['snippet'] !== undefined)).toHaveLength(7);
    expect(posts.filter((post) => post.attributes?.['nsfw'] === false)).toHaveLength(7);
    expect(posts.filter((post) => post.attributes?.['spoiler'] === false)).toHaveLength(7);
    expect(posts.filter((post) => post.publishedAt !== undefined)).toHaveLength(7);
    expect(posts.filter((post) => typeof post.metrics?.score === 'number')).toHaveLength(7);
    expect(posts.filter((post) => typeof post.metrics?.commentCount === 'number')).toHaveLength(7);
    expect(posts.filter((post) => post.media !== undefined)).toHaveLength(FIXTURE_THUMBNAIL_COUNT);
    expect(posts.filter((post) => post.media?.[0]?.type === 'thumbnail')).toHaveLength(
      FIXTURE_THUMBNAIL_COUNT,
    );
    expect(posts.filter((post) => post.text !== undefined)).toHaveLength(0);
    expect(posts.filter((post) => post.productLinks !== undefined)).toHaveLength(0);
  });

  it('accepts both the response wrapper and a raw HTML string', async () => {
    const fixture = await loadFixture();
    const fromWrapper = normalize(fixture);
    const fromString = normalize(fixture.body);

    expect(fromWrapper.warnings).toEqual([]);
    expect(fromString.warnings).toEqual([]);
    expect(fromString.posts.map((post) => post.externalId)).toEqual(
      fromWrapper.posts.map((post) => post.externalId),
    );
  });
});

describe('Reddit explicit-field rules', () => {
  it('never creates product links or ids from title or snippet text', () => {
    const fakeTitle = 'Buy at https://shop.example/item/42 and t3_fakeid';
    const context = {
      post: { id: 't3_realpost', title: fakeTitle, nsfw: false, spoiler: false },
      profile: { id: 't2_realuser', name: 'alice' },
      subreddit: { id: 't5_realsub', name: 'mugs' },
      search: { snippet: 'Read https://shop.example/other and t3_fakeid' },
    };
    const html = `<div data-testid="search-post-with-content-preview">
      <search-telemetry-tracker data-faceplate-tracking-context='${JSON.stringify(context)}'>
        <a data-testid="post-title" href="/r/mugs/comments/realpost/buy/" aria-label="${fakeTitle}">${fakeTitle}</a>
      </search-telemetry-tracker>
      <div data-testid="search-counter-row">
        <span><faceplate-number number="12"></faceplate-number> votes</span>
        <span>·</span>
        <span><faceplate-number number="3"></faceplate-number> comments</span>
      </div>
    </div>`;

    const result = normalize(html);

    expect(result.warnings).toEqual([]);
    expect(result.posts).toHaveLength(1);
    const post = result.posts[0];
    expect(post?.externalId).toBe('t3_realpost');
    expect(post?.externalId).not.toContain('fakeid');
    expect(post?.title).toBe(fakeTitle);
    expect(post?.productLinks).toBeUndefined();
    expect(post?.attributes?.['snippet']).toContain('https://shop.example/other');
  });

  it('drops a card whose only id-like value appears in text', () => {
    const context = {
      post: { title: 'A post mentioning t3_fakeid and https://shop.example/item' },
      profile: { name: 'alice' },
      subreddit: { name: 'mugs' },
    };
    const html = `<div data-testid="search-post-with-content-preview">
      <search-telemetry-tracker data-faceplate-tracking-context='${JSON.stringify(context)}'>
        <a data-testid="post-title" href="/r/mugs/comments/not-an-id/title/">t3_fakeid</a>
      </search-telemetry-tracker>
    </div>`;

    const result = normalize(html);

    expect(result.posts).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/no explicit post id/);
  });

  it('leaves unexposed optional fields absent', () => {
    const context = { post: { id: 't3_minimal', title: 'Minimal post' } };
    const html = `<div data-testid="search-post-with-content-preview">
      <search-telemetry-tracker data-faceplate-tracking-context='${JSON.stringify(context)}'></search-telemetry-tracker>
    </div>`;

    const result = normalize(html);
    const post = result.posts[0];

    expect(post).toBeDefined();
    expect(post?.externalId).toBe('t3_minimal');
    expect(post?.title).toBe('Minimal post');
    expect(post?.url).toBe('https://www.reddit.com/comments/minimal/');
    expect(post?.author).toBeUndefined();
    expect(post?.publishedAt).toBeUndefined();
    expect(post?.metrics).toBeUndefined();
    expect(post?.media).toBeUndefined();
    expect(post?.attributes).toBeUndefined();
    expect(post?.text).toBeUndefined();
    expect(post?.productLinks).toBeUndefined();
  });
});

describe('Reddit enriched author snapshots', () => {
  it('captures avatar, follower count, verification and join date when present', () => {
    const postId = 'reddit:post:author-rich';
    const result = normalizeDetail(
      {
        post: {
          id: postId,
          title: 'A ceramic mug',
          author: {
            id: 't2_rich',
            name: 'rich_user',
            icon_img: 'https://styles.redditmedia.com/avatar.png',
            follower_count: 123,
            verified: true,
            created_utc: 1_600_000_000,
          },
          timestamp: '2026-12-01T00:00:00.000Z',
          score: 10,
          commentCount: 2,
          subreddit: 'Ceramics',
          permalink: 'https://www.reddit.com/r/Ceramics/comments/author-rich/mug/',
        },
        comments: [],
      },
      detailPageUrlFor(postId),
    );

    expect(result.warnings).toEqual([]);
    expect(result.posts[0]?.author).toEqual({
      externalId: 't2_rich',
      handle: 'rich_user',
      avatarUrl: 'https://styles.redditmedia.com/avatar.png',
      followerCount: 123,
      isVerified: true,
      joinedAt: '2020-09-13T12:26:40.000Z',
    });
  });
});

describe('Reddit subreddit-feed fallback', () => {
  it('maps explicit shreddit-post attributes when no search card exists', () => {
    const html = `<shreddit-post
      id="t3_feed1"
      permalink="/r/mugs/comments/feed1/mug/"
      post-title="A ceramic mug"
      author="alice"
      author-id="t2_a"
      subreddit-name="mugs"
      subreddit-id="t5_s"
      score="42"
      comment-count="7"
      created-timestamp="2025-01-02T03:04:05.000000+0000"
      post-type="image"
      domain="i.redd.it"
      upvote-ratio="0.95"
      is-nsfw=""
    ><img data-post-media-primary src="https://i.redd.it/mug.jpg"></shreddit-post>`;

    const result = normalize(html);

    expect(result.warnings).toEqual([]);
    expect(result.posts).toHaveLength(1);
    const post = result.posts[0];
    expect(post?.externalId).toBe('t3_feed1');
    expect(post?.title).toBe('A ceramic mug');
    expect(post?.url).toBe('https://www.reddit.com/r/mugs/comments/feed1/mug/');
    expect(post?.author).toEqual({ externalId: 't2_a', handle: 'alice' });
    expect(post?.publishedAt).toBe('2025-01-02T03:04:05.000Z');
    expect(post?.metrics).toEqual({ score: 42, commentCount: 7, upvoteRatio: 0.95 });
    expect(post?.media).toEqual([{ type: 'image', url: 'https://i.redd.it/mug.jpg' }]);
    expect(post?.attributes).toMatchObject({
      subreddit: 'mugs',
      subredditId: 't5_s',
      postType: 'image',
      domain: 'i.redd.it',
      nsfw: true,
    });
  });
});

describe('Reddit unknown shapes', () => {
  it('warns and returns no records when the HTML body is missing', () => {
    for (const body of [undefined, null, {}, { body: 42 }, { body: '' }, '   ']) {
      const result = normalize(body);

      expect(result.posts).toEqual([]);
      expect(result.comments).toEqual([]);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toMatch(/Reddit/);
    }
  });

  it('warns when the partial has no search card or shreddit-post', () => {
    const result = normalize('<html><body><main><p>No results</p></main></body></html>');

    expect(result.posts).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/no search cards or shreddit-post/);
  });

  it('warns for an unparsable card shape and skips it', () => {
    const result = normalize('<div data-testid="search-post-with-content-preview"></div>');

    expect(result.posts).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/no explicit post id/);
  });
});

describe('Reddit detail fixture replay', () => {
  it('replays both captured snapshots as one post and the non-empty comment nodes', async () => {
    for (const name of ['detail', 'comments'] as const) {
      const fixture = await loadDetailFixture(name);

      expect(fixture.post.id).toMatch(/^reddit:post:/);
      expect(fixture.comments).toHaveLength(FIXTURE_COMMENT_NODE_COUNT);
      expect(fixture.stats.commentNodes).toBe(FIXTURE_COMMENT_NODE_COUNT);
      expect(fixture.stats.withText).toBe(FIXTURE_COMMENT_COUNT);

      const result = normalizeDetail(fixture);

      expect(result.warnings).toEqual([]);
      expect(result.posts).toHaveLength(1);
      // One fixture comment has an empty body; the wire contract requires text.
      expect(result.comments).toHaveLength(FIXTURE_COMMENT_COUNT);

      const post = result.posts[0];
      expect(post).toBeDefined();
      if (post === undefined) {
        continue;
      }

      expect(SocialCaptureRecordSchema.safeParse(post).success).toBe(true);
      expect(post.platform).toBe('reddit');
      expect(post.kind).toBe('post');
      expect(post.externalId).toBe(fixture.post.id);
      expect(post.title).toBe(fixture.post.title);
      expect(post.url).toBe(DETAIL_PAGE_URL.href);
      expect(post.author).toEqual({ externalId: fixture.post.author });
      expect(post.publishedAt).toBe(fixture.post.timestamp);
      expect(post.metrics).toEqual({
        score: fixture.post.score,
        commentCount: fixture.post.commentCount,
      });
      expect(post.attributes).toEqual({
        subreddit: fixture.post.subreddit,
        postType: fixture.post.postType,
      });
      expect(post.text).toBeUndefined();
      expect(post.media).toEqual([{ type: 'video', url: fixture.post.media?.url }]);

      for (const comment of result.comments) {
        expect(SocialCaptureCommentSchema.safeParse(comment).success).toBe(true);
        expect(comment.platform).toBe('reddit');
        expect(comment.postExternalId).toBe(fixture.post.id);
        expect(comment.text.trim().length).toBeGreaterThan(0);
        expect(comment.text).not.toBe('');
      }
    }
  });

  it('keeps parent ids and derives the captured depth for every comment', async () => {
    const fixture = await loadDetailFixture('comments');
    const result = normalizeDetail(fixture);
    const rawById = new Map(fixture.comments.map((comment) => [comment.id, comment]));
    const byId = new Map(result.comments.map((comment) => [comment.externalId, comment]));

    const emptyIds = new Set(
      fixture.comments
        .filter((comment) => (comment.text ?? '').trim().length === 0)
        .map((c) => c.id),
    );
    const skippedRoots = fixture.comments.filter(
      (comment) => emptyIds.has(comment.id) && comment.parentId === fixture.post.id,
    ).length;

    for (const comment of result.comments) {
      const raw = rawById.get(comment.externalId);
      expect(raw).toBeDefined();
      if (raw === undefined) {
        continue;
      }

      expect(comment.text).toBe(raw.text?.trim());
      expect(comment.publishedAt).toBe(raw.timestamp);
      expect(comment.metrics).toEqual({ score: raw.score });

      const expectedParent = raw.parentId === fixture.post.id ? undefined : raw.parentId;
      expect(comment.parentExternalId).toBe(expectedParent);

      let depth = 0;
      let parent = comment.parentExternalId;
      const chain = new Set<string>();
      while (parent !== undefined) {
        expect(byId.has(parent)).toBe(true);
        expect(chain.has(parent)).toBe(false);
        chain.add(parent);
        parent = byId.get(parent)?.parentExternalId;
        depth += 1;
      }
      expect(depth).toBe(raw.depth);
    }

    const rawRoots = fixture.stats.depths?.['0'] ?? 0;
    expect(
      result.comments.filter((comment) => comment.parentExternalId === undefined),
    ).toHaveLength(rawRoots - skippedRoots);
    expect(
      result.comments.filter((comment) => comment.parentExternalId !== undefined),
    ).toHaveLength(fixture.comments.length - rawRoots);
  });

  it('maps timestamps and scores without inventing missing values', async () => {
    const fixture = await loadDetailFixture('detail');
    const result = normalizeDetail(fixture);
    const rawById = new Map(fixture.comments.map((comment) => [comment.id, comment]));

    for (const comment of result.comments) {
      const raw = rawById.get(comment.externalId);
      expect(comment.publishedAt).toBe(raw?.timestamp);
      expect(comment.metrics).toEqual({ score: raw?.score });
    }

    expect(new Set(result.comments.map((comment) => comment.publishedAt)).size).toBeGreaterThan(20);
    expect(result.comments.filter((comment) => comment.publishedAt === undefined)).toHaveLength(0);
  });
});

describe('Reddit detail snapshot edge cases', () => {
  function snapshot(post: Record<string, unknown>, comments: unknown[] = []) {
    return { post, comments };
  }

  it('keeps a t3_ external id and falls back to the canonical comments URL', () => {
    const body = snapshot(
      {
        id: 't3_canonical',
        title: 'Canonical',
        timestamp: '2026-12-10T13:24:43.587Z',
        score: 3,
        commentCount: 0,
        permalink: 'https://example.invalid/not-reddit',
      },
      [{ id: 't1_one', parentId: 't3_canonical', text: 'root', author: 'alice', score: 1 }],
    );

    const result = adapter.normalize({
      url: PAGE_URL,
      body,
      pageUrl: PAGE_URL,
      capturedAt: CAPTURED_AT,
      source: 'dom',
    });

    expect(result.warnings).toEqual([]);
    expect(result.posts).toHaveLength(1);
    expect(result.posts[0]?.externalId).toBe('t3_canonical');
    expect(result.posts[0]?.url).toBe('https://www.reddit.com/comments/canonical/');
    expect(result.comments).toHaveLength(1);
    expect(result.comments[0]?.parentExternalId).toBeUndefined();
  });

  it('prefers an absolute Reddit permalink over the page fallback', () => {
    const body = snapshot({
      id: 't3_permalink',
      title: 'Permalink',
      permalink: 'https://www.reddit.com/r/Ceramics/comments/xyz123/slug/?sort=top',
    });

    const result = normalizeDetail(body, detailPageUrlFor('t3_permalink'));

    expect(result.posts[0]?.url).toBe('https://www.reddit.com/r/Ceramics/comments/xyz123/slug/');
  });

  it('warns without throwing when the post id is missing', () => {
    const body = snapshot({ id: '', title: 'No id' }, [{ id: 't1_child', text: 'orphan' }]);

    const result = normalizeDetail(body);

    expect(result.posts).toEqual([]);
    expect(result.comments).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/no explicit post id/);
  });

  it('skips comments with empty or deleted text and dedupes ids', () => {
    const body = snapshot({ id: 't3_moderated', title: 'Moderated' }, [
      { id: 't1_empty', parentId: 't3_moderated', text: '', author: 'alice', score: 1 },
      { id: 't1_blank', parentId: 't3_moderated', text: '   ' },
      { id: 't1_deleted', parentId: 't3_moderated', text: '[deleted]' },
      { id: 't1_removed', parentId: 't3_moderated', text: '[removed]' },
      { id: 't1_media_only', parentId: 't3_moderated' },
      { id: 't1_ok', parentId: 't3_moderated', text: ' kept ', author: 'bob', score: -2 },
      { id: 't1_ok', parentId: 't1_other', text: 'duplicate id' },
    ]);

    const result = normalizeDetail(body, detailPageUrlFor('t3_moderated'));

    expect(result.warnings).toEqual([]);
    expect(result.comments).toHaveLength(1);
    expect(result.comments[0]).toEqual(
      expect.objectContaining({
        externalId: 't1_ok',
        postExternalId: 't3_moderated',
        text: 'kept',
        author: { externalId: 'bob' },
        metrics: { score: -2 },
      }),
    );
    expect(result.comments[0]?.parentExternalId).toBeUndefined();
  });

  it('warns without throwing on a malformed snapshot shape', () => {
    const bodies: unknown[] = [
      { post: {}, comments: [] },
      { post: { id: {} }, comments: [] },
      { post: null, comments: [] },
      { post: { id: 't3_x' }, comments: 'not-an-array' },
    ];

    for (const body of bodies) {
      expect(() => normalizeDetail(body)).not.toThrow();
      const result = normalizeDetail(body);
      expect(result.posts).toEqual([]);
      expect(result.warnings.length).toBeGreaterThan(0);
    }
  });
});

describe('Reddit detail snapshot page identity', () => {
  function snapshot(post: Record<string, unknown>, comments: unknown[] = []) {
    return { post, comments };
  }

  it('emits a snapshot whose post id matches the page post id', () => {
    const cases: readonly [string, string][] = [
      ['t3_match', 'match'],
      ['reddit:post:match', 'match'],
      ['t3_match', 't3_match'],
    ];

    for (const [postId, pageId] of cases) {
      const body = snapshot({ id: postId, title: 'Matching post' }, [
        { id: 't1_root', parentId: postId, text: 'root' },
      ]);

      const result = normalizeDetail(body, detailPageUrlFor(pageId));

      expect(result.warnings).toEqual([]);
      expect(result.posts).toHaveLength(1);
      expect(result.posts[0]?.externalId).toBe(postId);
      expect(result.comments).toHaveLength(1);
      expect(result.comments[0]?.parentExternalId).toBeUndefined();
    }
  });

  it('matches canonical short /comments/<id>/ page URLs', () => {
    const body = snapshot({ id: 't3_shortpath', title: 'Short path' });

    const result = adapter.normalize({
      url: new URL('https://www.reddit.com/comments/shortpath/'),
      body,
      pageUrl: new URL('https://www.reddit.com/comments/shortpath/'),
      capturedAt: CAPTURED_AT,
      source: 'dom',
    });

    expect(result.warnings).toEqual([]);
    expect(result.posts).toHaveLength(1);
    expect(result.posts[0]?.externalId).toBe('t3_shortpath');
  });

  it('skips a stale snapshot whose post id differs from the page post id', () => {
    const body = snapshot({ id: 't3_stale', title: 'Stale post' }, [
      { id: 't1_stale', parentId: 't3_stale', text: 'stale comment' },
    ]);

    for (const pageUrl of [
      detailPageUrlFor('current'),
      new URL('https://www.reddit.com/comments/current/'),
    ]) {
      const result = normalizeDetail(body, pageUrl);

      expect(result.posts).toEqual([]);
      expect(result.comments).toEqual([]);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toMatch(/does not match page post/);
    }
  });

  it('keeps current behavior when the page URL has no post id', () => {
    const body = snapshot({ id: 't3_unchecked', title: 'Unchecked' });

    const result = normalizeDetail(body, new URL('https://www.reddit.com/r/Ceramics/'));

    expect(result.warnings).toEqual([]);
    expect(result.posts).toHaveLength(1);
    expect(result.posts[0]?.externalId).toBe('t3_unchecked');
  });

  it('leaves search HTML normalization unchanged', () => {
    const html = `<div data-testid="search-post-with-content-preview">
      <search-telemetry-tracker data-faceplate-tracking-context='${JSON.stringify({
        post: { id: 't3_search', title: 'Search result' },
        profile: { id: 't2_alice', name: 'alice' },
      })}'></search-telemetry-tracker>
    </div>`;

    const result = adapter.normalize({
      url: RESPONSE_URL,
      body: html,
      pageUrl: detailPageUrlFor('different-post'),
      capturedAt: CAPTURED_AT,
      source: 'network',
    });

    expect(result.warnings).toEqual([]);
    expect(result.posts).toHaveLength(1);
    expect(result.posts[0]?.externalId).toBe('t3_search');
  });
});

describe('extractRedditDomSnapshot', () => {
  const html = `<html><body>
    <shreddit-post
      id="t3_dompost"
      permalink="/r/Ceramics/comments/dompost/slug/"
      post-title="A t3_fakeid title that must not become the id"
      author="alice"
      score="42"
      comment-count="3"
      created-timestamp="2026-12-10T13:24:43.587Z"
      subreddit-prefixed-name="r/Ceramics"
      post-type="image"
      domain="i.redd.it"
      content-href="https://i.redd.it/dompost.jpg"
    >
      <img data-post-media-primary src="https://i.redd.it/dompost.jpg">
    </shreddit-post>
    <shreddit-comment
      thing-id="t1_root"
      parent-id="t3_dompost"
      author="bob"
      score="7"
      depth="0"
      created-timestamp="2026-12-10T13:30:00.000Z"
      permalink="/r/Ceramics/comments/dompost/slug/comment/root/"
    >
      <div slot="comment">Root text mentions t1_textonly</div>
    </shreddit-comment>
    <shreddit-comment
      comment-id="t1_child"
      parent-id="t1_root"
      author="carol"
      score="-2"
      depth="1"
      created-timestamp="2026-12-10T13:40:00.000Z"
    >
      <div id="t1_child-post-rtjson-content">Child text</div>
    </shreddit-comment>
    <shreddit-comment id="t1_para" parent-id="t1_root" author="dave" score="1" depth="1">
      <p>Paragraph text</p>
    </shreddit-comment>
    <shreddit-comment id="t1_empty" parent-id="t1_root" author="eve">
      <div slot="comment">   </div>
    </shreddit-comment>
    <shreddit-comment author="mallory">
      <div slot="comment">No id attribute mentions t1_inferred</div>
    </shreddit-comment>
  </body></html>`;

  function extract(): Record<string, unknown> {
    const document = new DOMParser().parseFromString(html, 'text/html');
    return asRecord(extractRedditDomSnapshot(document, DETAIL_PAGE_URL));
  }

  it('reads the post and comment fields from structured attributes only', () => {
    const snapshot = extract();
    const post = asRecord(snapshot['post']);
    const comments = snapshot['comments'] as Record<string, unknown>[];

    expect(post['id']).toBe('t3_dompost');
    expect(post['id']).not.toContain('fakeid');
    expect(post['permalink']).toBe('https://www.reddit.com/r/Ceramics/comments/dompost/slug/');
    expect(post['title']).toBe('A t3_fakeid title that must not become the id');
    expect(post['author']).toBe('alice');
    expect(post['score']).toBe(42);
    expect(post['commentCount']).toBe(3);
    expect(post['timestamp']).toBe('2026-12-10T13:24:43.587Z');
    expect(post['subreddit']).toBe('Ceramics');
    expect(post['postType']).toBe('image');
    expect(post['domain']).toBe('i.redd.it');
    expect(post['contentHref']).toBe('https://i.redd.it/dompost.jpg');
    expect(post['media']).toEqual({
      domain: 'i.redd.it',
      hasPlayer: false,
      type: 'image',
      url: 'https://i.redd.it/dompost.jpg',
    });

    expect(comments.map((comment) => comment['id'])).toEqual(['t1_root', 't1_child', 't1_para']);
    expect(comments.map((comment) => comment['text'])).toEqual([
      'Root text mentions t1_textonly',
      'Child text',
      'Paragraph text',
    ]);
    expect(comments.map((comment) => comment['parentId'])).toEqual([
      't3_dompost',
      't1_root',
      't1_root',
    ]);
    expect(comments.map((comment) => comment['depth'])).toEqual([0, 1, 1]);
    expect(comments.map((comment) => comment['order'])).toEqual([0, 1, 2]);
    expect(comments[0]?.['score']).toBe(7);
    expect(comments[1]?.['score']).toBe(-2);
    expect(comments[0]?.['timestamp']).toBe('2026-12-10T13:30:00.000Z');
    expect(comments[0]?.['permalink']).toBe(
      'https://www.reddit.com/r/Ceramics/comments/dompost/slug/comment/root/',
    );
  });

  it('never infers an id from visible text', () => {
    const snapshot = extract();
    const comments = snapshot['comments'] as Record<string, unknown>[];
    const ids = comments.map((comment) => comment['id']);

    expect(ids).not.toContain('t1_textonly');
    expect(ids).not.toContain('t1_inferred');
    expect(asRecord(snapshot['post'])['id']).toBe('t3_dompost');
  });

  it('normalizes its own extract into post and comments', () => {
    const result = normalizeDetail(extract(), detailPageUrlFor('t3_dompost'));

    expect(result.warnings).toEqual([]);
    expect(result.posts).toHaveLength(1);
    expect(result.comments).toHaveLength(3);
    expect(result.posts[0]?.url).toBe('https://www.reddit.com/r/Ceramics/comments/dompost/slug/');
    expect(result.comments[0]?.parentExternalId).toBeUndefined();
    expect(result.comments[1]?.parentExternalId).toBe('t1_root');
    expect(result.comments[2]?.parentExternalId).toBe('t1_root');
  });

  it('returns undefined without a shreddit-post and never throws on a hostile document', () => {
    const empty = new DOMParser().parseFromString('<html><body></body></html>', 'text/html');
    expect(extractRedditDomSnapshot(empty, DETAIL_PAGE_URL)).toBeUndefined();

    const hostile = {
      querySelector: () => {
        throw new Error('detached document');
      },
    } as unknown as Document;
    expect(extractRedditDomSnapshot(hostile, DETAIL_PAGE_URL)).toBeUndefined();
  });
});
