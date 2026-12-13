import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { JSDOM } from 'jsdom';
import { afterEach, describe, expect, it } from 'vitest';

import {
  readCapturedManifest,
  SANITIZER_VERSION,
  sha256,
  validateCapturedManifest,
} from './manifest.ts';
import { sanitizeBody, sanitizeCapture, sanitizeRedditPartialHtml } from './sanitize.ts';

const tempDirectories: string[] = [];

async function makeTempDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'social-capture-sanitize-'));
  tempDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(
    tempDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

interface CaptureOverrides {
  platform?: string;
  url?: string;
  capturedAt?: string;
  contentType?: string;
}

async function writeCapture(
  directory: string,
  bodies: readonly unknown[],
  overrides: CaptureOverrides = {},
): Promise<void> {
  const responsesDirectory = join(directory, 'responses');
  await mkdir(responsesDirectory, { recursive: true });

  const platform = overrides.platform ?? 'reddit';
  const baseUrl = overrides.url ?? 'https://www.reddit.com/r/webdev/comments/abc/slug/';
  const capturedAt = overrides.capturedAt ?? '2026-12-12T00:00:00.000Z';
  const contentType = overrides.contentType ?? 'application/json; charset=utf-8';
  const responses: Array<Record<string, unknown>> = [];

  for (const [index, body] of bodies.entries()) {
    const number = index + 1;
    const file = `${String(number).padStart(4, '0')}.json`;
    const url = `${baseUrl}?page=${number}&utm_source=fixture`;
    const payload = {
      url,
      status: 200,
      contentType,
      capturedAt,
      body,
    };
    const serialized = `${JSON.stringify(payload, null, 2)}\n`;
    await writeFile(join(responsesDirectory, file), serialized);
    responses.push({
      file: `responses/${file}`,
      url,
      status: 200,
      contentType,
      bytes: Buffer.byteLength(serialized),
      sha256: sha256(serialized),
    });
  }

  await writeFile(
    join(directory, 'index.json'),
    `${JSON.stringify(
      {
        version: 1,
        platform,
        sourceUrl: `${baseUrl}?page=1`,
        capturedAt,
        responses,
      },
      null,
      2,
    )}\n`,
  );
}

const sampleBody = {
  id: 't3_abc',
  author: 'alice',
  username: 'alice',
  title: 'A very real post title',
  score: 42,
  next: 'cursor-abc',
  media: { url: 'https://cdn.example.com/a.jpg?token=secret', width: 100 },
  comments: [
    { id: 't1_c1', parent_id: 't3_abc', body: 'Nice post', author: 'bob' },
    { id: 't1_c2', parent_id: 't1_c1', body: 'A reply', author: 'bob' },
  ],
};

describe('sanitizeBody', () => {
  it('replaces sensitive strings while preserving shape and cross-references', () => {
    const sanitized = sanitizeBody(sampleBody, 'reddit') as typeof sampleBody;

    expect(sanitized.title).toMatch(/^text:[a-f0-9]{12}$/);
    expect(sanitized.title).not.toBe(sampleBody.title);
    expect(sanitized.author).toBe(sanitized.username);
    expect(sanitized.author).toMatch(/^name:[a-f0-9]{12}$/);
    expect(sanitized.id).toMatch(/^reddit:post:[a-f0-9]{12}$/);
    expect(sanitized.next).toMatch(/^cursor:[a-f0-9]{12}$/);
    expect(sanitized.media.url).toMatch(/^https:\/\/example\.invalid\/[a-f0-9]{12}$/);
    expect(sanitized.score).toBe(42);
    expect(sanitized.media.width).toBe(100);
    expect(sanitized.comments).toHaveLength(2);

    expect(sanitized.comments[0]?.parent_id).toBe(sanitized.id);
    expect(sanitized.comments[1]?.parent_id).toBe(sanitized.comments[0]?.id);
    expect(sanitized.comments[0]?.id).toMatch(/^reddit:comment:[a-f0-9]{12}$/);
    expect(sanitized.comments[0]?.author).toBe(sanitized.comments[1]?.author);
    expect(sanitized.comments[0]?.body).toMatch(/^text:[a-f0-9]{12}$/);

    const serialized = JSON.stringify(sanitized);
    expect(serialized).not.toContain('alice');
    expect(serialized).not.toContain('bob');
    expect(serialized).not.toContain('cdn.example.com');
    expect(serialized).not.toContain('A very real post title');
  });

  it('is deterministic and platform-scoped', () => {
    const first = sanitizeBody(sampleBody, 'reddit');
    const second = sanitizeBody(sampleBody, 'reddit');
    const otherPlatform = sanitizeBody(sampleBody, 'youtube') as typeof sampleBody;

    expect(first).toEqual(second);
    expect(otherPlatform.id).not.toBe((first as typeof sampleBody).id);
  });

  it('keeps number types and array lengths for numeric ids', () => {
    const body = {
      post_id: 9_876_543_210,
      rest_id: 9_876_543_210,
      ids: ['t3_a', 't3_b'],
      author_id: 'author-1',
      video_id: 'video-1',
      media_type: 'video',
      full_name: 'Alice Smith',
      author_fullname: 't2_author',
      author_bio: 'About Alice',
      comment_author: 'Alice Smith',
      description_snippet: 'A snippet',
      email: 'alice@example.com',
      score: 5,
      nested: { comments: [{ id: 12_345, text: 'hello' }] },
    };

    const sanitized = sanitizeBody(body, 'reddit') as typeof body;

    expect(typeof sanitized.post_id).toBe('number');
    expect(sanitized.post_id).not.toBe(body.post_id);
    expect(Number.isInteger(sanitized.post_id)).toBe(true);
    expect(sanitized.rest_id).toBe(sanitized.post_id);
    expect(sanitized.score).toBe(5);
    expect(sanitized.author_id).toMatch(/^id:[a-f0-9]{12}$/);
    expect(sanitized.video_id).toMatch(/^id:[a-f0-9]{12}$/);
    expect(sanitized.media_type).toMatch(/^str:[a-f0-9]{12}$/);
    expect(sanitized.full_name).toMatch(/^name:[a-f0-9]{12}$/);
    expect(sanitized.author_fullname).toMatch(/^id:[a-f0-9]{12}$/);
    expect(sanitized.author_bio).toMatch(/^text:[a-f0-9]{12}$/);
    expect(sanitized.comment_author).toMatch(/^name:[a-f0-9]{12}$/);
    expect(sanitized.description_snippet).toMatch(/^text:[a-f0-9]{12}$/);
    expect(sanitized.email).toMatch(/^name:[a-f0-9]{12}$/);
    expect(sanitized.ids).toHaveLength(2);
    expect(sanitized.ids[0]).toMatch(/^reddit:post:[a-f0-9]{12}$/);
    expect(sanitized.ids[1]).toMatch(/^reddit:post:[a-f0-9]{12}$/);
    expect(sanitized.ids[0]).not.toBe(sanitized.ids[1]);
    expect(typeof sanitized.nested.comments[0]?.id).toBe('number');
    expect(sanitized.nested.comments[0]?.text).toMatch(/^text:/);
  });

  it('canonicalizes Instagram media ids so detail and comments join', () => {
    const body = {
      items: [{ pk: '3920145957228192328', id: '3920145957228192328_69781744051' }],
      comments_media: { id: 'POLARIS_3920145957228192328' },
    };

    const sanitized = sanitizeBody(body, 'instagram') as typeof body;

    expect(sanitized.items[0]?.pk).toMatch(/^id:[a-f0-9]{12}$/);
    expect(sanitized.items[0]?.id).toBe(sanitized.items[0]?.pk);
    expect(sanitized.comments_media.id).toBe(sanitized.items[0]?.pk);
  });

  it('keeps public counters and timestamps replayable', () => {
    const body = {
      viewCount: '1234567',
      like_count: '42',
      commentCount: '7',
      mystery_value: '99',
      created_at: 'Sat Jul 11 00:52:58 +0000 2026',
      createTime: '1781538082',
      publishDate: '2026-07-11T00:52:58.000Z',
      published_time: '1 year ago (edited)',
      rest_id: '1888888888888888888',
    };

    const sanitized = sanitizeBody(body, 'x') as typeof body;

    expect(sanitized.viewCount).toBe(1_234_567);
    expect(sanitized.like_count).toBe(42);
    expect(sanitized.commentCount).toBe(7);
    expect(sanitized.mystery_value).toMatch(/^str:[a-f0-9]{12}$/);
    expect(sanitized.created_at).toBe('2026-07-11T00:52:58.000Z');
    expect(sanitized.createTime).toBe(1_781_538_082);
    expect(sanitized.publishDate).toBe('2026-07-11T00:52:58.000Z');
    expect(sanitized.published_time).toMatch(/^str:[a-f0-9]{12}$/);
    expect(sanitized.rest_id).toMatch(/^id:[a-f0-9]{12}$/);
  });

  it('maps the same raw id to one pseudonym regardless of the id key', () => {
    const body = {
      rest_id: '1888888888888888888',
      id_str: '1888888888888888888',
      nested: { id: '1888888888888888888' },
      post: 't3_abc',
      parent_id: 't3_abc',
      comment: 't1_abc',
    };

    const sanitized = sanitizeBody(body, 'x') as typeof body;

    expect(sanitized.rest_id).toMatch(/^id:[a-f0-9]{12}$/);
    expect(sanitized.rest_id).toBe(sanitized.id_str);
    expect(sanitized.rest_id).toBe(sanitized.nested.id);
    expect(sanitized.post).toMatch(/^x:post:[a-f0-9]{12}$/);
    expect(sanitized.parent_id).toBe(sanitized.post);
    expect(sanitized.comment).toMatch(/^x:comment:[a-f0-9]{12}$/);
  });

  it('replaces unknown-key strings instead of passing them through', () => {
    const body = {
      mystery_field: 'Real human text that must not survive',
      nested: { other: 'https://real.example/path?token=secret' },
    };

    const sanitized = sanitizeBody(body, 'youtube') as typeof body;

    expect(sanitized.mystery_field).toMatch(/^str:[a-f0-9]{12}$/);
    expect(sanitized.nested.other).toMatch(/^https:\/\/example\.invalid\/[a-f0-9]{12}$/);
    expect(JSON.stringify(sanitized)).not.toContain('Real human text');
    expect(JSON.stringify(sanitized)).not.toContain('real.example');
  });

  it('drops exact [redacted] object values and replaces array elements', () => {
    const body = {
      status_code: '[redacted]',
      ratio: '54[redacted]p',
      nested: { api_key: '[redacted]', keep: 'still secret' },
      list: ['[redacted]', 'still secret'],
      empty: '',
    };

    const sanitized = sanitizeBody(body, 'tiktok') as Record<string, unknown>;

    expect(sanitized).not.toHaveProperty('status_code');
    expect(sanitized).not.toHaveProperty('nested.api_key');
    expect(sanitized['nested'] as Record<string, unknown>).not.toHaveProperty('api_key');
    expect(sanitized['list']).toHaveLength(2);
    expect((sanitized['list'] as unknown[])[0]).toBe('redacted');
    expect((sanitized['list'] as unknown[])[1]).toMatch(/^str:[a-f0-9]{12}$/);
    expect(sanitized['ratio']).toMatch(/^str:[a-f0-9]{12}$/);
    expect(sanitized['empty']).toBe('');
    expect(JSON.stringify(sanitized)).not.toContain('[redacted]');
  });

  it('preserves non-string scalars and empty strings', () => {
    const body = {
      type: 'image',
      ok: true,
      width: 640,
      empty: '',
      language: 'en',
      cursor: null,
    };

    const sanitized = sanitizeBody(body, 'reddit') as typeof body;

    expect(sanitized.type).toMatch(/^str:[a-f0-9]{12}$/);
    expect(sanitized.language).toMatch(/^str:[a-f0-9]{12}$/);
    expect(sanitized.ok).toBe(true);
    expect(sanitized.width).toBe(640);
    expect(sanitized.empty).toBe('');
    expect(sanitized.cursor).toBeNull();
  });
});

const redditPartialHtml = (): string => {
  const tracking = {
    action_info: { position: 0, relative_position: 0, type: 'post' },
    post: {
      id: 't3_rawpost',
      nsfw: true,
      spoiler: false,
      title: 'Real title text',
    },
    profile: { id: 't2_rawuser', name: 'real_author' },
    search: {
      safe_search: 'UNAVAILABLE',
      structure_type: 'search',
      snippet: 'Real snippet text',
      snippet_id: 't1_rawcomment',
    },
    subreddit: {
      id: 't5_rawsub',
      name: 'RealSub',
      nsfw: false,
      quarantined: true,
    },
    discovery_unit: {
      id: 'search_posts',
      name: 'posts',
      title: 'Posts',
      type: 'serp_listing',
      items: ['t3_rawpost'],
    },
  };

  return `<faceplate-loader name="SearchResults" loading="eager"></faceplate-loader>
<div data-testid="search-post-with-content-preview">
  <search-telemetry-tracker data-faceplate-tracking-context='${JSON.stringify(tracking)}'>
    <a data-testid="post-title" href="/r/RealSub/comments/rawpost/real_slug/" aria-label="Real title text">Real title text</a>
  </search-telemetry-tracker>
  <a data-testid="post-title-text" id="search-post-title-t3_rawpost" href="/r/RealSub/comments/rawpost/real_slug/">Real <span data-testid="post-title-query">title</span> text</a>
  <div data-testid="search-counter-row">
    <span><faceplate-number number="42628" pretty=""></faceplate-number> votes</span>
    <span>·</span>
    <span><faceplate-number number="1877" pretty=""></faceplate-number> comments</span>
  </div>
  <faceplate-timeago ts="2022-12-22T14:35:34.988Z"><time datetime="2022-12-22T14:35:34.988Z" title="Thursday, December 22, 2022">4y</time></faceplate-timeago>
  <faceplate-img data-testid="search_post_thumbnail" src="https://b.thumbs.redditmedia.com/abc.jpg"></faceplate-img>
</div>
<faceplate-partial loading="lazy" src="/svc/shreddit/search/?q=real+query&type=posts&cursor=secretcursor"></faceplate-partial>`;
};

function parseHtml(html: string): Document {
  return new JSDOM(html, { contentType: 'text/html' }).window.document;
}

describe('sanitizeRedditPartialHtml', () => {
  it('pseudonymizes ids, authors, subreddits, text and media while keeping shape', () => {
    const sanitized = sanitizeRedditPartialHtml(redditPartialHtml(), 'reddit');
    const lowered = sanitized.toLowerCase();

    for (const raw of [
      't3_rawpost',
      't2_rawuser',
      't5_rawsub',
      'real_author',
      'realsub',
      'real title text',
      'real snippet text',
      'real_slug',
      'rawcomment',
      'thumbs.redditmedia.com',
      'real+query',
      'secretcursor',
    ]) {
      expect(lowered).not.toContain(raw);
    }

    expect(sanitized).toMatch(/t3_[a-f0-9]{12}/);
    expect(sanitized).toMatch(/t2_[a-f0-9]{12}/);
    expect(sanitized).toMatch(/t5_[a-f0-9]{12}/);
    expect(sanitized).toMatch(/subreddit_[a-f0-9]{12}/);
    expect(sanitized).toMatch(/name:[a-f0-9]{12}/);
    expect(sanitized).toMatch(/text:[a-f0-9]{12}/);

    const document = parseHtml(sanitized);
    const card = document.querySelector('div[data-testid="search-post-with-content-preview"]');
    expect(card).not.toBeNull();
    if (card === null) {
      return;
    }

    const tracking = JSON.parse(
      card
        .querySelector('search-telemetry-tracker')
        ?.getAttribute('data-faceplate-tracking-context') ?? '{}',
    ) as Record<string, Record<string, unknown>>;

    const postId = tracking['post']?.['id'];
    const subredditName = tracking['subreddit']?.['name'];
    expect(typeof postId).toBe('string');
    expect(postId).toMatch(/^t3_[a-f0-9]{12}$/);
    if (typeof postId !== 'string') {
      return;
    }
    expect(tracking['profile']?.['id']).toMatch(/^t2_[a-f0-9]{12}$/);
    expect(tracking['profile']?.['name']).toMatch(/^name:[a-f0-9]{12}$/);
    expect(tracking['subreddit']?.['id']).toMatch(/^t5_[a-f0-9]{12}$/);
    expect(subredditName).toMatch(/^subreddit_[a-f0-9]{12}$/);
    expect(tracking['post']?.['title']).toMatch(/^text:[a-f0-9]{12}$/);
    expect(tracking['search']?.['snippet']).toMatch(/^text:[a-f0-9]{12}$/);
    expect(tracking['search']?.['snippet_id']).toMatch(/^t1_[a-f0-9]{12}$/);
    expect(tracking['post']?.['nsfw']).toBe(true);
    expect(tracking['post']?.['spoiler']).toBe(false);
    expect(tracking['subreddit']?.['quarantined']).toBe(true);
    expect(tracking['action_info']?.['type']).toBe('post');
    expect(tracking['discovery_unit']?.['id']).toBe('search_posts');
    expect(tracking['discovery_unit']?.['type']).toBe('serp_listing');
    expect(tracking['discovery_unit']?.['items']).toEqual([postId]);

    const titleAnchor = card.querySelector('a[data-testid="post-title"]');
    const href = titleAnchor?.getAttribute('href') ?? '';
    const hrefMatch =
      /^\/r\/(subreddit_[a-f0-9]{12})\/comments\/([a-f0-9]{12})\/post_([a-f0-9]{12})\/$/.exec(href);
    expect(hrefMatch).not.toBeNull();
    expect(hrefMatch?.[1]).toBe(subredditName);
    expect(postId).toBe(`t3_${hrefMatch?.[2]}`);

    expect(
      card.querySelector('[data-testid="search_post_thumbnail"]')?.getAttribute('src'),
    ).toMatch(/^https:\/\/example\.invalid\/[a-f0-9]{12}$/);
    expect(card.querySelector('[data-testid="post-title-text"]')?.getAttribute('id')).toBe(
      `search-post-title-${postId}`,
    );

    const counterNumbers = [...card.querySelectorAll('faceplate-number[number]')].map((element) =>
      element.getAttribute('number'),
    );
    expect(counterNumbers).toEqual(['42628', '1877']);
    expect(card.querySelector('faceplate-timeago')?.getAttribute('ts')).toBe(
      '2022-12-22T14:35:34.988Z',
    );
    expect(card.querySelector('time')?.getAttribute('datetime')).toBe('2022-12-22T14:35:34.988Z');

    const next = document.querySelector('faceplate-partial');
    const nextSrc = next?.getAttribute('src') ?? '';
    const nextUrl = new URL(nextSrc, 'https://www.reddit.com');
    expect(nextUrl.pathname).toBe('/svc/shreddit/search/');
    expect(nextUrl.searchParams.get('type')).toBe('posts');
    expect(nextUrl.searchParams.get('q')).toMatch(/^query:[a-f0-9]{12}$/);
    expect(nextUrl.searchParams.get('cursor')).toMatch(/^cursor:[a-f0-9]{12}$/);
  });

  it('is deterministic and sanitizes shreddit-post attributes', () => {
    const feed = `<shreddit-post id="t3_feed" permalink="/r/RealSub/comments/feed/slug/" post-title="Real title" author="real_author" author-id="t2_author" subreddit-name="RealSub" subreddit-id="t5_sub" score="42" comment-count="7" created-timestamp="2025-01-02T03:04:05.000000+0000" post-type="image" domain="i.redd.it" is-nsfw=""><img data-post-media-primary src="https://i.redd.it/a.jpg"></shreddit-post>`;
    const first = sanitizeRedditPartialHtml(feed, 'reddit');
    const second = sanitizeRedditPartialHtml(feed, 'reddit');

    expect(first).toBe(second);
    expect(first).not.toContain('real_author');
    expect(first).not.toContain('RealSub');
    expect(first).not.toContain('i.redd.it');
    expect(first).not.toContain('t3_feed');
    expect(first).toMatch(/t3_[a-f0-9]{12}/);
    expect(first).toMatch(/t2_[a-f0-9]{12}/);
    expect(first).toMatch(/t5_[a-f0-9]{12}/);

    const element = parseHtml(first).querySelector('shreddit-post');
    expect(element?.getAttribute('score')).toBe('42');
    expect(element?.getAttribute('comment-count')).toBe('7');
    expect(element?.getAttribute('created-timestamp')).toBe('2025-01-02T03:04:05.000000+0000');
    expect(element?.getAttribute('post-type')).toBe('image');
    expect(element?.getAttribute('author')).toMatch(/^name:[a-f0-9]{12}$/);
    expect(element?.querySelector('img')?.getAttribute('src')).toMatch(
      /^https:\/\/example\.invalid\/[a-f0-9]{12}$/,
    );
  });
});
describe('sanitizeCapture', () => {
  it('writes a deterministic fixture and manifest with hashes and a stripped source URL', async () => {
    const root = await makeTempDirectory();
    const captureDirectory = join(root, 'raw');
    const outDir = join(root, 'fixtures');
    await writeCapture(captureDirectory, [sampleBody]);

    const result = await sanitizeCapture({ captureDir: captureDirectory, kind: 'detail', outDir });
    const bytes = await readFile(result.fixturePath);
    const manifest = await readCapturedManifest(result.manifestPath);

    expect(result.entry).toMatchObject({
      name: 'detail',
      path: 'detail.json',
      kind: 'detail',
      platform: 'reddit',
      contentType: 'application/json',
      sanitizerVersion: SANITIZER_VERSION,
    });
    expect(result.entry.sourceUrl).toBe('https://www.reddit.com/r/webdev/comments/abc/slug/');
    expect(result.entry.byteLength).toBe(bytes.byteLength);
    expect(result.entry.sha256).toBe(sha256(bytes));
    expect(manifest.fixtures).toEqual([result.entry]);

    const fixtureBody = JSON.parse(bytes.toString('utf8')) as unknown;
    expect(fixtureBody).toEqual(sanitizeBody(sampleBody, 'reddit'));

    const validation = await validateCapturedManifest(result.manifestPath);
    expect(validation.ok).toBe(true);
  });

  it('accepts an Instagram GraphQL response served as text/javascript', async () => {
    const root = await makeTempDirectory();
    const captureDirectory = join(root, 'raw');
    const outDir = join(root, 'fixtures');
    const body = { data: { xdt_fbsearch__top_serp_graphql: { edges: [] } } };
    await writeCapture(captureDirectory, [body], {
      platform: 'instagram',
      url: 'https://www.instagram.com/api/graphql',
      contentType: 'text/javascript; charset=utf-8',
    });

    const result = await sanitizeCapture({ captureDir: captureDirectory, kind: 'search', outDir });
    const fixtureBody = JSON.parse(await readFile(result.fixturePath, 'utf8')) as unknown;
    const validation = await validateCapturedManifest(result.manifestPath);

    expect(result.entry).toMatchObject({
      platform: 'instagram',
      contentType: 'text/javascript',
      sourceUrl: 'https://www.instagram.com/api/graphql',
    });
    expect(fixtureBody).toEqual(sanitizeBody(body, 'instagram'));
    expect(validation.ok).toBe(true);
  });

  it('rejects text/javascript bodies outside the captured Instagram endpoint', async () => {
    const cases = [
      { platform: 'instagram', url: 'https://www.instagram.com/graphql/query' },
      { platform: 'instagram', url: 'https://www.instagram.com/api/graphql/extra' },
      { platform: 'instagram', url: 'https://www.instagram.com.evil.test/api/graphql' },
      { platform: 'reddit', url: 'https://www.reddit.com/api/graphql' },
      { platform: 'x', url: 'https://x.com/api/graphql' },
    ] as const;

    for (const [index, entry] of cases.entries()) {
      const root = await makeTempDirectory();
      const captureDirectory = join(root, 'raw');
      await writeCapture(captureDirectory, [{ data: {} }], {
        platform: entry.platform,
        url: entry.url,
        contentType: 'text/javascript; charset=utf-8',
      });

      await expect(
        sanitizeCapture({
          captureDir: captureDirectory,
          kind: 'search',
          outDir: join(root, 'fixtures'),
          name: `reject-${index}`,
        }),
      ).rejects.toThrow(/not JSON/);
    }
  });

  it('parses a JSON string body for the captured Instagram endpoint', async () => {
    const root = await makeTempDirectory();
    const captureDirectory = join(root, 'raw');
    const outDir = join(root, 'fixtures');
    const body = { data: { xdt_fbsearch__top_serp_graphql: { edges: [] } } };
    await writeCapture(captureDirectory, [JSON.stringify(body)], {
      platform: 'instagram',
      url: 'https://www.instagram.com/api/graphql',
      contentType: 'text/javascript; charset=utf-8',
    });

    const result = await sanitizeCapture({ captureDir: captureDirectory, kind: 'search', outDir });
    const fixtureBody = JSON.parse(await readFile(result.fixturePath, 'utf8')) as unknown;
    expect(fixtureBody).toEqual(sanitizeBody(body, 'instagram'));
  });

  it('is byte-identical when re-run for the same raw response', async () => {
    const root = await makeTempDirectory();
    const captureDirectory = join(root, 'raw');
    const outDir = join(root, 'fixtures');
    await writeCapture(captureDirectory, [sampleBody]);

    const first = await sanitizeCapture({ captureDir: captureDirectory, kind: 'search', outDir });
    const firstBytes = await readFile(first.fixturePath, 'utf8');
    const firstManifest = await readFile(first.manifestPath, 'utf8');

    const second = await sanitizeCapture({ captureDir: captureDirectory, kind: 'search', outDir });
    expect(await readFile(second.fixturePath, 'utf8')).toBe(firstBytes);
    expect(await readFile(second.manifestPath, 'utf8')).toBe(firstManifest);
  });

  it('accumulates fixtures in kind order without touching the raw directory', async () => {
    const root = await makeTempDirectory();
    const captureDirectory = join(root, 'raw');
    const commentsCapture = join(root, 'raw-comments');
    const outDir = join(root, 'fixtures');
    await writeCapture(captureDirectory, [sampleBody]);
    await writeCapture(commentsCapture, [{ comments: sampleBody.comments }]);

    await sanitizeCapture({ captureDir: commentsCapture, kind: 'comments', outDir });
    const result = await sanitizeCapture({ captureDir: captureDirectory, kind: 'search', outDir });
    const manifest = await readCapturedManifest(result.manifestPath);
    const serializedManifest = await readFile(result.manifestPath, 'utf8');

    expect(manifest.fixtures.map((fixture) => fixture.name)).toEqual(['search', 'comments']);
    expect(serializedManifest).not.toContain('.social-captures');
    expect(serializedManifest).not.toContain(captureDirectory);
  });

  it('requires a selection when the raw capture has several responses', async () => {
    const root = await makeTempDirectory();
    const captureDirectory = join(root, 'raw');
    const outDir = join(root, 'fixtures');
    await writeCapture(captureDirectory, [{ title: 'first' }, { title: 'second' }]);

    await expect(
      sanitizeCapture({ captureDir: captureDirectory, kind: 'search', outDir }),
    ).rejects.toThrow(/choose one with --response/);

    const result = await sanitizeCapture({
      captureDir: captureDirectory,
      kind: 'search',
      outDir,
      response: '0002',
    });
    const body = JSON.parse(await readFile(result.fixturePath, 'utf8')) as unknown;
    expect(body).toEqual(sanitizeBody({ title: 'second' }, 'reddit'));
  });

  it('uses the platform from the raw index and the --name override', async () => {
    const root = await makeTempDirectory();
    const captureDirectory = join(root, 'raw');
    const outDir = join(root, 'fixtures');
    await writeCapture(captureDirectory, [{ id: 'x' }], {
      platform: 'youtube',
      url: 'https://www.youtube.com/results?search_query=keyboard',
    });

    const result = await sanitizeCapture({
      captureDir: captureDirectory,
      kind: 'search',
      name: 'search-keyboards',
      outDir,
    });

    expect(result.entry.platform).toBe('youtube');
    expect(result.entry.path).toBe('search-keyboards.json');
    expect(result.entry.sourceUrl).toBe('https://www.youtube.com/results');
  });

  it('rejects a platform that disagrees with the raw index', async () => {
    const root = await makeTempDirectory();
    const captureDirectory = join(root, 'raw');
    await writeCapture(captureDirectory, [{ id: 'x' }]);

    await expect(
      sanitizeCapture({
        captureDir: captureDirectory,
        kind: 'search',
        platform: 'youtube',
        outDir: join(root, 'fixtures'),
      }),
    ).rejects.toThrow(/does not match raw capture platform/);
  });

  it('writes a Reddit HTML partial wrapper with the partial content type', async () => {
    const root = await makeTempDirectory();
    const captureDirectory = join(root, 'raw');
    const outDir = join(root, 'fixtures');
    const html = redditPartialHtml();
    await writeCapture(captureDirectory, [html], {
      contentType: 'text/vnd.reddit.partial+html; charset=utf-8',
    });

    const result = await sanitizeCapture({ captureDir: captureDirectory, kind: 'search', outDir });
    const bytes = await readFile(result.fixturePath);
    const fixture = JSON.parse(bytes.toString('utf8')) as {
      status?: number;
      contentType?: string;
      capturedAt?: string;
      body?: unknown;
    };

    expect(result.entry).toMatchObject({
      name: 'search',
      path: 'search.json',
      kind: 'search',
      platform: 'reddit',
      contentType: 'text/vnd.reddit.partial+html',
      sanitizerVersion: SANITIZER_VERSION,
    });
    expect(result.entry.byteLength).toBe(bytes.byteLength);
    expect(result.entry.sha256).toBe(sha256(bytes));
    expect(fixture.status).toBe(200);
    expect(fixture.contentType).toBe('text/vnd.reddit.partial+html');
    expect(fixture.capturedAt).toBe('2026-12-12T00:00:00.000Z');
    expect(fixture.body).toBe(sanitizeRedditPartialHtml(html, 'reddit'));
    expect(JSON.stringify(fixture)).not.toContain('RealSub');
    expect(JSON.stringify(fixture)).not.toContain('t3_rawpost');

    const manifest = await readCapturedManifest(result.manifestPath);
    expect(manifest.fixtures).toEqual([result.entry]);
  });

  it('rejects a Reddit partial body that is not HTML text', async () => {
    const root = await makeTempDirectory();
    const captureDirectory = join(root, 'raw');
    await writeCapture(captureDirectory, [{ body: 'not html' }], {
      contentType: 'text/vnd.reddit.partial+html',
    });

    await expect(
      sanitizeCapture({
        captureDir: captureDirectory,
        kind: 'search',
        outDir: join(root, 'fixtures'),
      }),
    ).rejects.toThrow(/not HTML text/);
  });
});
