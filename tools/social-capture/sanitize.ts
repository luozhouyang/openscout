import { readFile, stat, writeFile, mkdir } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  CAPTURED_FIXTURES_DIR,
  CAPTURED_MANIFEST_FILE,
  MANIFEST_VERSION,
  SANITIZER_VERSION,
  isFixtureKind,
  isSocialPlatform,
  readCapturedManifest,
  sha256,
  type CapturedFixtureEntry,
  type CapturedFixtureManifest,
  type FixtureKind,
  type SocialPlatform,
} from './manifest.ts';

/**
 * Deterministic sanitizer for raw social captures.
 *
 * Raw captures are recorded locally (`.social-captures/`, gitignored) and may
 * contain real handles, post text, media URLs and tokens. This tool rewrites
 * one JSON response into a committed fixture that keeps the response shape:
 * object keys, nesting, array lengths, scalar types, pagination keys and
 * cross-references survive; user-controlled string values become stable
 * pseudonyms.
 *
 * Replacement rules (documented in
 * `tests/fixtures/social/captured/README.md`):
 *
 * | Hint                                  | Replacement                              |
 * | ------------------------------------- | ---------------------------------------- |
 * | absolute http(s) URL, any URL-ish key | `https://example.invalid/<hash12>`       |
 * | relative URL-ish key                  | `url:<hash12>`                           |
 * | `token`/`secret`/`auth`/... keys      | `token:<hash12>`                         |
 * | cursor/pagination keys                | `cursor:<hash12>`                        |
 * | `t3_*` values                          | `<platform>:post:<hash12>`               |
 * | `t1_*` values                          | `<platform>:comment:<hash12>`            |
 * | any other id-ish key                  | `id:<hash12>`                            |
 * | name/username/handle/author keys      | `name:<hash12>`                          |
 * | text/title/description/body keys      | `text:<hash12>`                          |
 * | numeric id keys                       | deterministic 12-digit integer           |
 * | every other non-empty string          | `str:<hash12>`                           |
 *
 * There is no pass-through for unknown string values. A value that exactly
 * equals `[redacted]` is a marker injected by the local browser capture tool
 * (it never comes from the platform): object keys holding it are dropped and
 * array elements become the literal `redacted`, so no marker is committed.
 * The string `redacted` is a reserved sentinel, not platform text.
 *
 * `<hash12>` is the first 12 hex characters of SHA-256 over the sanitizer
 * version, platform, hint class and raw value. The same raw value under the
 * same hint class therefore always maps to the same replacement, preserving
 * parent/child references. Empty strings are left empty so missing-field
 * behaviour stays testable.
 */

const HASH_LENGTH = 12;

const ID_KEY = /(^|_)(id|ids|uid|uids|uuid|guid|pk|pkey|fullname|shortcode)(_|$)/;
const NAME_KEY =
  /(^|_)(name|names|username|user_name|handle|author|creator|owner|nickname|screen_name|display_name|full_name|unique_id|user|users|account|profile|email|e_mail)(_|$)/;
const TEXT_KEY =
  /(^|_)(text|text_html|html|title|titles|description|desc|caption|content|body|message|headline|summary|subtitle|bio|biography|quote|alt|alt_text|transcript|excerpt|snippet|seo_description|og_description|share_text|comment|comments|reply|replies)$/;
const URL_KEY =
  /(^|_)(urls?|uris?|hrefs?|links?|srcs?|permalink|thumbnail|thumb|avatar|cover|photo|picture|poster|audio|media|images?|videos?)$/;
const CURSOR_KEY =
  /(^|_)(cursor|cursors|continuation|next|prev|previous|before|after|end_cursor|start_cursor|page_token|next_page_token|scroll|offset_token|pagination)(_|$)/;
const TOKEN_KEY =
  /(^|_)(token|access_token|refresh_token|auth|authorization|session|cookie|cookies|csrf|bearer|secret|signature|sig|credential|credentials|api_key|apikey|private_key|client_secret)(_|$)/;

type IdEntity = 'post' | 'comment';

/** Sentinel for a `[redacted]` array element; sanitization emits `redacted`. */
const REDACTED = Symbol('redacted');

interface RawCaptureIndex {
  platform?: unknown;
  sourceUrl?: unknown;
  capturedAt?: unknown;
  responses?: unknown;
}

