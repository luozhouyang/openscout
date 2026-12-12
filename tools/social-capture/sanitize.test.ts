import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { readCapturedManifest, sha256, validateCapturedManifest } from './manifest.ts';
import { sanitizeBody, sanitizeCapture } from './sanitize.ts';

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
  const responses: Array<Record<string, unknown>> = [];

  for (const [index, body] of bodies.entries()) {
    const number = index + 1;
    const file = `${String(number).padStart(4, '0')}.json`;
    const url = `${baseUrl}?page=${number}&utm_source=fixture`;
    const payload = {
      url,
      status: 200,
      contentType: 'application/json; charset=utf-8',
      capturedAt,
      body,
    };
    const serialized = `${JSON.stringify(payload, null, 2)}\n`;
    await writeFile(join(responsesDirectory, file), serialized);
    responses.push({
      file: `responses/${file}`,
      url,
      status: 200,
      contentType: 'application/json; charset=utf-8',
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
      sanitizerVersion: '2',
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
});
