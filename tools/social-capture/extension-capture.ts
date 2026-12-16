import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { chromium, type BrowserContext, type Page } from 'playwright';

import { REPO_ROOT, SOCIAL_PLATFORMS, isSocialPlatform, type SocialPlatform } from './manifest.ts';
import {
  DEFAULT_LOGIN_TIMEOUT_MS,
  MAX_LOGIN_TIMEOUT_MS,
  composeLoginTimeoutMessage,
  parseLoginTimeoutMs,
  resolveLoginWait,
  type LoginWaitPlan,
} from './record.ts';

/**
 * Real-extension hook recorder for login-required social pages.
 *
 * Unlike `record.ts`, which observes Playwright response events, this tool
 * loads the built MV3 extension in a persistent Chromium profile and records
 * the messages the extension's MAIN-world hook posts through
 * `window.postMessage`. That exercises the production capture path before
 * fixtures are sanitized.
 *
 * Privacy invariants:
 * - no cookie, request header or request body is read, printed or written;
 * - only the hook message fields are stored: url, status, contentType, body,
 *   pageUrl and capturedAt;
 * - the persistent profile keeps the user's login and is never deleted.
 *
 * The tool supports Playwright's bundled Chromium only. Branded Chrome no
 * longer honors `--load-extension` for unpacked builds; recording in real
 * Chrome requires loading the extension manually and exporting captures with a
 * separate debug-export feature (not implemented here).
 *
 * The init script sets `globalThis.__SOCIAL_CAPTURE_DEV__ = '1'`, the
 * documented development allowlist token. It only belongs in this local
 * fixture-recording tool; production capture must replace host-only matching
 * with endpoint patterns (see `apps/extension/src/runtime/social/allowlists.ts`).
 *
 * Run: vpx tools/social-capture/extension-capture.ts --platform youtube \
 *   --url 'https://www.youtube.com/results?search_query=ceramic+mug'
 */

/** Hook channel from `apps/extension/src/host/social/hook.ts` (duplicated to keep the
 * tools tsconfig free of DOM typings). */
export const SOCIAL_HOOK_CHANNEL = 'product-scout.social.v1';

/** Development allowlist token read by `apps/extension/src/runtime/social/allowlists.ts`. */
export const SOCIAL_CAPTURE_DEV_TOKEN = '1';

/** Maximum hook messages kept in the page between reads. */
export const MAX_HOOK_MESSAGES = 500;

/** Default wait after navigation and again after scrolling. */
export const DEFAULT_WAIT_MS = 15_000;

/** Default auto-scroll steps; the tool allows at most six. */
export const DEFAULT_SCROLL_STEPS = 2;

/** Hard bound on auto-scroll steps after the final navigation. */
export const MAX_SCROLL_STEPS = 6;

/** Default raw capture root, relative to the repository. */
export const DEFAULT_OUT_DIR = '.social-captures';

/** Default persistent profile, relative to the repository (gitignored). */
export const DEFAULT_EXTENSION_PROFILE_DIR = '.social-captures/extension-profile';

/** Loadable WXT build, relative to the repository root. */
export const EXTENSION_DIST_RELATIVE = join('apps', 'extension', 'dist', 'chrome-mv3');

/** Command shown when the loadable extension build is missing. */
export const EXTENSION_BUILD_COMMAND = 'pnpm --filter @product-scout/extension build';

const NAVIGATION_TIMEOUT_MS = 60_000;
const EXTENSION_READY_TIMEOUT_MS = 10_000;
const MIN_SCROLL_WAIT_MS = 2_000;
const MAX_SCROLL_WAIT_MS = 5_000;

/** Response hosts a platform page legitimately calls; subdomains included. */
export const PLATFORM_RESPONSE_HOSTS: Readonly<Record<SocialPlatform, string>> = {
  tiktok: 'tiktok.com',
  pinterest: 'pinterest.com',
  reddit: 'reddit.com',
  instagram: 'instagram.com',
  youtube: 'youtube.com',
  x: 'x.com',
};