interface RawResponseRef {
  file: string;
  url?: string;
  capturedAt?: string;
  contentType?: string;
}

interface RawResponseFile {
  url?: unknown;
  status?: unknown;
  contentType?: unknown;
  capturedAt?: unknown;
  body?: unknown;
}

export interface SanitizeCaptureOptions {
  /** Raw capture directory containing `index.json` and `responses/`. */
  captureDir: string;
  /** Fixture kind; also the default fixture name. */
  kind: FixtureKind;
  /** Platform override; inferred from the raw index when omitted. */
  platform?: SocialPlatform | undefined;
  /** Fixture name override (defaults to `kind`). */
  name?: string | undefined;
  /** Select one response by index (`1`, `0001`) or file name. */
  response?: string | undefined;
  /** Committed fixture root; defaults to `tests/fixtures/social/captured`. */
  outDir?: string | undefined;
}

export interface SanitizeCaptureResult {
  entry: CapturedFixtureEntry;
  fixturePath: string;
  manifestPath: string;
  body: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeKey(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function isAbsoluteHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function hash12(platform: SocialPlatform, category: string, value: string): string {
  return sha256(`${SANITIZER_VERSION}\0${platform}\0${category}\0${value}`).slice(0, HASH_LENGTH);
}

function urlPseudonym(platform: SocialPlatform, value: string): string {
  const hash = hash12(platform, 'url', value);
  return isAbsoluteHttpUrl(value) ? `https://example.invalid/${hash}` : `url:${hash}`;
}

function inferIdEntity(value: string): IdEntity | undefined {
  if (/^t3_[A-Za-z0-9]+$/.test(value)) {
    return 'post';
  }
  if (/^t1_[A-Za-z0-9]+$/.test(value)) {
    return 'comment';
  }
  return undefined;
}

function idPseudonym(platform: SocialPlatform, value: string): string {
  const hash = hash12(platform, 'id', value);
  const entity = inferIdEntity(value);

  if (entity === 'post') {
    return `${platform}:post:${hash}`;
  }
  if (entity === 'comment') {
    return `${platform}:comment:${hash}`;
  }
  return `id:${hash}`;
}

function numericIdPseudonym(platform: SocialPlatform, value: number): number {
  const hash = hash12(platform, 'id-number', String(value));
  return 100_000_000_000 + (Number.parseInt(hash, 16) % 900_000_000_000);
}

function sanitizeString(value: string, key: string, platform: SocialPlatform): string {
  if (value.length === 0) {
    return value;
  }

  // Reddit fullnames appear under keys like `name`, `parent_id` and `after`.
  // Recognising the value keeps list pagination pointing at the same post.
  if (/^t[123]_[A-Za-z0-9]+$/.test(value)) {
    return idPseudonym(platform, value);
  }

  if (isAbsoluteHttpUrl(value)) {
    return urlPseudonym(platform, value);
  }

  const normalized = normalizeKey(key);

  if (CURSOR_KEY.test(normalized)) {
    return `cursor:${hash12(platform, 'cursor', value)}`;
  }
  if (TOKEN_KEY.test(normalized)) {
    return `token:${hash12(platform, 'token', value)}`;
  }
  if (ID_KEY.test(normalized)) {
    return idPseudonym(platform, value);
  }
  if (URL_KEY.test(normalized)) {
    return urlPseudonym(platform, value);
  }
  if (TEXT_KEY.test(normalized)) {
    return `text:${hash12(platform, 'text', value)}`;
  }
  if (NAME_KEY.test(normalized)) {
    return `name:${hash12(platform, 'name', value)}`;
  }

  return `str:${hash12(platform, 'str', value)}`;
}

/**
 * Drops `[redacted]` object values and marks `[redacted]` array elements. The
 * marker is injected by the local browser capture tool for secret-named fields;
 * it never comes from a platform response.
 */
function stripRedacted(value: unknown): unknown {
  if (value === '[redacted]') {
    return REDACTED;
  }

  if (Array.isArray(value)) {
    return value.map((item) => stripRedacted(item));
  }

  if (isRecord(value)) {
    const result: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      if (child === '[redacted]') {
        continue;
      }
      result[key] = stripRedacted(child);
    }
    return result;
  }

  return value;
}

function sanitizeNode(value: unknown, keyHint: string, platform: SocialPlatform): unknown {
  if (value === REDACTED) {
    return 'redacted';
  }

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeNode(item, keyHint, platform));
  }

  if (isRecord(value)) {
    const result: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      result[key] = sanitizeNode(child, key, platform);
    }
    return result;
  }

  if (typeof value === 'string') {
    return sanitizeString(value, keyHint, platform);
  }

  if (typeof value === 'number' && Number.isFinite(value) && ID_KEY.test(normalizeKey(keyHint))) {
    return numericIdPseudonym(platform, value);
  }

  return value;
}

