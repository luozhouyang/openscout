import { createHash } from 'node:crypto';
import { existsSync, type Dirent } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * Real-response fixture manifest for the social capture harness.
 *
 * The recorder writes raw captures under `.social-captures/` (gitignored).
 * `sanitize.ts` rewrites one response into
 * `tests/fixtures/social/captured/<platform>/<name>.json` and maintains the
 * platform's `manifest.json`. Adapter tests load fixtures through the
 * loaders below so hashes and paths are checked before a test replays a body.
 *
 * A manifest never points outside its platform directory and never stores a
 * raw capture path: fixture `path` values are bare file names.
 */

/** Markers that identify the repository root when walking up from cwd. */
const REPO_ROOT_MARKERS = [
  'pnpm-workspace.yaml',
  join('tests', 'fixtures', 'social', 'captured'),
] as const;

/** Maximum number of parent directories inspected by `findRepoRoot`. */
export const REPO_ROOT_MAX_DEPTH = 6;

/**
 * Finds the repository root by walking up from `startDir` (bounded to
 * `REPO_ROOT_MAX_DEPTH` parents). A directory is the root when it contains
 * `pnpm-workspace.yaml` or the committed social fixture directory. When no
 * marker is found, returns the resolved start directory so loaders fail with a
 * useful path instead of walking to the filesystem root.
 *
 * This is exported for tests; normal consumers use `REPO_ROOT`.
 */
export function findRepoRoot(startDir: string): string {
  const start = resolve(startDir);
  let current = start;

  for (let depth = 0; depth <= REPO_ROOT_MAX_DEPTH; depth += 1) {
    if (REPO_ROOT_MARKERS.some((marker) => existsSync(join(current, marker)))) {
      return current;
    }

    const parent = dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }

  return start;
}

/**
 * Repository root, resolved from this file so scripts work from any cwd.
 *
 * `import.meta.url` is a file URL under Node/vpx and resolves two levels above
 * this file. jsdom (used by the extension test project) can expose a non-file
 * URL, so fall back to walking up from `process.cwd()`; package-local commands
 * such as `pnpm --filter @product-scout/extension test` start in the package
 * directory, not the repository root.
 */
function resolveRepoRoot(): string {
  try {
    const url = new URL('../..', import.meta.url);
    if (url.protocol === 'file:') {
      return fileURLToPath(url);
    }
  } catch {
    // Fall through to the cwd-based resolver.
  }
  return findRepoRoot(process.cwd());
}

/** Repository root, resolved from this file or by walking up from the cwd. */
export const REPO_ROOT = resolveRepoRoot();

/** Committed fixture root. */
export const CAPTURED_FIXTURES_DIR = join(REPO_ROOT, 'tests', 'fixtures', 'social', 'captured');

/** Name of the per-platform manifest file. */
export const CAPTURED_MANIFEST_FILE = 'manifest.json';

/** Current manifest schema version. */
export const MANIFEST_VERSION = 1;

/** Content type of a Reddit SDUI HTML partial response. */
export const REDDIT_PARTIAL_CONTENT_TYPE = 'text/vnd.reddit.partial+html';

/**
 * Version of the sanitizer rules. Bump whenever a replacement rule changes;
 * every regenerated fixture records the version that produced it.
 */
export const SANITIZER_VERSION = '2';

export const SOCIAL_PLATFORMS = [
  'tiktok',
  'pinterest',
  'reddit',
  'instagram',
  'youtube',
  'x',
] as const;

export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];

/** Kind of response a fixture replays. */
export const FIXTURE_KINDS = ['search', 'detail', 'comments', 'unknown'] as const;

export type FixtureKind = (typeof FIXTURE_KINDS)[number];

export interface CapturedFixtureEntry {
  /** Fixture name, also the file stem. */
  name: string;
  /** File name inside the platform directory, e.g. `search.json`. */
  path: string;
  kind: FixtureKind;
  platform: SocialPlatform;
  /** Captured page URL with query string and fragment removed. */
  sourceUrl: string;
  capturedAt: string;
  contentType: string;
  /** Byte length of the committed fixture file (UTF-8). */
  byteLength: number;
  /** SHA-256 of the committed fixture file bytes. */
  sha256: string;
  sanitizerVersion: string;
}

