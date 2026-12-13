import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  findRepoRoot,
  loadCapturedFixture,
  loadCapturedFixtures,
  sha256,
  validateCapturedFixtures,
  validateCapturedManifest,
  type CapturedFixtureEntry,
  type CapturedFixtureManifest,
} from './manifest.ts';

const tempDirectories: string[] = [];

async function makeTempDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'social-capture-manifest-'));
  tempDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(
    tempDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

interface WrittenFixture {
  root: string;
  platformDirectory: string;
  fixturePath: string;
  manifestPath: string;
  entry: CapturedFixtureEntry;
  manifest: CapturedFixtureManifest;
}

async function writeFixture(
  root: string,
  options: {
    platform?: 'reddit' | 'youtube' | 'instagram';
    name?: string;
    body?: unknown;
    serialize?: (body: unknown) => string;
    entryOverrides?: Partial<CapturedFixtureEntry>;
    fixtures?: (entry: CapturedFixtureEntry, serialized: string) => unknown[];
  } = {},
): Promise<WrittenFixture> {
  const platform = options.platform ?? 'reddit';
  const name = options.name ?? 'search';
  const body = options.body ?? { id: 'reddit:post:abc', title: 'text:abc' };
  const serialized = (
    options.serialize ?? ((value: unknown) => `${JSON.stringify(value, null, 2)}\n`)
  )(body);
  const platformDirectory = join(root, platform);
  const fixturePath = join(platformDirectory, `${name}.json`);
  const manifestPath = join(platformDirectory, 'manifest.json');

  await mkdir(platformDirectory, { recursive: true });
  await writeFile(fixturePath, serialized);

  const entry: CapturedFixtureEntry = {
    name,
    path: `${name}.json`,
    kind: 'search',
    platform,
    sourceUrl: 'https://www.reddit.com/search',
    capturedAt: '2026-12-12T00:00:00.000Z',
    contentType: 'application/json',
    byteLength: Buffer.byteLength(serialized),
    sha256: sha256(serialized),
    sanitizerVersion: '1',
    ...options.entryOverrides,
  };

  const fixtures = options.fixtures ? options.fixtures(entry, serialized) : [entry];

  const manifest: CapturedFixtureManifest = {
    version: 1,
    platform,
    fixtures: fixtures as CapturedFixtureEntry[],
  };
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  return { root, platformDirectory, fixturePath, manifestPath, entry, manifest };
}

describe('findRepoRoot', () => {
  it('walks up to a directory containing pnpm-workspace.yaml', async () => {
    const root = await makeTempDirectory();
    await writeFile(join(root, 'pnpm-workspace.yaml'), 'packages: []\n');
    const nested = join(root, 'apps', 'extension', 'src');
    await mkdir(nested, { recursive: true });

    expect(findRepoRoot(nested)).toBe(root);
  });

  it('walks up to a directory containing the committed fixture directory', async () => {
    const root = await makeTempDirectory();
    await mkdir(join(root, 'tests', 'fixtures', 'social', 'captured'), { recursive: true });
    const nested = join(root, 'packages', 'connectors', 'src');
    await mkdir(nested, { recursive: true });

    expect(findRepoRoot(nested)).toBe(root);
  });

  it('returns the start directory when no marker is found', async () => {
    const root = await makeTempDirectory();
    const nested = join(root, 'isolated', 'deeper');
    await mkdir(nested, { recursive: true });

    expect(findRepoRoot(nested)).toBe(nested);
  });

  it('stops after the bounded number of parent directories', async () => {
    const root = await makeTempDirectory();
    await writeFile(join(root, 'pnpm-workspace.yaml'), 'packages: []\n');

    let nested = root;
    for (let depth = 0; depth < 7; depth += 1) {
      nested = join(nested, `level-${depth}`);
    }
    await mkdir(nested, { recursive: true });

    expect(findRepoRoot(nested)).toBe(nested);
  });
});

describe('validateCapturedManifest', () => {
  it('accepts a manifest whose hashes, files and paths are valid', async () => {
    const root = await makeTempDirectory();
    const written = await writeFixture(root);

    const result = await validateCapturedManifest(written.manifestPath);

    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([]);
    expect(result.manifest?.fixtures).toEqual([written.entry]);
  });

  it('reports missing manifests and missing fixtures', async () => {
    const root = await makeTempDirectory();
    const written = await writeFixture(root);
    await rm(written.fixturePath);

    const result = await validateCapturedManifest(written.manifestPath);
    expect(result.ok).toBe(false);
    expect(result.issues.map((issue) => issue.code)).toContain('missing-fixture');

    const missing = await validateCapturedManifest(join(root, 'reddit', 'absent.json'));
    expect(missing.issues[0]?.code).toBe('missing-manifest');
  });

  it('reports hash and byte-length mismatches', async () => {
    const root = await makeTempDirectory();
    const written = await writeFixture(root);
    await writeFile(written.fixturePath, '{"tampered":true}\n');

    const result = await validateCapturedManifest(written.manifestPath);
    const codes = result.issues.map((issue) => issue.code);

    expect(result.ok).toBe(false);
    expect(codes).toContain('hash-mismatch');
    expect(codes).toContain('byte-length-mismatch');
  });

  it('rejects absolute paths and raw capture references', async () => {
    const root = await makeTempDirectory();
    const absolute = await writeFixture(root, {
      entryOverrides: { path: '/Users/alice/raw.json' },
    });

    const absoluteResult = await validateCapturedManifest(absolute.manifestPath);
    const absoluteCodes = absoluteResult.issues.map((issue) => issue.code);
    expect(absoluteCodes).toContain('invalid-manifest');
    expect(absoluteCodes).toContain('raw-path-reference');

    const secondRoot = await makeTempDirectory();
    const rawReference = await writeFixture(secondRoot, {
      body: { note: 'copied from .social-captures/reddit/2026-12-12' },
    });

    const rawResult = await validateCapturedManifest(rawReference.manifestPath);
    expect(rawResult.issues.map((issue) => issue.code)).toContain('raw-capture-reference');
  });

  it('rejects absolute filesystem paths inside fixture bodies', async () => {
    const root = await makeTempDirectory();
    const written = await writeFixture(root, {
      body: { note: '/Users/alice/.social-captures/reddit/0001.json' },
    });

    const result = await validateCapturedManifest(written.manifestPath);
    const codes = result.issues.map((issue) => issue.code);

    expect(codes).toContain('raw-path-reference');
    expect(codes).toContain('raw-capture-reference');
  });

  it('rejects invalid JSON fixtures and duplicate entries', async () => {
    const root = await makeTempDirectory();
    const invalid = await writeFixture(root, { serialize: () => 'not json\n' });

    const invalidResult = await validateCapturedManifest(invalid.manifestPath);
    expect(invalidResult.issues.map((issue) => issue.code)).toContain('invalid-fixture');

    const duplicateRoot = await makeTempDirectory();
    const duplicate = await writeFixture(duplicateRoot, {
      fixtures: (entry) => [entry, entry],
    });

    const duplicateResult = await validateCapturedManifest(duplicate.manifestPath);
    expect(duplicateResult.issues.map((issue) => issue.code)).toContain('duplicate-fixture');
  });

  it('rejects text/javascript outside the captured Instagram endpoint', async () => {
    const wrongPlatform = await makeTempDirectory();
    const written = await writeFixture(wrongPlatform, {
      entryOverrides: { contentType: 'text/javascript' },
    });
    const wrongPlatformResult = await validateCapturedManifest(written.manifestPath);
    expect(wrongPlatformResult.ok).toBe(false);
    expect(wrongPlatformResult.issues.map((issue) => issue.code)).toContain('invalid-manifest');

    for (const sourceUrl of [
      'https://www.instagram.com/graphql/query',
      'https://www.instagram.com.evil.test/api/graphql',
      'https://www.instagram.com/api/graphql/extra',
    ]) {
      const root = await makeTempDirectory();
      const fixture = await writeFixture(root, {
        platform: 'instagram',
        entryOverrides: { contentType: 'text/javascript', sourceUrl },
      });
      const result = await validateCapturedManifest(fixture.manifestPath);
      expect(result.ok, sourceUrl).toBe(false);
      expect(
        result.issues.map((issue) => issue.code),
        sourceUrl,
      ).toContain('invalid-manifest');
    }
  });

  it('accepts an empty fixture root but flags platform directories without manifests', async () => {
    const emptyRoot = await makeTempDirectory();
    const empty = await validateCapturedFixtures(emptyRoot);
    expect(empty.ok).toBe(true);
    expect(empty.manifests).toEqual([]);

    const brokenRoot = await makeTempDirectory();
    await mkdir(join(brokenRoot, 'instagram'), { recursive: true });
    const broken = await validateCapturedFixtures(brokenRoot);
    expect(broken.ok).toBe(false);
    expect(broken.issues[0]?.code).toBe('missing-manifest');

    const unsupportedRoot = await makeTempDirectory();
    await mkdir(join(unsupportedRoot, 'misc'), { recursive: true });
    await writeFile(
      join(unsupportedRoot, 'misc', 'manifest.json'),
      `${JSON.stringify({ version: 1, platform: 'reddit', fixtures: [] }, null, 2)}\n`,
    );
    const unsupported = await validateCapturedFixtures(unsupportedRoot);
    expect(unsupported.ok).toBe(false);
    expect(unsupported.issues.map((issue) => issue.code)).toContain('invalid-manifest');
  });
});

describe('fixture loaders', () => {
  it('loads one fixture by name and validates its hash first', async () => {
    const root = await makeTempDirectory();
    await writeFixture(root);

    const loaded = await loadCapturedFixture<{ id: string }>('reddit', 'search', root);

    expect(loaded.entry.name).toBe('search');
    expect(loaded.body.id).toBe('reddit:post:abc');
    expect(loaded.manifest.platform).toBe('reddit');

    const byFile = await loadCapturedFixture('reddit', 'search.json', root);
    expect(byFile.body).toEqual(loaded.body);
  });

  it('filters fixtures by kind and reports unknown names', async () => {
    const root = await makeTempDirectory();
    await writeFixture(root);

    const searchFixtures = await loadCapturedFixtures('reddit', 'search', root);
    const detailFixtures = await loadCapturedFixtures('reddit', 'detail', root);

    expect(searchFixtures).toHaveLength(1);
    expect(detailFixtures).toHaveLength(0);
    await expect(loadCapturedFixture('reddit', 'detail', root)).rejects.toThrow(
      /available: search/,
    );
  });

  it('refuses to load a fixture whose hash no longer matches', async () => {
    const root = await makeTempDirectory();
    const written = await writeFixture(root);
    await writeFile(written.fixturePath, (await readFile(written.fixturePath, 'utf8')) + ' ');

    await expect(loadCapturedFixture('reddit', 'search', root)).rejects.toThrow(
      /invalid social fixture manifest/,
    );
  });

  it('validates every platform directory in the fixture root', async () => {
    const root = await makeTempDirectory();
    await writeFixture(root, { platform: 'youtube', body: { id: 'youtube:post:abc' } });

    const result = await validateCapturedFixtures(root);
    expect(result.ok).toBe(true);
    expect(result.manifests.map((manifest) => manifest.platform)).toEqual(['youtube']);
  });
});