/**
 * Sanitizes a parsed JSON body. Pure and deterministic: the same body and
 * platform always produce deep-equal output, and the mapping does not depend
 * on object traversal order.
 */
export function sanitizeBody(value: unknown, platform: SocialPlatform): unknown {
  return sanitizeNode(stripRedacted(value), '', platform);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function readJsonFile(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, 'utf8')) as unknown;
}

function toRawResponseRef(value: unknown, index: number): RawResponseRef {
  if (!isRecord(value) || typeof value['file'] !== 'string' || value['file'].length === 0) {
    throw new Error(`raw capture index responses[${index}] is missing a file`);
  }

  const ref: RawResponseRef = { file: value['file'] };
  if (typeof value['url'] === 'string') {
    ref.url = value['url'];
  }
  if (typeof value['capturedAt'] === 'string') {
    ref.capturedAt = value['capturedAt'];
  }
  if (typeof value['contentType'] === 'string') {
    ref.contentType = value['contentType'];
  }
  return ref;
}

function selectResponse(refs: RawResponseRef[], selection: string | undefined): RawResponseRef {
  if (selection === undefined) {
    if (refs.length === 1) {
      const only = refs[0];
      if (only === undefined) {
        throw new Error('raw capture has no responses');
      }
      return only;
    }

    const available = refs.map((ref) => ref.file).join(', ');
    throw new Error(
      `raw capture has ${refs.length} responses; choose one with --response <index|file> (${available})`,
    );
  }

  const match = refs.find((ref, index) => {
    const number = String(index + 1);
    return (
      ref.file === selection ||
      ref.file.endsWith(`/${selection}`) ||
      number === selection ||
      number.padStart(4, '0') === selection
    );
  });

  if (match === undefined) {
    throw new Error(`no response matching --response ${selection}`);
  }
  return match;
}

function normalizeContentType(value: string): string {
  const base = value.split(';')[0];
  return (base ?? value).trim().toLowerCase();
}

function assertJsonContentType(value: string, source: string): string {
  const normalized = normalizeContentType(value);
  if (!normalized.includes('json')) {
    throw new Error(`response is not JSON (${normalized || 'missing content type'}): ${source}`);
  }
  return normalized;
}