export interface CapturedFixtureManifest {
  version: typeof MANIFEST_VERSION;
  platform: SocialPlatform;
  fixtures: CapturedFixtureEntry[];
}

export type ManifestIssueCode =
  | 'missing-manifest'
  | 'invalid-json'
  | 'invalid-manifest'
  | 'missing-fixture'
  | 'invalid-fixture'
  | 'hash-mismatch'
  | 'byte-length-mismatch'
  | 'duplicate-fixture'
  | 'raw-path-reference'
  | 'raw-capture-reference';

export interface ManifestIssue {
  code: ManifestIssueCode;
  message: string;
  /** File the issue belongs to, when it is a single file. */
  file?: string;
}

export interface ValidateManifestResult {
  ok: boolean;
  issues: ManifestIssue[];
  manifest?: CapturedFixtureManifest;
}

export interface ValidateFixturesResult {
  ok: boolean;
  issues: ManifestIssue[];
  manifests: CapturedFixtureManifest[];
}

export interface LoadedCapturedFixture<T = unknown> {
  manifest: CapturedFixtureManifest;
  entry: CapturedFixtureEntry;
  body: T;
}

const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const FIXTURE_NAME_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const ABSOLUTE_PATH_PATTERN =
  /(?:^|[\s"'(=])(?:file:\/\/|\/Users\/|\/home\/|\/private\/var\/|[A-Za-z]:[\\/])/;

export function isSocialPlatform(value: unknown): value is SocialPlatform {
  return typeof value === 'string' && (SOCIAL_PLATFORMS as readonly string[]).includes(value);
}

export function isFixtureKind(value: unknown): value is FixtureKind {
  return typeof value === 'string' && (FIXTURE_KINDS as readonly string[]).includes(value);
}

export function sha256(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function addIssue(
  issues: ManifestIssue[],
  code: ManifestIssueCode,
  message: string,
  file?: string,
): void {
  issues.push(file === undefined ? { code, message } : { code, message, file });
}

/**
 * Scans a manifest or fixture for references that must never be committed:
 * raw capture directories and absolute filesystem paths. Web URLs are fine;
 * only filesystem paths are rejected.
 */
function scanForRawReferences(text: string, source: string, issues: ManifestIssue[]): void {
  if (text.includes('.social-captures')) {
    addIssue(
      issues,
      'raw-capture-reference',
      `${source} references the gitignored .social-captures directory`,
      source,
    );
  }

  if (ABSOLUTE_PATH_PATTERN.test(text)) {
    addIssue(
      issues,
      'raw-path-reference',
      `${source} contains an absolute filesystem path`,
      source,
    );
  }
}

/** Instagram serves the captured keyword-search GraphQL body as text/javascript. */
export function isInstagramGraphqlSource(sourceUrl: string): boolean {
  try {
    const url = new URL(sourceUrl);
    return (
      url.protocol === 'https:' &&
      (url.hostname === 'instagram.com' || url.hostname.endsWith('.instagram.com')) &&
      (url.pathname === '/api/graphql' || url.pathname === '/api/graphql/')
    );
  } catch {
    return false;
  }
}

function isCleanSourceUrl(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false;
  }

  try {
    const url = new URL(value);
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      url.search === '' &&
      url.hash === ''
    );
  } catch {
    return false;
  }
}

function isIsoTimestamp(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

function isFixturePath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.endsWith('.json') &&
    !isAbsolute(value) &&
    !value.includes('/') &&
    !value.includes('\\') &&
    value !== '.' &&
    value !== '..' &&
    basename(value) === value
  );
}