export interface ExtensionCaptureOptions {
  platform: SocialPlatform;
  url: string;
  /** Persistent Chromium profile; defaults to `.social-captures/extension-profile`. */
  profileDir?: string | undefined;
  /** Raw capture root; defaults to `.social-captures`. */
  outDir?: string | undefined;
  /** CSS selector that only appears once the user is logged in. */
  loginSelector?: string | undefined;
  /** Interactive login wait; defaults to five minutes, capped at 30. */
  loginTimeoutMs: number;
  /** Wait after navigation and again after scrolling. */
  waitMs: number;
  /** Auto-scroll steps after the final navigation (0-6). */
  scroll: number;
  /** Interactive windows are headed; programmatic tests may pass false. */
  headed: boolean;
}

/** A hook message that passed the same structural checks as the extension bridge. */
export interface HookCaptureMessage {
  url: URL;
  status: number;
  contentType: string;
  body: unknown;
  pageUrl?: string;
  capturedAt: string;
}

export interface HookCaptureFilterResult {
  messages: HookCaptureMessage[];
  /** Candidate messages read from the page, valid or not. */
  received: number;
  invalid: number;
  wrongHost: number;
}

export interface HookCaptureDedupeResult {
  messages: HookCaptureMessage[];
  duplicates: number;
}

export interface ExtensionResponseRef {
  file: string;
  url: string;
  status: number;
  contentType: string;
  capturedAt: string;
  bytes: number;
  sha256: string;
}

export interface ExtensionCaptureCounters {
  /** Hook messages read from the page. */
  received: number;
  invalid: number;
  /** Messages from a different host than the requested platform. */
  wrongHost: number;
  duplicates: number;
  /** Response files written. */
  captured: number;
}

export interface ExtensionCaptureIndex {
  version: 1;
  platform: SocialPlatform;
  sourceUrl: string;
  finalUrl: string;
  capturedAt: string;
  finishedAt: string;
  responseCount: number;
  counters: ExtensionCaptureCounters;
  endpoints: { path: string; count: number }[];
  warnings: string[];
  responses: ExtensionResponseRef[];
}

export interface ExtensionCaptureIndexInput {
  platform: SocialPlatform;
  requestedUrl: string;
  finalUrl: string;
  startedAt: string;
  finishedAt: string;
  counters: ExtensionCaptureCounters;
  endpoints: readonly { path: string; count: number }[];
  warnings: readonly string[];
  responses: readonly ExtensionResponseRef[];
}

export interface ExtensionCaptureResult {
  captureDir: string;
  profileDir: string;
  index: ExtensionCaptureIndex;
  counters: ExtensionCaptureCounters;
}

