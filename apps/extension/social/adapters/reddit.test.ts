import { SocialCaptureRecordSchema } from '@product-scout/contracts';
import { describe, expect, it } from 'vitest';

import { loadSocialFixture } from '../../../../tests/setup/social-fixtures.ts';
import { createRedditAdapter } from './reddit.ts';

const adapter = createRedditAdapter();
const PAGE_URL = new URL('https://www.reddit.com/search/?q=ceramic+mug&type=posts');
const RESPONSE_URL = new URL(
  'https://www.reddit.com/svc/shreddit/search/?q=ceramic+mug&type=posts',
);
const CAPTURED_AT = '2026-12-13T00:00:00.000Z';
const FIXTURE_CARD_COUNT = 7;
const FIXTURE_THUMBNAIL_COUNT = 5;

interface RedditFixtureBody {
  status?: number;
  contentType: string;
  capturedAt: string;
  body: string;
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
  it('declares the proven search capability and version', () => {
    expect(adapter.platform).toBe('reddit');
    expect(adapter.version).toBe('1');
    expect(adapter.capabilities).toEqual({ search: true, detail: false, comments: false });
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