/**
 * Validates one platform manifest and every fixture it declares.
 *
 * Checks performed:
 * - the manifest exists, parses and matches the schema;
 * - platform/kind/name/path values are supported and path-safe;
 * - every declared file exists, parses as JSON, and matches its byte length
 *   and SHA-256;
 * - neither the manifest nor a fixture mentions `.social-captures` or an
 *   absolute filesystem path.
 */
export async function validateCapturedManifest(
  manifestPath: string,
  options: { expectedPlatform?: SocialPlatform } = {},
): Promise<ValidateManifestResult> {
  const issues: ManifestIssue[] = [];
  const resolvedManifestPath = resolve(manifestPath);

  let raw: string;
  try {
    raw = await readFile(resolvedManifestPath, 'utf8');
  } catch {
    return {
      ok: false,
      issues: [
        {
          code: 'missing-manifest',
          message: `missing manifest: ${resolvedManifestPath}`,
          file: resolvedManifestPath,
        },
      ],
    };
  }

  scanForRawReferences(raw, resolvedManifestPath, issues);

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    addIssue(
      issues,
      'invalid-json',
      `invalid JSON in ${resolvedManifestPath}`,
      resolvedManifestPath,
    );
    return { ok: false, issues };
  }

  if (!isRecord(parsed)) {
    addIssue(
      issues,
      'invalid-manifest',
      `manifest is not an object: ${resolvedManifestPath}`,
      resolvedManifestPath,
    );
    return { ok: false, issues };
  }

  if (parsed['version'] !== MANIFEST_VERSION) {
    addIssue(
      issues,
      'invalid-manifest',
      `manifest version must be ${MANIFEST_VERSION}, got ${String(parsed['version'])}`,
      resolvedManifestPath,
    );
  }

  const platform = parsed['platform'];
  if (!isSocialPlatform(platform)) {
    addIssue(
      issues,
      'invalid-manifest',
      `unsupported manifest platform: ${String(platform)}`,
      resolvedManifestPath,
    );
  } else if (options.expectedPlatform !== undefined && platform !== options.expectedPlatform) {
    addIssue(
      issues,
      'invalid-manifest',
      `manifest platform ${platform} does not match directory platform ${options.expectedPlatform}`,
      resolvedManifestPath,
    );
  }

  const fixtures = parsed['fixtures'];
  if (!Array.isArray(fixtures)) {
    addIssue(
      issues,
      'invalid-manifest',
      'manifest fixtures must be an array',
      resolvedManifestPath,
    );
    return { ok: false, issues };
  }

  const seenPaths = new Set<string>();
  const platformDir = dirname(resolvedManifestPath);

  for (const [index, entry] of fixtures.entries()) {
    const label = `fixtures[${index}]`;

    if (!isRecord(entry)) {
      addIssue(issues, 'invalid-manifest', `${label} is not an object`, resolvedManifestPath);
      continue;
    }

    const name = entry['name'];
    if (typeof name !== 'string' || !FIXTURE_NAME_PATTERN.test(name)) {
      addIssue(
        issues,
        'invalid-manifest',
        `${label}.name is not a safe fixture name`,
        resolvedManifestPath,
      );
    }

    const path = entry['path'];
    if (!isFixturePath(path)) {
      addIssue(
        issues,
        'invalid-manifest',
        `${label}.path must be a bare .json file name`,
        resolvedManifestPath,
      );
      continue;
    }

    if (seenPaths.has(path)) {
      addIssue(
        issues,
        'duplicate-fixture',
        `duplicate fixture path: ${path}`,
        resolvedManifestPath,
      );
    }
    seenPaths.add(path);

    if (entry['kind'] === undefined || !isFixtureKind(entry['kind'])) {
      addIssue(issues, 'invalid-manifest', `${label}.kind is not supported`, resolvedManifestPath);
    }

    if (platform !== undefined && entry['platform'] !== platform) {
      addIssue(
        issues,
        'invalid-manifest',
        `${label}.platform must match the manifest platform`,
        resolvedManifestPath,
      );
    }

    if (!isCleanSourceUrl(entry['sourceUrl'])) {
      addIssue(
        issues,
        'invalid-manifest',
        `${label}.sourceUrl must be an absolute http(s) URL without query or fragment`,
        resolvedManifestPath,
      );
    }

    if (!isIsoTimestamp(entry['capturedAt'])) {
      addIssue(
        issues,
        'invalid-manifest',
        `${label}.capturedAt is not a timestamp`,
        resolvedManifestPath,
      );
    }

    const contentType = entry['contentType'];
    const isJson = typeof contentType === 'string' && contentType.toLowerCase().includes('json');
    const isRedditPartial = platform === 'reddit' && contentType === REDDIT_PARTIAL_CONTENT_TYPE;
    const isInstagramGraphql =
      platform === 'instagram' &&
      contentType === 'text/javascript' &&
      typeof entry['sourceUrl'] === 'string' &&
      isInstagramGraphqlSource(entry['sourceUrl']);
    if (!isJson && !isRedditPartial && !isInstagramGraphql) {
      addIssue(
        issues,
        'invalid-manifest',
        `${label}.contentType must describe JSON, a Reddit HTML partial, or an Instagram GraphQL response`,
        resolvedManifestPath,
      );
    }

    const byteLength = entry['byteLength'];
    if (typeof byteLength !== 'number' || !Number.isInteger(byteLength) || byteLength < 0) {
      addIssue(
        issues,
        'invalid-manifest',
        `${label}.byteLength must be a non-negative integer`,
        resolvedManifestPath,
      );
    }

    const digest = entry['sha256'];
    if (typeof digest !== 'string' || !SHA256_PATTERN.test(digest)) {
      addIssue(
        issues,
        'invalid-manifest',
        `${label}.sha256 must be a lowercase SHA-256`,
        resolvedManifestPath,
      );
    }

    const sanitizerVersion = entry['sanitizerVersion'];
    if (typeof sanitizerVersion !== 'string' || sanitizerVersion.length === 0) {
      addIssue(
        issues,
        'invalid-manifest',
        `${label}.sanitizerVersion must be a non-empty string`,
        resolvedManifestPath,
      );
    }

    if (
      byteLength === undefined ||
      typeof byteLength !== 'number' ||
      !Number.isInteger(byteLength) ||
      digest === undefined ||
      typeof digest !== 'string' ||
      !SHA256_PATTERN.test(digest)
    ) {
      continue;
    }

    const fixturePath = join(platformDir, path);
    let bytes: Buffer;
    try {
      bytes = await readFile(fixturePath);
    } catch {
      addIssue(issues, 'missing-fixture', `missing fixture: ${fixturePath}`, fixturePath);
      continue;
    }

    if (bytes.byteLength !== byteLength) {
      addIssue(
        issues,
        'byte-length-mismatch',
        `${path} is ${bytes.byteLength} bytes, manifest says ${byteLength}`,
        fixturePath,
      );
    }

    const actualDigest = sha256(bytes);
    if (actualDigest !== digest) {
      addIssue(
        issues,
        'hash-mismatch',
        `${path} SHA-256 is ${actualDigest}, manifest says ${digest}`,
        fixturePath,
      );
    }

    const text = bytes.toString('utf8');
    try {
      JSON.parse(text);
    } catch {
      addIssue(issues, 'invalid-fixture', `fixture is not valid JSON: ${fixturePath}`, fixturePath);
    }

    scanForRawReferences(text, fixturePath, issues);
  }

  if (issues.length > 0) {
    return { ok: false, issues };
  }

  return {
    ok: true,
    issues: [],
    manifest: parsed as unknown as CapturedFixtureManifest,
  };
}

