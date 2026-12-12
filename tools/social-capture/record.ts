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
 *
 * Login-wait mode (`loginSelector` / `--login-selector`) opens the target
 * first so the user can sign in inside the persistent profile, waits for the
 * selector, then reopens the target. Capture starts only after login succeeds,
 * so auth responses are never written.
 */

/** Maximum accepted response body size: 5 MiB. */
export const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

/** Hard bound on responses recorded in one session. */
export const MAX_RESPONSES = 500;

const DEFAULT_WAIT_MS = 8_000;
const NAVIGATION_TIMEOUT_MS = 60_000;

/** Default time allowed for the user to finish logging in: 5 minutes. */
export const DEFAULT_LOGIN_TIMEOUT_MS = 300_000;

/** Hard bound on the interactive login wait: 30 minutes. */
export const MAX_LOGIN_TIMEOUT_MS = 1_800_000;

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
  /** CSS selector that appears once the user is logged in. Enables login-wait mode. */
  loginSelector?: string | undefined;
  /** How long to wait for `loginSelector`; defaults to 5 minutes, capped at 30. */
  loginTimeoutMs?: number | undefined;
}

export interface RecordResult {
  captureDir: string;
  responses: CapturedResponse[];
  counters: CaptureCounters;
}

export interface LoginWaitPlan {
  selector: string;
  timeoutMs: number;
}

export interface LoginTimeoutMessageInput {
  plan: LoginWaitPlan;
  profileDir: string;
  /** Cause of the first (uncaptured) login-pass navigation failure, if any. */
  loginNavigationError?: string | undefined;
  /** Playwright's wait error, if any. */
  waitError?: string | undefined;
}

/**
 * Composes the login-timeout error without touching a browser. The first-pass
 * navigation cause is included because that is often why the login selector
 * never appeared.
 */
export function composeLoginTimeoutMessage(input: LoginTimeoutMessageInput): string {
  const parts = [
    `login not detected within ${input.plan.timeoutMs} ms (selector: ${input.plan.selector}).`,
    `Log in inside the opened Chromium window before the wait ends; the persistent profile at ${input.profileDir} is preserved.`,
  ];

  if (input.loginNavigationError !== undefined && input.loginNavigationError.length > 0) {
    parts.push(`First-pass navigation failed: ${input.loginNavigationError}.`);
  }
  if (input.waitError !== undefined && input.waitError.length > 0) {
    parts.push(`Login wait error: ${input.waitError}`);
  }

  return parts.join(' ');
}

/**
 * Resolves whether a recording should wait for an interactive login and with
 * which selector/timeout. This is pure so argument validation and the wait
 * decision are unit-tested without a browser; the actual
 * `page.waitForSelector` call is the integration path.
 */
export function resolveLoginWait(
  loginSelector: string | undefined,
  loginTimeoutMs: number | undefined,
): LoginWaitPlan | undefined {
  const selector = loginSelector?.trim();
  if (selector === undefined || selector.length === 0) {
    return undefined;
  }

  const timeoutMs = loginTimeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_LOGIN_TIMEOUT_MS) {
    throw new Error(
      `--login-timeout-ms must be an integer between 1 and ${MAX_LOGIN_TIMEOUT_MS}: ${String(loginTimeoutMs)}`,
    );
  }

  return { selector, timeoutMs };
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
 * Blocks until the login selector appears. Playwright's wait is the integration
 * path; the local harness test exercises it with a real Chromium against a
 * throwaway HTTP server. No cookies, headers or request bodies are read or logged.
 */