export interface InitScriptOptions {
  channel?: string;
  maxMessages?: number;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function hostMatches(hostname: string, domain: string): boolean {
  const host = hostname.toLowerCase();
  return host === domain || host.endsWith(`.${domain}`);
}

/** Whether a response URL belongs to the requested platform. */
export function isPlatformResponseUrl(url: URL, platform: SocialPlatform): boolean {
  return url.protocol === 'https:' && hostMatches(url.hostname, PLATFORM_RESPONSE_HOSTS[platform]);
}

/**
 * Validates the interactive target. The extension only injects into the six
 * social hosts, so a foreign URL would record nothing and is rejected instead.
 */
export function parseExtensionTarget(platform: SocialPlatform, rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error(`--url must be an absolute http(s) URL: ${rawUrl}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`--url must be http(s): ${rawUrl}`);
  }
  if (!hostMatches(url.hostname, PLATFORM_RESPONSE_HOSTS[platform])) {
    throw new Error(
      `--url is not a ${platform} page (expected ${PLATFORM_RESPONSE_HOSTS[platform]}): ${rawUrl}`,
    );
  }
  return url;
}

/**
 * Locates the unpacked MV3 build. A stale or missing build is the most common
 * reason the hook never appears, so it fails before Chromium starts.
 */
export function resolveExtensionDist(root: string = REPO_ROOT): string {
  const dist = join(root, EXTENSION_DIST_RELATIVE);
  if (!existsSync(join(dist, 'manifest.json'))) {
    throw new Error(`extension build not found at ${dist}. Run: ${EXTENSION_BUILD_COMMAND}`);
  }
  return dist;
}

function parseNonNegativeInteger(value: string, name: string): number {
  if (!/^\d+$/.test(value)) {
    throw new Error(`--${name} must be a non-negative integer: ${value}`);
  }
  const parsed = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`--${name} must be a non-negative integer: ${value}`);
  }
  return parsed;
}

/** Parses `--scroll`: an integer in [0, 6], defaulting to 2. */
export function parseScrollSteps(value: string | undefined): number {
  if (value === undefined) {
    return DEFAULT_SCROLL_STEPS;
  }
  if (!/^\d+$/.test(value)) {
    throw new Error(`--scroll must be an integer between 0 and ${MAX_SCROLL_STEPS}: ${value}`);
  }
  const steps = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(steps) || steps < 0 || steps > MAX_SCROLL_STEPS) {
    throw new Error(`--scroll must be an integer between 0 and ${MAX_SCROLL_STEPS}: ${value}`);
  }
  return steps;
}

function addValue(values: Map<string, string>, name: string, value: string): void {
  if (values.has(name)) {
    throw new Error(`--${name} may be given only once`);
  }
  values.set(name, value);
}

function requireValue(values: Map<string, string>, name: string): string {
  const value = values.get(name);
  if (value === undefined) {
    throw new Error(`--${name} is required`);
  }
  return value;
}

/**
 * Parses and validates extension recorder arguments. Throws a plain Error on
 * any tool error; main turns it into a non-zero exit.
 */
export function parseExtensionCaptureArgs(argv: readonly string[]): ExtensionCaptureOptions {
  const values = new Map<string, string>();
  const allowed = new Set([
    'platform',
    'url',
    'profile',
    'login-selector',
    'login-timeout-ms',
    'wait-ms',
    'scroll',
    'out',
  ]);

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
      addValue(values, name, withoutPrefix.slice(equals + 1));
      continue;
    }

    const next = argv[index + 1];
    if (next === undefined || next.startsWith('--')) {
      throw new Error(`--${name} requires a value`);
    }
    addValue(values, name, next);
    index += 1;
  }

  const rawPlatform = requireValue(values, 'platform');
  if (!isSocialPlatform(rawPlatform)) {
    throw new Error(
      `unsupported platform: ${rawPlatform} (expected ${SOCIAL_PLATFORMS.join('|')})`,
    );
  }

  const rawUrl = requireValue(values, 'url');
  parseExtensionTarget(rawPlatform, rawUrl);

  const waitRaw = values.get('wait-ms');
  const waitMs =
    waitRaw === undefined ? DEFAULT_WAIT_MS : parseNonNegativeInteger(waitRaw, 'wait-ms');

  const scroll = parseScrollSteps(values.get('scroll'));

  const loginSelector = nonEmpty(values.get('login-selector'));
  if (values.has('login-selector') && loginSelector === undefined) {
    throw new Error('--login-selector must be a non-empty CSS selector');
  }
  const loginTimeoutRaw = values.get('login-timeout-ms');
  if (loginSelector === undefined && loginTimeoutRaw !== undefined) {
    throw new Error('--login-timeout-ms requires --login-selector');
  }
  const loginTimeoutMs = parseLoginTimeoutMs(loginTimeoutRaw);
  // Reuse the recorder's login-wait validation (positive integer, 30 minute cap).
  resolveLoginWait(loginSelector, loginTimeoutMs);

  const profileDir = nonEmpty(values.get('profile'));
  if (values.has('profile') && profileDir === undefined) {
    throw new Error('--profile must be a directory path');
  }
  const outDir = nonEmpty(values.get('out'));
  if (values.has('out') && outDir === undefined) {
    throw new Error('--out must be a directory path');
  }

  return {
    platform: rawPlatform,
    url: rawUrl,
    ...(profileDir === undefined ? {} : { profileDir }),
    ...(outDir === undefined ? {} : { outDir }),
    ...(loginSelector === undefined ? {} : { loginSelector }),
    loginTimeoutMs,
    waitMs,
    scroll,
    headed: true,
  };
}

/**
 * Generates the MAIN-world init script: the development allowlist token plus a
 * bounded collector for hook messages. It stores only the documented fields,
 * and a malformed message is ignored rather than breaking the listener.
 */
export function buildInitScriptContent(options: InitScriptOptions = {}): string {
  const channel = options.channel ?? SOCIAL_HOOK_CHANNEL;
  if (channel.trim().length === 0) {
    throw new Error('hook channel must be a non-empty string');
  }
  const maxMessages = options.maxMessages ?? MAX_HOOK_MESSAGES;
  if (!Number.isSafeInteger(maxMessages) || maxMessages < 1) {
    throw new Error('max hook messages must be a positive integer');
  }

  return `(() => {
  const scope = globalThis;
  // Development-only allowlist token, documented in social/allowlists.ts.
  scope.__SOCIAL_CAPTURE_DEV__ = ${JSON.stringify(SOCIAL_CAPTURE_DEV_TOKEN)};
  const captured = [];
  scope.__socialHookCaptured = captured;
  scope.addEventListener('message', (event) => {
    try {
      const data = event && event.data;
      if (!data || typeof data !== 'object' || data.channel !== ${JSON.stringify(channel)}) {
        return;
      }
      if (captured.length >= ${maxMessages}) {
        return;
      }
      captured.push({
        url: data.url,
        status: data.status,
        contentType: data.contentType,
        body: data.body,
        pageUrl: data.pageUrl,
        capturedAt: data.capturedAt,
      });
    } catch {
      // A malformed message must never break the page or the listener.
    }
  });
})();`;
}

/** Reads the collector array without touching cookies, headers or requests. */
export async function readHookCaptures(page: Page): Promise<unknown[]> {
  return page.evaluate((): unknown[] => {
    const captured = (globalThis as { __socialHookCaptured?: unknown }).__socialHookCaptured;
    return Array.isArray(captured) ? (captured as unknown[]) : [];
  });
}

function serializableBody(value: unknown): string | undefined {
  try {
    return JSON.stringify(value);
  } catch {
    return undefined;
  }
}

/**
 * Validates one collector entry. The channel was checked before the collector
 * stored it; the page can still forge `postMessage` traffic, so every field
 * here is untrusted and re-validated.
 */
export function parseHookCaptureMessage(value: unknown): HookCaptureMessage | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const rawUrl = value['url'];
  if (typeof rawUrl !== 'string' || rawUrl.length === 0) {
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:') {
    return undefined;
  }

  const status = value['status'];
  if (typeof status !== 'number' || !Number.isInteger(status) || status < 100 || status > 599) {
    return undefined;
  }

  const contentType = value['contentType'];
  if (typeof contentType !== 'string' || contentType.length === 0) {
    return undefined;
  }

  const capturedAt = value['capturedAt'];
  if (typeof capturedAt !== 'string' || Number.isNaN(Date.parse(capturedAt))) {
    return undefined;
  }

  const body = value['body'];
  if (body === undefined || serializableBody(body) === undefined) {
    return undefined;
  }

  const pageUrl = nonEmpty(typeof value['pageUrl'] === 'string' ? value['pageUrl'] : undefined);

  return {
    url,
    status,
    contentType,
    body,
    ...(pageUrl === undefined ? {} : { pageUrl }),
    capturedAt,
  };
}

/** Keeps valid messages from the requested platform host and counts rejects. */
export function filterHookCaptures(
  values: readonly unknown[],
  platform: SocialPlatform,
): HookCaptureFilterResult {
  const messages: HookCaptureMessage[] = [];
  let invalid = 0;
  let wrongHost = 0;

  for (const value of values) {
    const message = parseHookCaptureMessage(value);
    if (message === undefined) {
      invalid += 1;
      continue;
    }
    if (!isPlatformResponseUrl(message.url, platform)) {
      wrongHost += 1;
      continue;
    }
    messages.push(message);
  }

  return { messages, received: values.length, invalid, wrongHost };
}

/** SHA-256 of the JSON body; the dedupe key's body component. */
export function hookBodyHash(body: unknown): string {
  return createHash('sha256')
    .update(serializableBody(body) ?? '[unserializable]')
    .digest('hex');
}

/** De-duplicates by `url + status + body hash`, preserving first-seen order. */
export function dedupeHookCaptures(
  messages: readonly HookCaptureMessage[],
): HookCaptureDedupeResult {
  const seen = new Set<string>();
  const unique: HookCaptureMessage[] = [];
  let duplicates = 0;

  for (const message of messages) {
    const key = `${message.url.href}\0${message.status}\0${hookBodyHash(message.body)}`;
    if (seen.has(key)) {
      duplicates += 1;
      continue;
    }
    seen.add(key);
    unique.push(message);
  }

  return { messages: unique, duplicates };
}

/** Endpoint path counts for the index and terminal summary. */
export function countEndpoints(
  messages: readonly HookCaptureMessage[],
): { path: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const message of messages) {
    const path = message.url.pathname.length > 0 ? message.url.pathname : '/';
    counts.set(path, (counts.get(path) ?? 0) + 1);
  }

  return [...counts.entries()]
    .map(([path, count]) => ({ path, count }))
    .sort((left, right) => left.path.localeCompare(right.path));
}

/** ISO timestamp with characters that are safe in a directory name. */
export function timestampForDirectory(date: Date): string {
  return date.toISOString().replace(/[:.]/g, '-');
}

/** `<out>/<platform>/<timestamp>` for one recording session. */
export function extensionCaptureDirectory(
  outDir: string,
  platform: SocialPlatform,
  startedAt: Date,
): string {
  return join(outDir, platform, timestampForDirectory(startedAt));
}

/** `0001.json` ... `9999.json`. */
export function responseFileName(index: number): string {
  if (!Number.isSafeInteger(index) || index < 1 || index > 9999) {
    throw new Error(`response file index must be between 1 and 9999: ${String(index)}`);
  }
  return `${String(index).padStart(4, '0')}.json`;
}

/** Serializes a response file; headers and cookies are never included. */
export function serializeResponseFile(message: HookCaptureMessage): string {
  return `${JSON.stringify(
    {
      url: message.url.href,
      status: message.status,
      contentType: message.contentType,
      capturedAt: message.capturedAt,
      body: message.body,
    },
    null,
    2,
  )}\n`;
}

/** Builds the raw capture index consumed by `sanitize.ts`. */
export function buildExtensionCaptureIndex(
  input: ExtensionCaptureIndexInput,
): ExtensionCaptureIndex {
  const warnings: string[] = [];
  const seenWarnings = new Set<string>();
  for (const raw of input.warnings) {
    const warning = raw.trim();
    if (warning.length === 0 || seenWarnings.has(warning)) {
      continue;
    }
    seenWarnings.add(warning);
    warnings.push(warning);
  }

  return {
    version: 1,
    platform: input.platform,
    sourceUrl: input.requestedUrl,
    finalUrl: input.finalUrl,
    capturedAt: input.startedAt,
    finishedAt: input.finishedAt,
    responseCount: input.responses.length,
    counters: { ...input.counters },
    endpoints: input.endpoints.map((entry) => ({ ...entry })),
    warnings,
    responses: input.responses.map((entry) => ({ ...entry })),
  };
}

/** Non-negative scroll delay in [2s, 5s], injectable for deterministic tests. */
export function scrollJitterMs(random: () => number = Math.random): number {
  const sample = random();
  const bounded = Number.isFinite(sample) ? Math.min(1, Math.max(0, sample)) : 0;
  return MIN_SCROLL_WAIT_MS + Math.floor(bounded * (MAX_SCROLL_WAIT_MS - MIN_SCROLL_WAIT_MS));
}

interface EvaluationDocument {
  body?: { scrollHeight?: number };
  documentElement?: { scrollHeight?: number };
}

async function scrollToBottom(page: Page): Promise<void> {
  await page.evaluate(() => {
    const view = globalThis as {
      document?: EvaluationDocument;
      scrollTo?: (x: number, y: number) => void;
    };
    const target = Math.max(
      view.document?.body?.scrollHeight ?? 0,
      view.document?.documentElement?.scrollHeight ?? 0,
    );
    view.scrollTo?.(0, target);
  });
}

/** Signals used to decide whether the built extension actually loaded. */
export interface ExtensionWorkerProbe {
  /** MV3 service workers visible immediately after launch. */
  serviceWorkers: number;
  /** Whether a service worker appeared during the bounded wait. */
  appeared: boolean;
}

/**
 * The extension is loaded only when its MV3 service worker is already present
 * or appears within the bounded wait. Without it the content scripts may never
 * run, so recording would silently produce zero responses.
 */
export function isExtensionWorkerPresent(probe: ExtensionWorkerProbe): boolean {
  return probe.serviceWorkers > 0 || probe.appeared;
}

/** Waits briefly for the extension's MV3 service worker after launch. */
async function waitForExtensionWorker(context: BrowserContext): Promise<ExtensionWorkerProbe> {
  const serviceWorkers = context.serviceWorkers().length;
  if (serviceWorkers > 0) {
    return { serviceWorkers, appeared: false };
  }
  try {
    await context.waitForEvent('serviceworker', { timeout: EXTENSION_READY_TIMEOUT_MS });
    return { serviceWorkers: 0, appeared: true };
  } catch {
    return { serviceWorkers: 0, appeared: false };
  }
}

function composeLoginContinuesMessage(plan: LoginWaitPlan, captures: number): string {
  return `login not detected within ${plan.timeoutMs} ms (selector: ${plan.selector}); continuing because ${captures} platform response(s) were already captured without it.`;
}

async function writeResponseFiles(
  responsesDir: string,
  messages: readonly HookCaptureMessage[],
): Promise<ExtensionResponseRef[]> {
  const responses: ExtensionResponseRef[] = [];

  for (const [index, message] of messages.entries()) {
    const file = responseFileName(index + 1);
    const serialized = serializeResponseFile(message);
    const bytes = Buffer.from(serialized, 'utf8');
    await writeFile(join(responsesDir, file), bytes);
    responses.push({
      file: `responses/${file}`,
      url: message.url.href,
      status: message.status,
      contentType: message.contentType,
      capturedAt: message.capturedAt,
      bytes: bytes.byteLength,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    });
  }

  return responses;
}

/**
 * Opens the built extension in a persistent headed profile, optionally waits
 * for an interactive login, records hook messages, and writes the raw capture.
 *
 * Only a missing build, a failed final navigation, an unreadable page or a
 * login timeout without any captures is fatal; an empty but valid recording
 * exits zero.
 */
export async function runExtensionCapture(
  options: ExtensionCaptureOptions,
): Promise<ExtensionCaptureResult> {
  if (!isSocialPlatform(options.platform)) {
    throw new Error(`unsupported platform: ${String(options.platform)}`);
  }
  const target = parseExtensionTarget(options.platform, options.url);
  if (
    !Number.isInteger(options.scroll) ||
    options.scroll < 0 ||
    options.scroll > MAX_SCROLL_STEPS
  ) {
    throw new Error(`--scroll must be an integer between 0 and ${MAX_SCROLL_STEPS}`);
  }
  if (!Number.isSafeInteger(options.waitMs) || options.waitMs < 0) {
    throw new Error(`--wait-ms must be a non-negative integer: ${String(options.waitMs)}`);
  }
  const loginWait = resolveLoginWait(options.loginSelector, options.loginTimeoutMs);
  const extensionDist = resolveExtensionDist();

  const outRoot =
    options.outDir === undefined ? join(REPO_ROOT, DEFAULT_OUT_DIR) : resolve(options.outDir);
  const profileDir =
    options.profileDir === undefined
      ? join(REPO_ROOT, DEFAULT_EXTENSION_PROFILE_DIR)
      : resolve(options.profileDir);

  const startedAt = new Date();
  await mkdir(profileDir, { recursive: true });

  const warnings: string[] = [];
  let context: BrowserContext | undefined;
  let raw: unknown[] = [];
  let finalUrl = target.href;

  try {
    try {
      context = await chromium.launchPersistentContext(profileDir, {
        headless: options.headed === false,
        acceptDownloads: false,
        args: [`--disable-extensions-except=${extensionDist}`, `--load-extension=${extensionDist}`],
      });
    } catch (error) {
      throw new Error(
        `failed to launch Chromium with profile ${profileDir}: ${errorMessage(error)}`,
      );
    }

    await context.addInitScript({ content: buildInitScriptContent() });

    const worker = await waitForExtensionWorker(context);
    if (!isExtensionWorkerPresent(worker)) {
      throw new Error(
        `extension did not load: no MV3 service worker appeared within ${EXTENSION_READY_TIMEOUT_MS} ms. Rebuild with: ${EXTENSION_BUILD_COMMAND}. This tool requires Playwright's bundled Chromium; real Chrome needs manual extension loading and debug export.`,
      );
    }