/**
 * Validates every platform directory under the fixture root. A platform
 * directory without a manifest is an error; non-directory entries are ignored.
 */
export async function validateCapturedFixtures(
  rootDir: string = CAPTURED_FIXTURES_DIR,
): Promise<ValidateFixturesResult> {
  const issues: ManifestIssue[] = [];
  const manifests: CapturedFixtureManifest[] = [];

  let entries: Dirent[];
  try {
    entries = await readdir(rootDir, { withFileTypes: true });
  } catch {
    return {
      ok: false,
      issues: [
        {
          code: 'missing-manifest',
          message: `missing fixture root: ${rootDir}`,
          file: rootDir,
        },
      ],
      manifests,
    };
  }

  const platformDirs = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  for (const directory of platformDirs) {
    if (!isSocialPlatform(directory)) {
      addIssue(
        issues,
        'invalid-manifest',
        `unsupported fixture platform directory: ${directory}`,
        join(rootDir, directory),
      );
      continue;
    }

    const manifestPath = join(rootDir, directory, CAPTURED_MANIFEST_FILE);
    const result = await validateCapturedManifest(manifestPath, { expectedPlatform: directory });
    issues.push(...result.issues);
    if (result.manifest !== undefined) {
      manifests.push(result.manifest);
    }
  }

  return { ok: issues.length === 0, issues, manifests };
}