function stripQuery(url: string): string {
  try {
    const withoutCredentials = url.replace(/\/\/[^/?#@]*@/, '//');
    const parsed = new URL(withoutCredentials);
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString();
  } catch {
    const [withoutFragment] = url.split('#');
    const [withoutQuery] = (withoutFragment ?? url).split('?');
    return withoutQuery ?? url;
  }
}

function compareFixtures(a: CapturedFixtureEntry, b: CapturedFixtureEntry): number {
  const order: readonly FixtureKind[] = ['search', 'detail', 'comments', 'unknown'];
  const kindDelta = order.indexOf(a.kind) - order.indexOf(b.kind);
  return kindDelta !== 0 ? kindDelta : a.path.localeCompare(b.path);
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Reads a raw capture, sanitizes one response and writes the committed
 * fixture plus an updated platform manifest.
 */
export async function sanitizeCapture(
  options: SanitizeCaptureOptions,
): Promise<SanitizeCaptureResult> {
  const captureDir = resolve(options.captureDir);
  const outDir = resolve(options.outDir ?? CAPTURED_FIXTURES_DIR);

  if (!isFixtureKind(options.kind)) {
    throw new Error(`unsupported fixture kind: ${String(options.kind)}`);
  }

  const name = options.name ?? options.kind;
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) {
    throw new Error(`fixture name must match [a-z0-9][a-z0-9-]*: ${name}`);
  }

  const indexValue = await readJsonFile(join(captureDir, 'index.json'));
  if (!isRecord(indexValue)) {
    throw new Error(`raw capture index is not an object: ${join(captureDir, 'index.json')}`);
  }

  const index = indexValue as RawCaptureIndex;
  const indexPlatform = index.platform;
  if (options.platform !== undefined && !isSocialPlatform(options.platform)) {
    throw new Error(`unsupported platform: ${String(options.platform)}`);
  }
  if (indexPlatform !== undefined && !isSocialPlatform(indexPlatform)) {
    const label = typeof indexPlatform === 'string' ? indexPlatform : typeof indexPlatform;
    throw new Error(`raw capture index has an unsupported platform: ${label}`);
  }
  if (
    options.platform !== undefined &&
    indexPlatform !== undefined &&
    isSocialPlatform(indexPlatform) &&
    options.platform !== indexPlatform
  ) {
    throw new Error(
      `--platform ${options.platform} does not match raw capture platform ${indexPlatform}`,
    );
  }

  const platform =
    options.platform ?? (isSocialPlatform(indexPlatform) ? indexPlatform : undefined);
  if (platform === undefined) {
    throw new Error('raw capture index has no platform; pass --platform');
  }

  if (!Array.isArray(index.responses) || index.responses.length === 0) {
    throw new Error(`raw capture index has no responses: ${join(captureDir, 'index.json')}`);
  }

  const refs = index.responses.map((value, responseIndex) =>
    toRawResponseRef(value, responseIndex),
  );
  const selected = selectResponse(refs, options.response);

  const responsePath = resolve(captureDir, selected.file);
  const relativeResponsePath = relative(captureDir, responsePath);
  if (
    relativeResponsePath.length === 0 ||
    relativeResponsePath.startsWith('..') ||
    isAbsolute(relativeResponsePath)
  ) {
    throw new Error(`raw response path escapes the capture directory: ${selected.file}`);
  }

  const responseValue = await readJsonFile(responsePath);
  if (!isRecord(responseValue)) {
    throw new Error(`raw response is not an object: ${responsePath}`);
  }
  const response = responseValue as RawResponseFile;

  if (!Object.hasOwn(response, 'body')) {
    throw new Error(`raw response has no body: ${responsePath}`);
  }

  const rawUrl = response.url ?? selected.url ?? index.sourceUrl;
  if (typeof rawUrl !== 'string' || !isAbsoluteHttpUrl(rawUrl)) {
    throw new Error(`raw response has no absolute http(s) source URL: ${responsePath}`);
  }

  const capturedAt = response.capturedAt ?? selected.capturedAt ?? index.capturedAt;
  if (typeof capturedAt !== 'string' || Number.isNaN(Date.parse(capturedAt))) {
    throw new Error(`raw response has no capturedAt timestamp: ${responsePath}`);
  }

  const rawContentType = response.contentType ?? selected.contentType;
  if (typeof rawContentType !== 'string') {
    throw new Error(`raw response has no content type: ${responsePath}`);
  }
  const contentType = assertJsonContentType(rawContentType, responsePath);

  const body = sanitizeBody(response.body, platform);
  const serialized = `${JSON.stringify(body, null, 2)}\n`;
  if (serialized.includes('[redacted]')) {
    throw new Error(`sanitized body still contains a [redacted] marker: ${responsePath}`);
  }
  const bytes = Buffer.from(serialized, 'utf8');

  const platformDir = join(outDir, platform);
  const fixturePath = join(platformDir, name + '.json');
  const manifestPath = join(platformDir, CAPTURED_MANIFEST_FILE);

  let manifest: CapturedFixtureManifest;
  if (await fileExists(manifestPath)) {
    manifest = await readCapturedManifest(manifestPath);
    if (manifest.platform !== platform) {
      throw new Error(
        `existing manifest ${manifestPath} is for ${manifest.platform}, not ${platform}`,
      );
    }
  } else {
    manifest = { version: MANIFEST_VERSION, platform, fixtures: [] };
  }

  const entry: CapturedFixtureEntry = {
    name,
    path: name + '.json',
    kind: options.kind,
    platform,
    sourceUrl: stripQuery(rawUrl),
    capturedAt,
    contentType,
    byteLength: bytes.byteLength,
    sha256: sha256(bytes),
    sanitizerVersion: SANITIZER_VERSION,
  };

  const fixtures = manifest.fixtures.filter((fixture) => fixture.path !== entry.path);
  fixtures.push(entry);
  fixtures.sort(compareFixtures);

  const nextManifest: CapturedFixtureManifest = {
    version: MANIFEST_VERSION,
    platform,
    fixtures,
  };

  await mkdir(platformDir, { recursive: true });
  await writeFile(fixturePath, bytes);
  await writeFile(manifestPath, `${JSON.stringify(nextManifest, null, 2)}\n`);

  return { entry, fixturePath, manifestPath, body };
}

interface CliArgs {
  values: Map<string, string[]>;
  flags: Set<string>;
}

function parseArgs(argv: readonly string[], allowed: ReadonlySet<string>): CliArgs {
  const values = new Map<string, string[]>();
  const flags = new Set<string>();

  const addValue = (name: string, value: string): void => {
    const list = values.get(name) ?? [];
    list.push(value);
    values.set(name, list);
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) {
      continue;
    }
    if (!arg.startsWith('--') || arg === '--') {
      throw new Error(`unexpected argument: ${arg}`);
    }

    const withoutPrefix = arg.slice(2);
    const equals = withoutPrefix.indexOf('=');
    const name = equals === -1 ? withoutPrefix : withoutPrefix.slice(0, equals);

    if (!allowed.has(name)) {
      throw new Error(`unknown option: --${name}`);
    }

    if (equals !== -1) {
      addValue(name, withoutPrefix.slice(equals + 1));
      continue;
    }

    const next = argv[index + 1];
    if (next !== undefined && !next.startsWith('--')) {
      addValue(name, next);
      index += 1;
    } else {
      flags.add(name);
    }
  }

  return { values, flags };
}

function getOptional(args: CliArgs, name: string): string | undefined {
  const list = args.values.get(name);
  if (list === undefined) {
    return undefined;
  }
  if (list.length > 1) {
    throw new Error(`--${name} may be given only once`);
  }
  return list[0];
}

function usage(): string {
  return [
    'Usage: vpx tools/social-capture/sanitize.ts --capture <dir> --kind <search|detail|comments|unknown> [options]',
    '',
    'Options:',
    '  --capture <dir>    Raw capture directory containing index.json',
    '  --kind <kind>      Fixture kind and default fixture name',
    '  --name <name>      Fixture name override (defaults to kind)',
    '  --platform <name>  Platform override (inferred from the raw index)',
    '  --response <ref>   Response index (1 / 0001) or file when the capture has several',
    '  --out <dir>        Fixture root (default: tests/fixtures/social/captured)',
    '  --help             Show this help',
  ].join('\n');
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(usage());
    return;
  }

  const args = parseArgs(argv, new Set(['capture', 'kind', 'name', 'platform', 'response', 'out']));

  const captureDir = getOptional(args, 'capture');
  const kind = getOptional(args, 'kind');
  if (captureDir === undefined || kind === undefined) {
    throw new Error(`--capture and --kind are required\n\n${usage()}`);
  }
  if (!isFixtureKind(kind)) {
    throw new Error(`unsupported fixture kind: ${kind}`);
  }

  const platform = getOptional(args, 'platform');
  if (platform !== undefined && !isSocialPlatform(platform)) {
    throw new Error(`unsupported platform: ${platform}`);
  }

  const result = await sanitizeCapture({
    captureDir,
    kind,
    platform,
    name: getOptional(args, 'name'),
    response: getOptional(args, 'response'),
    outDir: getOptional(args, 'out'),
  });

  console.log(
    `social-capture sanitize: wrote ${result.entry.platform}/${result.entry.path} (${result.entry.byteLength} bytes, sha256 ${result.entry.sha256})`,
  );
  console.log(`  source:   ${result.entry.sourceUrl}`);
  console.log(`  manifest: ${result.manifestPath}`);
}

const entryPoint = process.argv[1];
if (entryPoint !== undefined && pathToFileURL(resolve(entryPoint)).href === import.meta.url) {
  main().catch((error: unknown) => {
    console.error(`social-capture sanitize: ${errorMessage(error)}`);
    process.exitCode = 1;
  });
}
