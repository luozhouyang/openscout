import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { chromium, type BrowserContext, type Page, type Response } from 'playwright';

import { REPO_ROOT, isSocialPlatform, type SocialPlatform } from './manifest.ts';

/**
 * Playwright recorder for real social platform responses.
 *
 * Raw captures are local-only and gitignored (`.social-captures/`). The
 * recorder uses a persistent Chromium profile so the user can log in once;
 * it only writes JSON response bodies (never request headers, request bodies
 * or cookies) and never prints them. Run `sanitize.ts` before committing
 * anything, and never commit the raw capture directory.
 *
 * Response files look like:
 *   <out>/<platform>/<timestamp>/responses/0001.json
 *   { "url": "...", "status": 200, "contentType": "...", "capturedAt": "...", "body": ... }
 *
 * The index lists url/status/bytes/sha256/file for each captured response.
 * URLs are kept raw locally (they can contain query tokens) and are stripped
 * when the sanitizer writes a fixture manifest.
 */

/** Maximum accepted response body size: 5 MiB. */
export const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

/** Hard bound on responses recorded in one session. */
export const MAX_RESPONSES = 500;

const DEFAULT_WAIT_MS = 8_000;
const NAVIGATION_TIMEOUT_MS = 60_000;

const SKIPPED_RESOURCE_TYPES = new Set([
  'eventsource',
  'font',
  'image',
  'manifest',
  'media',
  'script',
  'stylesheet',
  'texttrack',
  'websocket',
]);

interface CapturedResponse {
  file: string;
  url: string;
  status: number;
  contentType: string;
  bytes: number;
  sha256: string;
}

export interface CaptureCounters {
  captured: number;
  skippedResource: number;
  skippedNonJson: number;
  skippedOversized: number;
  skippedAllowlist: number;
  skippedLimit: number;
  skippedFailed: number;
}

export interface RecordOptions {
  platform: SocialPlatform;
  url: string;
  outDir?: string | undefined;
  profileDir?: string | undefined;
  headed?: boolean | undefined;
  waitMs?: number | undefined;
  allowlist?: RegExp[] | undefined;
}

export interface RecordResult {
  captureDir: string;
  responses: CapturedResponse[];
  counters: CaptureCounters;
}