    const [existingPage] = context.pages();
    const page = existingPage ?? (await context.newPage());

    const navigate = async (): Promise<void> => {
      await page.goto(target.href, {
        waitUntil: 'domcontentloaded',
        timeout: NAVIGATION_TIMEOUT_MS,
      });
    };

    if (loginWait !== undefined) {
      // The first pass only gives the user a window to sign in. Its hook
      // traffic is read only to decide whether a login timeout is fatal.
      let loginNavigationError: string | undefined;
      try {
        await navigate();
      } catch (error) {
        loginNavigationError = errorMessage(error);
      }

      try {
        await page.waitForSelector(loginWait.selector, { timeout: loginWait.timeoutMs });
      } catch (error) {
        let duringLogin: unknown[] = [];
        try {
          duringLogin = await readHookCaptures(page);
        } catch {
          duringLogin = [];
        }
        const filtered = filterHookCaptures(duringLogin, options.platform);
        if (filtered.messages.length === 0) {
          throw new Error(
            composeLoginTimeoutMessage({
              plan: loginWait,
              profileDir,
              ...(loginNavigationError === undefined ? {} : { loginNavigationError }),
              waitError: errorMessage(error),
            }),
          );
        }
        warnings.push(composeLoginContinuesMessage(loginWait, filtered.messages.length));
      }
    }

