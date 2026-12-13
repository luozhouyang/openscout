import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  sha256,
  validateCapturedFixtures,
  type CapturedFixtureEntry,
  type FixtureKind,
  type SocialPlatform,
} from '../../tools/social-capture/manifest.ts';
import { loadSocialFixture, loadSocialFixtures } from './social-fixtures.ts';

type FixtureBody = Record<string, unknown>;

const tempDirectories: string[] = [];

async function makeTempRoot(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'social-fixtures-'));
  tempDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(
    tempDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

interface TempFixture {
  name: string;
  kind: FixtureKind;
  body: unknown;
}

/** Writes one valid platform manifest with the supplied fixtures. */
async function writePlatformFixtures(
  root: string,
  platform: SocialPlatform,
  fixtures: readonly TempFixture[],
): Promise<void> {
  const platformDirectory = join(root, platform);
  await mkdir(platformDirectory, { recursive: true });

  const entries: CapturedFixtureEntry[] = [];
  for (const fixture of fixtures) {
    const path = `${fixture.name}.json`;
    const serialized = `${JSON.stringify(fixture.body, null, 2)}\n`;
    await writeFile(join(platformDirectory, path), serialized);
    entries.push({
      name: fixture.name,
      path,
      kind: fixture.kind,
      platform,
      sourceUrl: 'https://www.reddit.com/search',
      capturedAt: '2026-12-12T00:00:00.000Z',
      contentType: 'application/json',
      byteLength: Buffer.byteLength(serialized),
      sha256: sha256(serialized),
      sanitizerVersion: '2',
    });
  }

  await writeFile(
    join(platformDirectory, 'manifest.json'),
    `${JSON.stringify({ version: 1, platform, fixtures: entries }, null, 2)}\n`,
  );
}

/** Committed platforms with a search fixture; adapters replay these in Task B8. */
const COMMITTED_SEARCH_PLATFORMS = [
  'youtube',
  'tiktok',
  'pinterest',
  'x',
  'reddit',
  'instagram',
] as const;

/**
 * Top-level keys each real sanitized search response must expose. These come
 * from the captured response shapes, not from guessed adapter fields, so a
 * truncated or wrongly sanitized fixture fails here first.
 */
const EXPECTED_SEARCH_KEYS: Record<(typeof COMMITTED_SEARCH_PLATFORMS)[number], readonly string[]> =
  {
    youtube: ['responseContext'],
    // `status_code` is an exact `[redacted]` browser marker in the raw capture,
    // so the sanitizer drops it rather than committing the placeholder.
    tiktok: ['data'],
    pinterest: ['resource_response'],
    x: ['data'],
    instagram: ['data'],
    // Reddit search is an HTML partial, not JSON. The fixture wrapper keeps
    // the sanitized fragment and its wire content type together.
    reddit: ['body', 'contentType'],
  };

/** Only sanitizer output, an empty string, or the redacted array sentinel is allowed. */
const SANITIZED_STRING_PATTERN =
  /^(?:https:\/\/example\.invalid\/[a-f0-9]{12}|(?:id|cursor|token|name|text|url|str):[a-f0-9]{12}|(?:youtube|tiktok|pinterest|reddit|instagram|x):(?:post|comment):[a-f0-9]{12}|redacted|\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)$/;

/** Original-looking hostnames, URL schemes and browser markers that must not survive. */
const ORIGINAL_LOOKING_DENY_LIST = [
  '[redacted]',
  'http://',
  'youtube.com',
  'tiktok.com',
  'pinterest.com',
  'x.com',
  'instagram.com',
  'www.',
] as const;

/** Reddit HTML partial fixtures must not keep real hosts or media domains. */
const REDDIT_HTML_DENY_LIST = [
  '[redacted]',
  'http://',
  'www.',
  'reddit.com',
  'redditmedia',
  'thumbs.',
  'preview.redd.it',
] as const;

function collectStringLeaves(value: unknown, into: string[] = []): string[] {
  if (typeof value === 'string') {
    into.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) {
      collectStringLeaves(item, into);
    }
  } else if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) {
      collectStringLeaves(child, into);
    }
  }
  return into;
}