async function waitForLogin(
  page: Page,
  plan: LoginWaitPlan,
  profileDir: string,
  loginNavigationError: string | undefined,
): Promise<void> {
  try {
    await page.waitForSelector(plan.selector, { timeout: plan.timeoutMs });
  } catch (error) {
    throw new Error(
      composeLoginTimeoutMessage({
        plan,
        profileDir,
        loginNavigationError,
        waitError: errorMessage(error),
      }),
    );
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

  const loginWait = resolveLoginWait(options.loginSelector, options.loginTimeoutMs);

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

    const navigate = async (): Promise<unknown> => {
      try {
        await page.goto(parsedUrl.href, {
          waitUntil: 'domcontentloaded',
          timeout: NAVIGATION_TIMEOUT_MS,
        });
        return undefined;
      } catch (error) {
        return error;
      }
    };

    if (loginWait !== undefined) {
      // First pass shows the site's login wall. Its responses and any navigation
      // failure are intentionally uncaptured; the failure only becomes context
      // for a login timeout.
      const loginNavigationError = await navigate();
      await waitForLogin(
        page,
        loginWait,
        profileDir,
        loginNavigationError === undefined ? undefined : errorMessage(loginNavigationError),
      );
    }

    // Attach capture only after login succeeds, but before reopening the target
    // so the target page's early JSON responses are recorded rather than lost.
    await runCapture(page, responsesDir, options, responses, counters, pending);

    // Only the final target navigation is fatal. A first-pass login error is
    // cleared by a successful login.
    navigationError = await navigate();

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

function parseRecordUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`invalid --url: ${value}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`--url must be http(s): ${value}`);
  }
  return url;
}

/** Parses `--login-timeout-ms`: positive integer ms, capped at 30 minutes. */
export function parseLoginTimeoutMs(value: string | undefined): number {
  if (value === undefined) {
    return DEFAULT_LOGIN_TIMEOUT_MS;
  }
  if (!/^\d+$/.test(value)) {
    throw new Error(
      `--login-timeout-ms must be an integer between 1 and ${MAX_LOGIN_TIMEOUT_MS}: ${value}`,
    );
  }
  const timeoutMs = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_LOGIN_TIMEOUT_MS) {
    throw new Error(
      `--login-timeout-ms must be an integer between 1 and ${MAX_LOGIN_TIMEOUT_MS}: ${value}`,
    );
  }
  return timeoutMs;
}

/**
 * Parses and validates recorder arguments without launching a browser.
 * `recordCapture` re-validates, so callers of the API get the same guarantees.
 */
export function parseRecordArgs(argv: readonly string[]): RecordOptions {
  const args = parseArgs(
    argv,
    new Set([
      'platform',
      'url',
      'out',
      'profile',
      'headed',
      'headless',
      'wait-ms',
      'allowlist',
      'login-selector',
      'login-timeout-ms',
    ]),
  );

  const platform = getOptional(args, 'platform');
  const url = getOptional(args, 'url');
  if (platform === undefined || url === undefined) {
    throw new Error(`--platform and --url are required\n\n${usage()}`);
  }
  if (!isSocialPlatform(platform)) {
    throw new Error(`unsupported platform: ${platform}`);
  }
  parseRecordUrl(url);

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

  if (args.flags.has('login-selector')) {
    throw new Error('--login-selector requires a value');
  }
  if (args.flags.has('login-timeout-ms')) {
    throw new Error('--login-timeout-ms requires a value');
  }

  const loginSelectorRaw = getOptional(args, 'login-selector');
  const loginSelector = loginSelectorRaw?.trim();
  if (loginSelector !== undefined && loginSelector.length === 0) {
    throw new Error('--login-selector must be a non-empty CSS selector');
  }
  const loginTimeoutRaw = getOptional(args, 'login-timeout-ms');
  if (loginSelector === undefined && loginTimeoutRaw !== undefined) {
    throw new Error('--login-timeout-ms requires --login-selector');
  }
  const loginTimeoutMs = parseLoginTimeoutMs(loginTimeoutRaw);

  const out = getOptional(args, 'out');
  const profile = getOptional(args, 'profile');

  return {
    platform,
    url,
    ...(out === undefined ? {} : { outDir: out }),
    ...(profile === undefined ? {} : { profileDir: profile }),
    headed: !args.flags.has('headless'),
    waitMs,
    allowlist,
    loginTimeoutMs,
    ...(loginSelector === undefined ? {} : { loginSelector }),
  };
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
    '  --login-selector <css>  Wait until this selector appears before recording',
    '  --login-timeout-ms <ms> Login wait timeout (default: 300000, max: 1800000)',
    '  --help             Show this help',
  ].join('\n');
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(usage());
    return;
  }

  const result = await recordCapture(parseRecordArgs(argv));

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