    try {
      await navigate();
    } catch (error) {
      throw new Error(`navigation failed for ${target.href}: ${errorMessage(error)}`);
    }

    await page.waitForTimeout(options.waitMs);

    for (let step = 0; step < options.scroll; step += 1) {
      try {
        await scrollToBottom(page);
      } catch (error) {
        warnings.push(`scroll step ${step + 1} failed: ${errorMessage(error)}`);
        break;
      }
      await page.waitForTimeout(scrollJitterMs());
    }

    await page.waitForTimeout(options.waitMs);
    finalUrl = page.url();

    try {
      raw = await readHookCaptures(page);
    } catch (error) {
      throw new Error(`failed to read hook captures from ${finalUrl}: ${errorMessage(error)}`);
    }
  } finally {
    await context?.close().catch(() => undefined);
  }

  const filtered = filterHookCaptures(raw, options.platform);
  const deduped = dedupeHookCaptures(filtered.messages);
  const counters: ExtensionCaptureCounters = {
    received: filtered.received,
    invalid: filtered.invalid,
    wrongHost: filtered.wrongHost,
    duplicates: deduped.duplicates,
    captured: deduped.messages.length,
  };

  const captureDir = extensionCaptureDirectory(outRoot, options.platform, startedAt);
  const responsesDir = join(captureDir, 'responses');
  await mkdir(responsesDir, { recursive: true });
  const responses = await writeResponseFiles(responsesDir, deduped.messages);

  const index = buildExtensionCaptureIndex({
    platform: options.platform,
    requestedUrl: options.url,
    finalUrl,
    startedAt: startedAt.toISOString(),
    finishedAt: new Date().toISOString(),
    counters,
    endpoints: countEndpoints(deduped.messages),
    warnings,
    responses,
  });

  await writeFile(join(captureDir, 'index.json'), `${JSON.stringify(index, null, 2)}\n`);

  return { captureDir, profileDir, index, counters };
}