describe('committed social fixtures', () => {
  it('validates every committed manifest and fixture hash', async () => {
    const result = await validateCapturedFixtures();

    expect(result.issues).toEqual([]);
    expect(result.ok).toBe(true);

    const platforms = result.manifests.map((manifest) => manifest.platform);
    for (const platform of COMMITTED_SEARCH_PLATFORMS) {
      expect(platforms).toContain(platform);
    }
  });

  it('loads every committed search fixture with its expected top-level shape', async () => {
    for (const platform of COMMITTED_SEARCH_PLATFORMS) {
      const fixtures = await loadSocialFixtures<FixtureBody>(platform, 'search');

      expect(fixtures.length).toBeGreaterThan(0);
      for (const fixture of fixtures) {
        expect(fixture.entry.platform).toBe(platform);
        expect(fixture.entry.kind).toBe('search');
        expect(fixture.manifest.platform).toBe(platform);

        for (const key of EXPECTED_SEARCH_KEYS[platform]) {
          expect(fixture.body).toHaveProperty(key);
        }
      }
    }
  });

  it('loads one fixture by name with its manifest entry', async () => {
    for (const platform of COMMITTED_SEARCH_PLATFORMS) {
      const fixture = await loadSocialFixture<FixtureBody>(platform, 'search');

      expect(fixture.entry.name).toBe('search');
      expect(fixture.entry.path).toBe('search.json');
      expect(fixture.entry.platform).toBe(platform);
      expect(fixture.manifest.fixtures).toContain(fixture.entry);
    }
  });

  it('contains no original text, URLs or browser redaction markers', async () => {
    const manifests = await validateCapturedFixtures();
    expect(manifests.ok).toBe(true);
    expect(manifests.manifests.length).toBeGreaterThan(0);

    for (const manifest of manifests.manifests) {
      const fixtures = await loadSocialFixtures<unknown>(manifest.platform);
      for (const fixture of fixtures) {
        const serialized = JSON.stringify(fixture.body).toLowerCase();
        const label = `${manifest.platform}/${fixture.entry.path}`;

        for (const denied of ORIGINAL_LOOKING_DENY_LIST) {
          expect(serialized, label).not.toContain(denied);
        }

        if (manifest.platform === 'reddit') {
          const wrapper = fixture.body as { body?: unknown; contentType?: unknown };
          if (wrapper.contentType === 'text/vnd.reddit.partial+html') {
            expect(typeof wrapper.body, label).toBe('string');
            const html = wrapper.body as string;

            for (const denied of REDDIT_HTML_DENY_LIST) {
              expect(serialized, label).not.toContain(denied);
            }

            for (const token of html.match(/t[1235]_[A-Za-z0-9]+/g) ?? []) {
              expect(token, label).toMatch(/^t[1235]_[a-f0-9]{12}$/);
            }
            for (const match of html.matchAll(/\/r\/([^/"'\s]+)/g)) {
              expect(match[1], label).toMatch(/^subreddit_[a-f0-9]{12}$/);
            }

            expect(html, label).toContain('data-testid="search-post-with-content-preview"');
            continue;
          }
        }

        for (const value of collectStringLeaves(fixture.body)) {
          if (value.length === 0) {
            continue;
          }
          expect(value, `${label}: ${value.slice(0, 40)}`).toMatch(SANITIZED_STRING_PATTERN);
        }
      }
    }
  });
});

const EXPECTED_DETAIL_KEYS: Partial<
  Record<SocialPlatform, { detail?: readonly string[]; comments?: readonly string[] }>
> = {
  youtube: {
    detail: ['responseContext', 'videoDetails'],
    comments: ['onResponseReceivedEndpoints'],
  },
  tiktok: { detail: ['itemInfo'], comments: ['comments'] },
  pinterest: { detail: ['resource_response'], comments: ['resource_response'] },
  x: { detail: ['data'], comments: ['data'] },
  reddit: { detail: ['post', 'comments'], comments: ['post', 'comments'] },
  instagram: {
    detail: ['data'],
    comments: ['data'],
  },
};

describe('committed detail and comment fixtures', () => {
  it('loads every detail/comments fixture with its captured top-level shape', async () => {
    const manifests = await validateCapturedFixtures();
    expect(manifests.ok).toBe(true);
    expect(manifests.manifests.length).toBeGreaterThan(0);

    for (const manifest of manifests.manifests) {
      for (const fixture of await loadSocialFixtures<FixtureBody>(manifest.platform)) {
        if (fixture.entry.kind !== 'detail' && fixture.entry.kind !== 'comments') {
          continue;
        }
        const expected = EXPECTED_DETAIL_KEYS[manifest.platform]?.[fixture.entry.kind];
        expect(expected, `${manifest.platform}/${fixture.entry.path}`).toBeDefined();
        for (const key of expected ?? []) {
          expect(fixture.body, `${manifest.platform}/${fixture.entry.path}`).toHaveProperty(key);
        }
      }
    }
  });
});

describe('loadSocialFixtures', () => {
  it('filters a platform by kind', async () => {
    const root = await makeTempRoot();
    await writePlatformFixtures(root, 'reddit', [
      { name: 'search', kind: 'search', body: { items: [1] } },
      { name: 'detail', kind: 'detail', body: { post: {} } },
    ]);

    const search = await loadSocialFixtures<{ items: number[] }>('reddit', 'search', root);
    expect(search.map((fixture) => fixture.entry.name)).toEqual(['search']);
    expect(search[0]?.body.items).toEqual([1]);

    const detail = await loadSocialFixtures('reddit', 'detail', root);
    expect(detail.map((fixture) => fixture.entry.name)).toEqual(['detail']);

    const all = await loadSocialFixtures('reddit', undefined, root);
    expect(all.map((fixture) => fixture.entry.kind)).toEqual(['search', 'detail']);
  });

  it('fails on a stale fixture hash instead of replaying tampered data', async () => {
    const root = await makeTempRoot();
    await writePlatformFixtures(root, 'reddit', [
      { name: 'search', kind: 'search', body: { items: [1] } },
    ]);

    await writeFile(join(root, 'reddit', 'search.json'), '{"items":[2]}\n');

    await expect(loadSocialFixture('reddit', 'search', root)).rejects.toThrow(
      /invalid social fixture manifest/,
    );
    await expect(loadSocialFixtures('reddit', 'search', root)).rejects.toThrow(
      /invalid social fixture manifest/,
    );
  });
});