/** Reads and validates a manifest, throwing when it is not usable. */
export async function readCapturedManifest(manifestPath: string): Promise<CapturedFixtureManifest> {
  const result = await validateCapturedManifest(manifestPath);
  if (!result.ok || result.manifest === undefined) {
    const details = result.issues.map((issue) => issue.message).join('; ');
    throw new Error(`invalid social fixture manifest ${manifestPath}: ${details}`);
  }
  return result.manifest;
}

/**
 * Loads one fixture by name (or file name) after validating the manifest and
 * the file hash. This is the entry point adapter tests should use.
 */
export async function loadCapturedFixture<T = unknown>(
  platform: SocialPlatform,
  name: string,
  rootDir: string = CAPTURED_FIXTURES_DIR,
): Promise<LoadedCapturedFixture<T>> {
  const platformDir = join(rootDir, platform);
  const manifest = await readCapturedManifest(join(platformDir, CAPTURED_MANIFEST_FILE));
  const entry = manifest.fixtures.find(
    (fixture) => fixture.name === name || fixture.path === name || fixture.path === `${name}.json`,
  );

  if (entry === undefined) {
    const available = manifest.fixtures.map((fixture) => fixture.name).join(', ') || 'none';
    throw new Error(`no fixture named ${name} for ${platform} (available: ${available})`);
  }

  const body = JSON.parse(await readFile(join(platformDir, entry.path), 'utf8')) as T;
  return { manifest, entry, body };
}

/**
 * Loads every fixture for a platform, optionally filtered by kind. Useful for
 * "replay all search responses" adapter tests.
 */
export async function loadCapturedFixtures<T = unknown>(
  platform: SocialPlatform,
  kind?: FixtureKind,
  rootDir: string = CAPTURED_FIXTURES_DIR,
): Promise<LoadedCapturedFixture<T>[]> {
  const platformDir = join(rootDir, platform);
  const manifest = await readCapturedManifest(join(platformDir, CAPTURED_MANIFEST_FILE));
  const entries = manifest.fixtures.filter(
    (fixture) => kind === undefined || fixture.kind === kind,
  );

  return Promise.all(
    entries.map(async (entry) => {
      const body = JSON.parse(await readFile(join(platformDir, entry.path), 'utf8')) as T;
      return { manifest, entry, body };
    }),
  );
}

async function main(): Promise<void> {
  const root = process.argv[2] === undefined ? CAPTURED_FIXTURES_DIR : resolve(process.argv[2]);
  const result = await validateCapturedFixtures(root);

  if (!result.ok) {
    for (const issue of result.issues) {
      console.error(`social-capture manifest: ${issue.message}`);
    }
    process.exitCode = 1;
    return;
  }

  const fixtureCount = result.manifests.reduce(
    (total, manifest) => total + manifest.fixtures.length,
    0,
  );
  console.log(
    `social-capture manifest: ${result.manifests.length} platform manifest(s), ${fixtureCount} fixture(s) OK`,
  );
}

const entryPoint = process.argv[1];
if (entryPoint !== undefined && pathToFileURL(resolve(entryPoint)).href === import.meta.url) {
  await main();
}