function isJsonContentType(value: string): boolean {
  const base = value.split(';')[0]?.trim().toLowerCase() ?? '';
  return base.includes('json') && base !== 'text/event-stream';
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function timestampForDirectory(date: Date): string {
  return date.toISOString().replace(/[:.]/g, '-');
}

async function writeResponseFile(
  directory: string,
  file: string,
  payload: { url: string; status: number; contentType: string; capturedAt: string; body: unknown },
): Promise<CapturedResponse> {
  const serialized = `${JSON.stringify(payload, null, 2)}\n`;
  const bytes = Buffer.from(serialized, 'utf8');
  await writeFile(join(directory, file), bytes);

  return {
    file: `responses/${file}`,
    url: payload.url,
    status: payload.status,
    contentType: payload.contentType,
    bytes: bytes.byteLength,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}

async function runCapture(
  page: Page,
  responsesDir: string,
  options: RecordOptions,
  responses: CapturedResponse[],
  counters: CaptureCounters,
  pending: Set<Promise<void>>,
): Promise<void> {
  let reserved = 0;

  const capture = async (response: Response): Promise<void> => {
    const request = response.request();
    if (SKIPPED_RESOURCE_TYPES.has(request.resourceType())) {
      counters.skippedResource += 1;
      return;
    }

    const url = response.url();
    if (options.allowlist !== undefined && options.allowlist.length > 0) {
      if (!options.allowlist.some((pattern) => pattern.test(url))) {
        counters.skippedAllowlist += 1;
        return;
      }
    }

    const headers = response.headers();
    const contentType = headers['content-type'] ?? '';
    if (!isJsonContentType(contentType)) {
      counters.skippedNonJson += 1;
      return;
    }

    const declaredLength = Number.parseInt(headers['content-length'] ?? '', 10);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_RESPONSE_BYTES) {
      counters.skippedOversized += 1;
      return;
    }

    if (reserved >= MAX_RESPONSES) {
      counters.skippedLimit += 1;
      return;
    }
    reserved += 1;
    const slot = reserved;

    let buffer: Buffer;
    try {
      buffer = await response.body();
    } catch {
      counters.skippedFailed += 1;
      return;
    }

    if (buffer.byteLength > MAX_RESPONSE_BYTES) {
      counters.skippedOversized += 1;
      return;
    }

    let body: unknown;
    try {
      body = JSON.parse(buffer.toString('utf8').replace(/^\uFEFF/, '')) as unknown;
    } catch {
      counters.skippedNonJson += 1;
      return;
    }

    const file = `${String(slot).padStart(4, '0')}.json`;
    const captured = await writeResponseFile(responsesDir, file, {
      url,
      status: response.status(),
      contentType: contentType.split(';')[0]?.trim().toLowerCase() ?? contentType,
      capturedAt: new Date().toISOString(),
      body,
    });

    responses.push(captured);
    counters.captured += 1;
  };

  page.on('response', (response) => {
    const task = (async () => {
      try {
        await capture(response);
      } catch {
        counters.skippedFailed += 1;
      }
    })();

    pending.add(task);
    void task.then(() => {
      pending.delete(task);
    });
  });
}

async function settlePending(pending: Set<Promise<void>>): Promise<void> {
  while (pending.size > 0) {
    await Promise.allSettled(pending);
  }
}

/**
 * Opens a persistent Chromium context on `options.url`, records JSON responses
 * for `waitMs`, and writes the capture index. The caller owns the process; the
 * context is closed before returning.
 */
export async function recordCapture(options: RecordOptions): Promise<RecordResult> {
  if (!isSocialPlatform(options.platform)) {
    throw new Error(`unsupported platform: ${String(options.platform)}`);
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(options.url);
  } catch {
    throw new Error(`invalid --url: ${options.url}`);
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new Error(`--url must be http(s): ${options.url}`);
  }

  const waitMs = options.waitMs ?? DEFAULT_WAIT_MS;
  if (!Number.isFinite(waitMs) || waitMs < 0) {
    throw new Error(`--wait-ms must be a non-negative number: ${String(options.waitMs)}`);
  }

  const outDir = resolve(options.outDir ?? join(REPO_ROOT, '.social-captures'));
  const profileDir = resolve(options.profileDir ?? join(outDir, 'profile'));
  const startedAt = new Date();
  const captureDir = join(outDir, options.platform, timestampForDirectory(startedAt));
  const responsesDir = join(captureDir, 'responses');

  await mkdir(responsesDir, { recursive: true });
  await mkdir(profileDir, { recursive: true });

  const responses: CapturedResponse[] = [];
  const counters: CaptureCounters = {
    captured: 0,
    skippedResource: 0,
    skippedNonJson: 0,
    skippedOversized: 0,
    skippedAllowlist: 0,
    skippedLimit: 0,
    skippedFailed: 0,
  };
  const pending = new Set<Promise<void>>();

  let context: BrowserContext | undefined;
  let navigationError: unknown;

  try {
    context = await chromium.launchPersistentContext(profileDir, {
      headless: options.headed === false,
      acceptDownloads: false,
    });

    const page = context.pages()[0] ?? (await context.newPage());
    await runCapture(page, responsesDir, options, responses, counters, pending);

    try {
      await page.goto(parsedUrl.href, {
        waitUntil: 'domcontentloaded',
        timeout: NAVIGATION_TIMEOUT_MS,
      });
    } catch (error) {
      navigationError = error;
    }

    await page.waitForTimeout(waitMs);
    await settlePending(pending);
  } finally {
    await settlePending(pending);
    await context?.close().catch(() => undefined);
    await settlePending(pending);
  }

  responses.sort((a, b) => a.file.localeCompare(b.file));

  await writeFile(
    join(captureDir, 'index.json'),
    `${JSON.stringify(
      {
        version: 1,
        platform: options.platform,
        sourceUrl: parsedUrl.href,
        capturedAt: startedAt.toISOString(),
        finishedAt: new Date().toISOString(),
        responseCount: responses.length,
        counters,
        responses,
      },
      null,
      2,
    )}\n`,
  );

  if (navigationError !== undefined) {
    throw new Error(
      `navigation failed after recording ${responses.length} response(s) in ${captureDir}: ${errorMessage(navigationError)}`,
    );
  }

  return { captureDir, responses, counters };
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

function getMany(args: CliArgs, name: string): string[] {
  return args.values.get(name) ?? [];
}

function usage(): string {
  return [
    'Usage: vpx tools/social-capture/record.ts --platform <tiktok|pinterest|reddit|instagram|youtube|x> --url <url> [options]',
    '',
    'Options:',
    '  --out <dir>        Raw capture root (default: .social-captures)',
    '  --profile <dir>    Persistent Chromium profile (default: <out>/profile)',
    '  --headed           Show the browser (default)',
    '  --headless         Run without a visible window',
    '  --wait-ms <ms>     Time to wait after navigation (default: 8000)',
    '  --allowlist <re>   Only record response URLs matching this regex (repeatable)',
    '  --help             Show this help',
  ].join('\n');
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(usage());
    return;
  }

  const args = parseArgs(
    argv,
    new Set(['platform', 'url', 'out', 'profile', 'headed', 'headless', 'wait-ms', 'allowlist']),
  );

  const platform = getOptional(args, 'platform');
  const url = getOptional(args, 'url');
  if (platform === undefined || url === undefined) {
    throw new Error(`--platform and --url are required\n\n${usage()}`);
  }
  if (!isSocialPlatform(platform)) {
    throw new Error(`unsupported platform: ${platform}`);
  }

  const waitRaw = getOptional(args, 'wait-ms');
  const waitMs = waitRaw === undefined ? DEFAULT_WAIT_MS : Number.parseInt(waitRaw, 10);
  if (!Number.isFinite(waitMs) || waitMs < 0) {
    throw new Error(`--wait-ms must be a non-negative number: ${waitRaw}`);
  }

  const allowlist = getMany(args, 'allowlist').map((source) => {
    try {
      return new RegExp(source);
    } catch {
      throw new Error(`invalid --allowlist regex: ${source}`);
    }
  });

  const result = await recordCapture({
    platform,
    url,
    outDir: getOptional(args, 'out'),
    profileDir: getOptional(args, 'profile'),
    headed: !args.flags.has('headless'),
    waitMs,
    allowlist,
  });

  console.log(`social-capture record: ${result.responses.length} JSON response(s)`);
  console.log(`  capture: ${result.captureDir}`);
  console.log(
    `  skipped: ${result.counters.skippedResource} non-JSON resources, ${result.counters.skippedNonJson} non-JSON bodies, ${result.counters.skippedOversized} oversized, ${result.counters.skippedAllowlist} allowlist, ${result.counters.skippedLimit} limit, ${result.counters.skippedFailed} failed`,
  );
  console.log('  next: sanitize a response into tests/fixtures/social/captured/<platform>/');
}

const entryPoint = process.argv[1];
if (entryPoint !== undefined && pathToFileURL(resolve(entryPoint)).href === import.meta.url) {
  main().catch((error: unknown) => {
    console.error(`social-capture record: ${errorMessage(error)}`);
    process.exitCode = 1;
  });
}