/**
 * Origin plus pathname only. Query strings and fragments can carry tokens, so
 * they never reach the terminal even though raw URLs stay in local responses.
 */
export function redactUrlForDisplay(value: string): string {
  try {
    const url = new URL(value);
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      const path = url.pathname.length > 0 ? url.pathname : '/';
      return `${url.origin}${path}`;
    }
  } catch {
    // Fall through to string stripping for non-URL display values.
  }

  const [withoutFragment] = value.split('#');
  const [withoutQuery] = (withoutFragment ?? value).split('?');
  return withoutQuery ?? value;
}

/** Compact terminal summary with counts and endpoint paths. */
export function formatExtensionCaptureSummary(result: ExtensionCaptureResult): string {
  const { index, counters } = result;
  const displayUrl = redactUrlForDisplay(index.sourceUrl);
  const displayFinalUrl = redactUrlForDisplay(index.finalUrl);
  const lines: string[] = [
    `social-capture extension-record: ${index.platform}`,
    `  url: ${displayUrl}`,
  ];
  if (displayFinalUrl !== displayUrl) {
    lines.push(`  final url: ${displayFinalUrl}`);
  }
  lines.push(`  profile: ${result.profileDir}`);
  lines.push(`  capture: ${result.captureDir}`);
  lines.push(
    `  hook messages: ${counters.received} received (${counters.invalid} invalid, ${counters.wrongHost} other host)`,
  );
  lines.push(`  responses: ${counters.captured} written (${counters.duplicates} duplicate)`);
  if (index.endpoints.length === 0) {
    lines.push('  endpoints: none');
  } else {
    lines.push(
      `  endpoints: ${index.endpoints.map((entry) => `${entry.path} x${entry.count}`).join(', ')}`,
    );
  }
  for (const warning of index.warnings) {
    lines.push(`  warning: ${warning}`);
  }
  lines.push(
    '  next: sanitize one response with vpx tools/social-capture/sanitize.ts --capture <dir> --kind <search|detail|comments>',
  );
  return lines.join('\n');
}

function usage(): string {
  return [
    'Usage: vpx tools/social-capture/extension-capture.ts --platform <tiktok|pinterest|reddit|instagram|youtube|x> --url <url> [options]',
    '',
    'Loads the built extension (apps/extension/dist/chrome-mv3) in a persistent',
    'headed Playwright Chromium profile and records the MAIN-world hook messages',
    'it posts. This tool supports the bundled Playwright Chromium only; branded',
    'Chrome no longer honors --load-extension for unpacked builds and needs manual',
    'extension loading plus the separate debug-export feature.',
    '',
    'Options:',
    `  --profile <dir>         Persistent Chromium profile (default: ${DEFAULT_EXTENSION_PROFILE_DIR})`,
    '  --login-selector <css>  Wait for this selector, then reopen the target',
    `  --login-timeout-ms <ms> Login wait timeout (default: ${DEFAULT_LOGIN_TIMEOUT_MS}, max: ${MAX_LOGIN_TIMEOUT_MS})`,
    `  --wait-ms <ms>          Wait after navigation and after scrolling (default: ${DEFAULT_WAIT_MS})`,
    `  --scroll <n>            Scroll steps after the final navigation (default: ${DEFAULT_SCROLL_STEPS}, max: ${MAX_SCROLL_STEPS})`,
    `  --out <dir>             Raw capture root (default: ${DEFAULT_OUT_DIR})`,
    '  --help                  Show this help',
    '',
    'The profile is preserved on every exit path. Cookies, request headers and',
    'request bodies are never read or written.',
  ].join('\n');
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(usage());
    return;
  }

  const options = parseExtensionCaptureArgs(argv);
  const result = await runExtensionCapture(options);
  console.log(formatExtensionCaptureSummary(result));

  if (result.counters.captured === 0) {
    console.log(
      '  note: no matching responses were captured; this is not an error. Log in with --login-selector and check the extension build.',
    );
  }
}

const entryPoint = process.argv[1];
if (entryPoint !== undefined && pathToFileURL(resolve(entryPoint)).href === import.meta.url) {
  main().catch((error: unknown) => {
    console.error(`social-capture extension-record: ${errorMessage(error)}`);
    process.exitCode = 1;
  });
}
