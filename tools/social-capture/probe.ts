import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { SocialCaptureComment, SocialCaptureRecord } from '@openscout/contracts';
import { chromium, type Browser, type BrowserContext, type Page, type Response } from 'playwright';

import { createPinterestAdapter } from '../../apps/extension/src/platforms/pinterest/adapter.ts';
import { createTiktokAdapter } from '../../apps/extension/src/platforms/tiktok/adapter.ts';
import type {
  SocialAdapterCapabilities,
  SocialObservationSource,
  SocialPageKind,
  SocialPlatformAdapter,
} from '@openscout/contracts';
import { createXAdapter } from '../../apps/extension/src/platforms/x/adapter.ts';
import { createYoutubeAdapter } from '../../apps/extension/src/platforms/youtube/adapter.ts';
import { readEmbeddedSnapshot } from '../../apps/extension/src/runtime/social/snapshot.ts';

/**
 * Playwright live probe for the social adapters.
 *
 * A fresh headless Chromium context (no stored logins, no cookies) opens one
 * public search/detail URL. Responses matching the adapter's allowlist are
 * parsed, normalized with the same minimal context the adapter tests use, and
 * reported as post/comment counts plus field coverage. The probe never clicks
 * and never follows a link: it opens exactly the requested URL, which may be a
 * search page or an explicit detail page. It never bypasses a login wall or
 * captcha; it reports the block and stops scrolling.
 *
 * A readable page with zero captures is a valid result, not a tool error. Only
 * unusable arguments, a missing browser, or a run that yielded no DOM signals
 * and no response events (reported as `readable: false`) exit non-zero.
 *
 * Run: vpx tools/social-capture/probe.ts --platform tiktok --url <url>
 */

/** Platforms whose adapters exist and can be probed. */
export const PROBE_PLATFORMS = ['tiktok', 'pinterest', 'youtube', 'x'] as const;

export type ProbePlatform = (typeof PROBE_PLATFORMS)[number];

/** Default auto-scroll steps after the page settles. */
export const DEFAULT_SCROLL_STEPS = 2;

/** Probe-only auto-scroll cap; the extension session controller allows 20. */
export const MAX_SCROLL_STEPS = 6;

/** Maximum accepted response body size: 5 MiB (design §5.2). */
export const MAX_PROBE_RESPONSE_BYTES = 5 * 1024 * 1024;

/** Hard bound on matching responses inspected in one probe. */
export const MAX_PROBE_RESPONSES = 200;

/** Maximum characters read from the page body to detect a wall or captcha. */
const MAX_PAGE_TEXT_CHARS = 200_000;

const NAVIGATION_TIMEOUT_MS = 60_000;
const INITIAL_WAIT_MS = 4_000;
const MIN_SCROLL_WAIT_MS = 2_000;
const MAX_SCROLL_WAIT_MS = 5_000;

/** Posts coverage fields reported per probe (design §12.3). */
export const COVERAGE_FIELDS = [
  'title',
  'text',
  'author',
  'metrics',
  'media',
  'publishedAt',
  'productLinks',
] as const;

export type CoverageField = (typeof COVERAGE_FIELDS)[number];

export type BlockedKind = 'login' | 'captcha' | 'unknown';

export interface ProbeOptions {
  platform: ProbePlatform;
  url: string;
  scroll: number;
  out?: string;
}

export interface ResponseCounters {
  /** Responses observed on the page, matching or not. */
  seen: number;
  /** Responses that matched the adapter's endpoint allowlist. */
  matched: number;
  /** Matching JSON bodies successfully parsed and normalized later. */
  parsed: number;
  skippedNonJson: number;
  /** Matching JSON content whose body was empty or not parseable JSON. */
  skippedInvalidJson: number;
  skippedOversized: number;
  skippedLimit: number;
  skippedFailed: number;
}

export interface CoverageFieldSummary {
  count: number;
  total: number;
  ratio: number;
}

export type ProbeCoverage = Record<CoverageField, CoverageFieldSummary>;

export interface ProbePageInfo {
  kind: SocialPageKind;
  title?: string;
  documentStatus?: number;
}

export interface ProbeReport {
  version: 1;
  platform: ProbePlatform;
  requestedUrl: string;
  finalUrl: string;
  startedAt: string;
  finishedAt: string;
  scrollSteps: number;
  /**
   * Whether the run observed DOM page signals or at least one response event.
   * A readable page may still have zero captures; an unreadable run exits 1.
   */
  readable: boolean;
  blocked?: BlockedKind;
  page: ProbePageInfo;
  adapter: {
    platform: ProbePlatform;
    version: string;
    capabilities: SocialAdapterCapabilities;
  };
  responses: ResponseCounters;
  matchedEndpoints: { path: string; count: number }[];
  posts: number;
  comments: number;
  duplicatePosts: number;
  duplicateComments: number;
  coverage: ProbeCoverage;
  warnings: string[];
  /** Total warnings produced before de-duplication and truncation. */
  warningCount: number;
}

export interface ProbeReportInput {
  platform: ProbePlatform;
  requestedUrl: string;
  finalUrl: string;
  startedAt: string;
  finishedAt: string;
  scrollSteps: number;
  readable: boolean;
  pageKind: SocialPageKind;
  pageTitle?: string;
  documentStatus?: number;
  blocked?: BlockedKind;
  adapter: ProbeReport['adapter'];
  responses: ResponseCounters;
  matchedEndpoints: Readonly<Record<string, number>>;
  posts: readonly SocialCaptureRecord[];
  comments: readonly SocialCaptureComment[];
  warnings: readonly string[];
}

export interface CapturedProbeResponse {
  url: URL;
  body: unknown;
  capturedAt: string;
  source?: SocialObservationSource;
}

export interface NormalizedProbeResponses {
  posts: SocialCaptureRecord[];
  comments: SocialCaptureComment[];
  warnings: string[];
}

export interface DedupeResult<T> {
  records: T[];
  duplicates: number;
}

export interface BlockedSignals {
  finalUrl?: string;
  title?: string;
  bodyText?: string;
  documentStatus?: number;
}

const ADAPTER_FACTORIES: Readonly<Record<ProbePlatform, () => SocialPlatformAdapter>> = {
  pinterest: createPinterestAdapter,
  tiktok: createTiktokAdapter,
  x: createXAdapter,
  youtube: createYoutubeAdapter,
};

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

const CAPTCHA_URL_PATTERN =
  /\/captcha\b|\/challenge\b|\/verify\b|captcha-delivery\.com|\/px\/captcha/i;
const CAPTCHA_TEXT_PATTERN =
  /\bcaptcha\b|verify (?:that )?you(?:'re| are) (?:a )?human|are you a robot|unusual traffic|security check|complete the (?:security )?challenge|human verification|robot check/i;

const LOGIN_URL_PATTERN =
  /\/(?:login|signin|sign_in|checkpoint)\b|\/i\/flow\/login\b|accounts\.google\.com|login\.(?:tiktok|pinterest)\./i;
const LOGIN_TEXT_PATTERN =
  /log ?in to (?:continue|see|view|search|watch)|sign ?in to (?:continue|see|view|search|watch|x|twitter)\b|you (?:must|need to) (?:be )?(?:logged|signed) in|please (?:log|sign) in|join [a-z0-9.@_-]+ to (?:see|view)|登录后|请先登录|登入以(?:繼續|继续)/i;

const UNKNOWN_BLOCK_STATUSES = new Set([401, 403, 429]);
const UNKNOWN_BLOCK_TEXT_PATTERN =
  /too many requests|rate limit|access denied|request blocked|temporarily blocked|something went wrong|try again later|checking your browser|enable javascript and cookies|access to this page has been denied|request unsuccessful/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function nonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isJsonContentType(value: string): boolean {
  const base = value.split(';')[0]?.trim().toLowerCase() ?? '';
  return base.includes('json') && base !== 'text/event-stream';
}

function isProbePlatform(value: unknown): value is ProbePlatform {
  return typeof value === 'string' && (PROBE_PLATFORMS as readonly string[]).includes(value);
}

/** Returns a fresh adapter instance for a supported probe platform. */
export function adapterForPlatform(platform: ProbePlatform): SocialPlatformAdapter {
  return ADAPTER_FACTORIES[platform]();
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

/** Parses an absolute http(s) URL, throwing a useful CLI error otherwise. */
export function parseHttpUrl(value: string, label = '--url'): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${label} must be an absolute http(s) URL: ${value}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`${label} must be http(s): ${value}`);
  }
  return url;
}

function parseScrollSteps(value: string | undefined): number {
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

/**
 * Parses and validates probe arguments. Throws a plain Error for any tool
 * error; main turns it into a non-zero exit without creating a report.
 */
export function parseProbeArgs(argv: readonly string[]): ProbeOptions {
  const values = new Map<string, string>();
  const allowed = new Set(['platform', 'url', 'scroll', 'out']);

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
  if (!isProbePlatform(rawPlatform)) {
    throw new Error(`unsupported platform: ${rawPlatform} (expected ${PROBE_PLATFORMS.join('|')})`);
  }

  const rawUrl = requireValue(values, 'url');
  parseHttpUrl(rawUrl);

  const scroll = parseScrollSteps(values.get('scroll'));
  const out = values.get('out');
  if (out !== undefined && out.trim().length === 0) {
    throw new Error('--out must be a file path');
  }

  return {
    platform: rawPlatform,
    url: rawUrl,
    scroll,
    ...(out === undefined ? {} : { out: out.trim() }),
  };
}

/** Resolves an argument to the platform page kind, rejecting foreign pages. */
export function validateProbeTarget(
  platform: ProbePlatform,
  rawUrl: string,
): { url: URL; kind: SocialPageKind } {
  const url = parseHttpUrl(rawUrl);
  const adapter = adapterForPlatform(platform);
  const kind = adapter.matchesPage(url);
  if (kind === 'unknown') {
    throw new Error(`--url is not a ${platform} search or detail page: ${rawUrl}`);
  }
  return { url, kind };
}

/** Non-negative scroll delay in [2s, 5s], injectable for deterministic tests. */
export function scrollJitterMs(random: () => number = Math.random): number {
  const sample = random();
  const bounded = Number.isFinite(sample) ? Math.min(1, Math.max(0, sample)) : 0;
  return MIN_SCROLL_WAIT_MS + Math.floor(bounded * (MAX_SCROLL_WAIT_MS - MIN_SCROLL_WAIT_MS));
}

export interface ProbeReadabilitySignals {
  /** Final page URL, e.g. `chrome-error://chromewebdata/` after a failed load. */
  finalUrl: string;
  /** At least one title/URL/body read succeeded. */
  pageSignalsRead: boolean;
  /** Responses observed by the page listener, matching or not. */
  responsesSeen: number;
  /** Main-frame document status, when the browser actually received one. */
  mainDocumentStatus?: number;
}

/**
 * Whether Chromium served its own error page or a blank document. A failed
 * navigation still renders a DOM ("This site can't be reached"), so a readable
 * URL/status is required before accepting those signals as a real page.
 */
export function isErrorFinalUrl(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return true;
  }

  try {
    const url = new URL(trimmed);
    return url.protocol !== 'http:' && url.protocol !== 'https:';
  } catch {
    return true;
  }
}

/** Real HTTP status range; 0 means no response was received. */
export function hasRealMainDocumentStatus(status: number | undefined): boolean {
  return status !== undefined && Number.isInteger(status) && status >= 200 && status <= 599;
}

/**
 * A page is readable when it is not a browser error/blank URL, or when the
 * main document produced a real HTTP response. A normal but empty page is
 * readable; a failed navigation to `chrome-error://` is not, even though its
 * error DOM can be read. No DOM signals and no response events are also not
 * readable.
 */
export function isProbeReadable(signals: ProbeReadabilitySignals): boolean {
  if (hasRealMainDocumentStatus(signals.mainDocumentStatus)) {
    return true;
  }
  if (isErrorFinalUrl(signals.finalUrl)) {
    return false;
  }
  return signals.pageSignalsRead || signals.responsesSeen > 0;
}

export function emptyResponseCounters(): ResponseCounters {
  return {
    seen: 0,
    matched: 0,
    parsed: 0,
    skippedNonJson: 0,
    skippedInvalidJson: 0,
    skippedOversized: 0,
    skippedLimit: 0,
    skippedFailed: 0,
  };
}

function hasMetrics(value: unknown): boolean {
  return isRecord(value) && Object.keys(value).length > 0;
}

/** Whether a normalized post carries a real value for the coverage field. */
export function postHasField(post: SocialCaptureRecord, field: CoverageField): boolean {
  switch (field) {
    case 'title':
    case 'text':
      return typeof post[field] === 'string' && post[field].trim().length > 0;
    case 'publishedAt':
      return typeof post.publishedAt === 'string' && post.publishedAt.trim().length > 0;
    case 'author':
      return isRecord(post.author);
    case 'metrics':
      return hasMetrics(post.metrics);
    case 'media':
      return Array.isArray(post.media) && post.media.length > 0;
    case 'productLinks':
      return Array.isArray(post.productLinks) && post.productLinks.length > 0;
  }
}

/** Computes the share of posts carrying each field; absent is never guessed. */
export function buildCoverage(posts: readonly SocialCaptureRecord[]): ProbeCoverage {
  const coverage = {} as ProbeCoverage;
  for (const field of COVERAGE_FIELDS) {
    const count = posts.reduce((total, post) => total + (postHasField(post, field) ? 1 : 0), 0);
    coverage[field] = {
      count,
      total: posts.length,
      ratio: posts.length === 0 ? 0 : count / posts.length,
    };
  }
  return coverage;
}

function dedupeByKey<T extends { platform: string; externalId: string }>(
  rows: readonly T[],
): DedupeResult<T> {
  const seen = new Set<string>();
  const records: T[] = [];
  let duplicates = 0;

  for (const row of rows) {
    const key = `${row.platform}:${row.externalId}`;
    if (seen.has(key)) {
      duplicates += 1;
      continue;
    }
    seen.add(key);
    records.push(row);
  }

  return { records, duplicates };
}

/** De-duplicates normalized posts by `platform + externalId` (design §7.3). */
export function dedupePosts(
  posts: readonly SocialCaptureRecord[],
): DedupeResult<SocialCaptureRecord> {
  return dedupeByKey(posts);
}

/** De-duplicates normalized comments by `platform + externalId`. */
export function dedupeComments(
  comments: readonly SocialCaptureComment[],
): DedupeResult<SocialCaptureComment> {
  return dedupeByKey(comments);
}

/** Trims, drops empty and duplicate warnings, preserving first-seen order. */
export function aggregateWarnings(warnings: readonly string[], limit = 100): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];

  for (const raw of warnings) {
    const warning = raw.trim();
    if (warning.length === 0 || seen.has(warning)) {
      continue;
    }
    seen.add(warning);
    unique.push(warning);
    if (unique.length >= limit) {
      break;
    }
  }

  return unique;
}

/** Sorts endpoint counts by path for a stable report. */
export function sortEndpointCounts(
  counts: Readonly<Record<string, number>>,
): { path: string; count: number }[] {
  return Object.entries(counts)
    .filter((entry): entry is [string, number] => {
      const count = entry[1];
      return Number.isInteger(count) && count > 0;
    })
    .map(([path, count]) => ({ path, count }))
    .sort((left, right) => left.path.localeCompare(right.path));
}

/**
 * Detects an obvious login wall, captcha or anti-bot block from page signals.
 * It never attempts to bypass the block; the caller records the kind and stops.
 */
export function detectBlocked(signals: BlockedSignals): BlockedKind | undefined {
  const finalUrl = signals.finalUrl ?? '';
  const text = `${signals.title ?? ''}\n${signals.bodyText ?? ''}`;

  if (CAPTCHA_URL_PATTERN.test(finalUrl) || CAPTCHA_TEXT_PATTERN.test(text)) {
    return 'captcha';
  }
  if (LOGIN_URL_PATTERN.test(finalUrl) || LOGIN_TEXT_PATTERN.test(text)) {
    return 'login';
  }
  if (signals.documentStatus !== undefined && UNKNOWN_BLOCK_STATUSES.has(signals.documentStatus)) {
    return 'unknown';
  }
  if (UNKNOWN_BLOCK_TEXT_PATTERN.test(text)) {
    return 'unknown';
  }
  return undefined;
}

/**
 * Normalizes every parsed matching response with the minimal context the
 * adapter tests use. A throwing adapter becomes a warning, never a crash.
 */
export function normalizeCapturedResponses(
  adapter: SocialPlatformAdapter,
  responses: readonly CapturedProbeResponse[],
  pageUrl: URL,
): NormalizedProbeResponses {
  const posts: SocialCaptureRecord[] = [];
  const comments: SocialCaptureComment[] = [];
  const warnings: string[] = [];

  for (const captured of responses) {
    try {
      const result = adapter.normalize({
        url: captured.url,
        body: captured.body,
        pageUrl,
        capturedAt: captured.capturedAt,
        ...(captured.source === undefined ? {} : { source: captured.source }),
      });
      posts.push(...result.posts);
      comments.push(...result.comments);
      warnings.push(...result.warnings);
    } catch (error) {
      warnings.push(
        `Adapter normalize failed for ${captured.url.pathname}: ${errorMessage(error)}`,
      );
    }
  }

  return { posts, comments, warnings };
}

/** Builds the serializable report from raw adapter output and page signals. */
export function buildProbeReport(input: ProbeReportInput): ProbeReport {
  const rawWarnings = input.warnings
    .map((warning) => warning.trim())
    .filter((warning) => warning.length > 0);
  const dedupedPosts = dedupePosts(input.posts);
  const dedupedComments = dedupeComments(input.comments);
  const pageTitle = nonEmpty(input.pageTitle);

  return {
    version: 1,
    platform: input.platform,
    requestedUrl: input.requestedUrl,
    finalUrl: input.finalUrl,
    startedAt: input.startedAt,
    finishedAt: input.finishedAt,
    scrollSteps: input.scrollSteps,
    readable: input.readable,
    ...(input.blocked === undefined ? {} : { blocked: input.blocked }),
    page: {
      kind: input.pageKind,
      ...(pageTitle === undefined ? {} : { title: pageTitle }),
      ...(input.documentStatus === undefined ? {} : { documentStatus: input.documentStatus }),
    },
    adapter: {
      platform: input.adapter.platform,
      version: input.adapter.version,
      capabilities: { ...input.adapter.capabilities },
    },
    responses: { ...input.responses },
    matchedEndpoints: sortEndpointCounts(input.matchedEndpoints),
    posts: dedupedPosts.records.length,
    comments: dedupedComments.records.length,
    duplicatePosts: dedupedPosts.duplicates,
    duplicateComments: dedupedComments.duplicates,
    coverage: buildCoverage(dedupedPosts.records),
    warnings: aggregateWarnings(rawWarnings),
    warningCount: rawWarnings.length,
  };
}

/** Serializes a report as pretty JSON with one trailing newline. */
export function serializeProbeReport(report: ProbeReport): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}

function percent(ratio: number): string {
  return `${(Math.round(ratio * 1000) / 10).toFixed(1)}%`;
}

/** Compact human-readable report for CI logs and terminal runs. */
export function formatProbeReport(report: ProbeReport): string {
  const lines: string[] = [
    `social-capture probe: ${report.platform}`,
    `  url: ${report.requestedUrl}`,
  ];
  if (report.finalUrl !== report.requestedUrl) {
    lines.push(`  final url: ${report.finalUrl}`);
  }
  lines.push(
    `  page: ${report.page.kind}${report.page.documentStatus === undefined ? '' : ` (HTTP ${report.page.documentStatus})`}`,
  );
  lines.push(`  readable: ${report.readable ? 'yes' : 'no'}`);
  lines.push(`  blocked: ${report.blocked ?? 'none'}`);
  lines.push(
    `  posts: ${report.posts} (${report.duplicatePosts} duplicate), comments: ${report.comments} (${report.duplicateComments} duplicate)`,
  );
  lines.push(
    `  coverage: ${COVERAGE_FIELDS.map((field) => `${field} ${percent(report.coverage[field].ratio)}`).join(', ')}`,
  );
  const responses = report.responses;
  lines.push(
    `  responses: ${responses.seen} seen, ${responses.matched} matched, ${responses.parsed} parsed (${responses.skippedNonJson} non-JSON, ${responses.skippedInvalidJson} invalid/empty JSON, ${responses.skippedOversized} oversized, ${responses.skippedLimit} limit, ${responses.skippedFailed} failed)`,
  );
  if (report.matchedEndpoints.length > 0) {
    lines.push(
      `  endpoints: ${report.matchedEndpoints.map((entry) => `${entry.path} x${entry.count}`).join(', ')}`,
    );
  }
  lines.push(`  warnings: ${report.warningCount} total, ${report.warnings.length} unique`);
  for (const warning of report.warnings.slice(0, 10)) {
    lines.push(`    - ${warning}`);
  }
  if (report.warnings.length > 10) {
    lines.push(`    ... ${report.warnings.length - 10} more`);
  }
  return lines.join('\n');
}

interface RawPageSignals {
  href: string;
  title: string;
  bodyText: string;
}

/** Minimal shape used inside `page.evaluate`; the tool tsconfig has no DOM lib. */
interface EvaluationDocument {
  body?: { innerText?: string; scrollHeight?: number };
  documentElement?: { scrollHeight?: number };
}

async function readPageSignals(page: Page): Promise<RawPageSignals> {
  const bodyText = await page.evaluate((maxChars) => {
    const doc = (globalThis as { document?: EvaluationDocument }).document;
    return (doc?.body?.innerText ?? '').slice(0, maxChars);
  }, MAX_PAGE_TEXT_CHARS);
  return {
    href: page.url(),
    title: await page.title(),
    bodyText,
  };
}

/** Exported for the response-cap unit tests; not used outside this tool. */
export async function inspectResponse(
  response: Response,
  adapter: SocialPlatformAdapter,
  counters: ResponseCounters,
  endpoints: Map<string, number>,
  captured: CapturedProbeResponse[],
): Promise<void> {
  const request = response.request();
  if (SKIPPED_RESOURCE_TYPES.has(request.resourceType())) {
    return;
  }

  let url: URL;
  try {
    url = new URL(response.url());
  } catch {
    return;
  }

  let matched: boolean;
  try {
    matched = adapter.matchesResponse(url) === true;
  } catch {
    return;
  }
  if (!matched) {
    return;
  }

  counters.matched += 1;
  const path = url.pathname.length > 0 ? url.pathname : '/';
  endpoints.set(path, (endpoints.get(path) ?? 0) + 1);

  if (counters.matched > MAX_PROBE_RESPONSES) {
    counters.skippedLimit += 1;
    return;
  }

  const headers = response.headers();
  const contentType = headers['content-type'] ?? '';
  if (!isJsonContentType(contentType)) {
    counters.skippedNonJson += 1;
    return;
  }

  const declaredLength = Number.parseInt(headers['content-length'] ?? '', 10);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_PROBE_RESPONSE_BYTES) {
    counters.skippedOversized += 1;
    return;
  }

  let buffer: Buffer;
  try {
    buffer = await response.body();
  } catch {
    counters.skippedFailed += 1;
    return;
  }

  if (buffer.byteLength > MAX_PROBE_RESPONSE_BYTES) {
    counters.skippedOversized += 1;
    return;
  }

  let body: unknown;
  try {
    body = JSON.parse(buffer.toString('utf8').replace(/^\uFEFF/, '')) as unknown;
  } catch {
    // An empty 200 body is what anti-bot error pages return; keep it distinct
    // from a non-JSON resource so a live mismatch is visible in the report.
    counters.skippedInvalidJson += 1;
    return;
  }

  counters.parsed += 1;
  captured.push({ url, body, capturedAt: new Date().toISOString() });
}

function attachCollector(
  page: Page,
  adapter: SocialPlatformAdapter,
  counters: ResponseCounters,
  endpoints: Map<string, number>,
  captured: CapturedProbeResponse[],
  pending: Set<Promise<void>>,
  onDocumentStatus: (status: number) => void,
): void {
  const mainFrame = page.mainFrame();

  page.on('response', (response) => {
    counters.seen += 1;

    try {
      const request = response.request();
      // Only the top document status describes the page. Ads and embeds
      // navigate child frames and can return 401/403 while the page loads.
      if (
        request.resourceType() === 'document' &&
        request.isNavigationRequest() &&
        response.frame() === mainFrame
      ) {
        onDocumentStatus(response.status());
      }
    } catch {
      // A response without a readable request/frame is not the page document.
    }

    const task = (async () => {
      try {
        await inspectResponse(response, adapter, counters, endpoints, captured);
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

/**
 * Opens the target in a fresh headless context, collects allowlisted JSON
 * responses while loading and scrolling, then builds the report. No stored
 * cookies or logins are loaded, and nothing is clicked.
 */
export async function runProbe(options: ProbeOptions): Promise<ProbeReport> {
  if (!isProbePlatform(options.platform)) {
    throw new Error(`unsupported platform: ${String(options.platform)}`);
  }
  if (
    !Number.isInteger(options.scroll) ||
    options.scroll < 0 ||
    options.scroll > MAX_SCROLL_STEPS
  ) {
    throw new Error(`--scroll must be an integer between 0 and ${MAX_SCROLL_STEPS}`);
  }

  const target = validateProbeTarget(options.platform, options.url);
  const adapter = adapterForPlatform(options.platform);
  const startedAt = new Date().toISOString();
  const counters = emptyResponseCounters();
  const endpoints = new Map<string, number>();
  const captured: CapturedProbeResponse[] = [];
  const pending = new Set<Promise<void>>();
  const warnings: string[] = [];

  let documentStatus: number | undefined;
  let browser: Browser | undefined;
  let context: BrowserContext | undefined;
  let finalUrl = target.url.href;
  let pageTitle: string | undefined;
  let pageSignalsRead = false;
  let scrollSteps = 0;
  let blocked: BlockedKind | undefined;

  try {
    browser = await chromium.launch({ headless: true });
    // A fixed English locale keeps counters and timestamps comparable to the
    // committed fixtures. It is an ordinary browser preference, not a
    // fingerprint workaround; the probe still sends its real headless UA.
    context = await browser.newContext({ acceptDownloads: false, locale: 'en-US' });
    const page = await context.newPage();

    attachCollector(page, adapter, counters, endpoints, captured, pending, (status) => {
      documentStatus = status;
    });

    try {
      await page.goto(target.url.href, {
        waitUntil: 'domcontentloaded',
        timeout: NAVIGATION_TIMEOUT_MS,
      });
    } catch (error) {
      // A redirect or timeout can still leave a readable blocked page.
      warnings.push(`Navigation failed: ${errorMessage(error)}`);
    }

    await page.waitForTimeout(INITIAL_WAIT_MS);
    await settlePending(pending);

    let signals: RawPageSignals | undefined;
    try {
      signals = await readPageSignals(page);
      pageSignalsRead = true;
      finalUrl = signals.href;
      pageTitle = nonEmpty(signals.title);
      blocked = detectBlocked({
        finalUrl: signals.href,
        title: signals.title,
        bodyText: signals.bodyText,
        ...(documentStatus === undefined ? {} : { documentStatus }),
      });
    } catch (error) {
      warnings.push(`Failed to read the page after load: ${errorMessage(error)}`);
    }

    if (blocked !== undefined) {
      warnings.push(`Blocked (${blocked}); the probe did not attempt to bypass it.`);
    } else {
      for (let step = 0; step < options.scroll; step += 1) {
        try {
          await scrollToBottom(page);
        } catch (error) {
          warnings.push(`Scroll step ${step + 1} failed: ${errorMessage(error)}`);
          break;
        }

        await page.waitForTimeout(scrollJitterMs());
        scrollSteps += 1;
        await settlePending(pending);

        try {
          const stepSignals = await readPageSignals(page);
          pageSignalsRead = true;
          finalUrl = stepSignals.href;
          pageTitle = nonEmpty(stepSignals.title) ?? pageTitle;
          blocked = detectBlocked({
            finalUrl: stepSignals.href,
            title: stepSignals.title,
            bodyText: stepSignals.bodyText,
            ...(documentStatus === undefined ? {} : { documentStatus }),
          });
        } catch (error) {
          warnings.push(
            `Failed to read the page after scroll step ${step + 1}: ${errorMessage(error)}`,
          );
          break;
        }

        if (blocked !== undefined) {
          warnings.push(
            `Blocked (${blocked}) after scroll step ${step + 1}; the probe did not attempt to bypass it.`,
          );
          break;
        }
      }
    }

    await settlePending(pending);

    const capturedResponses: CapturedProbeResponse[] = [...captured];
    if (blocked === undefined && options.platform === 'youtube') {
      try {
        const scope = await page.evaluate(() => {
          const holder = globalThis as unknown as Record<string, unknown>;
          return {
            ytInitialData: holder['ytInitialData'],
            ytInitialPlayerResponse: holder['ytInitialPlayerResponse'],
          };
        });
        const currentUrl = new URL(page.url());
        const snapshot = readEmbeddedSnapshot(scope as never, currentUrl);
        if (snapshot?.platform === 'youtube') {
          capturedResponses.push({
            url: currentUrl,
            body: snapshot.body,
            capturedAt: new Date().toISOString(),
            source: 'embedded',
          });
        }
      } catch (error) {
        warnings.push(`Failed to read embedded YouTube page data: ${errorMessage(error)}`);
      }
    }

    const normalized = normalizeCapturedResponses(adapter, capturedResponses, target.url);
    warnings.push(...normalized.warnings);

    return buildProbeReport({
      platform: options.platform,
      requestedUrl: options.url,
      finalUrl,
      startedAt,
      finishedAt: new Date().toISOString(),
      scrollSteps,
      readable: isProbeReadable({
        finalUrl,
        pageSignalsRead,
        responsesSeen: counters.seen,
        ...(documentStatus === undefined ? {} : { mainDocumentStatus: documentStatus }),
      }),
      pageKind: target.kind,
      ...(pageTitle === undefined ? {} : { pageTitle }),
      ...(documentStatus === undefined ? {} : { documentStatus }),
      ...(blocked === undefined ? {} : { blocked }),
      adapter: {
        platform: options.platform,
        version: adapter.version,
        capabilities: adapter.capabilities,
      },
      responses: counters,
      matchedEndpoints: Object.fromEntries(endpoints),
      posts: normalized.posts,
      comments: normalized.comments,
      warnings,
    });
  } finally {
    await settlePending(pending);
    await context?.close().catch(() => undefined);
    await browser?.close().catch(() => undefined);
    await settlePending(pending);
  }
}

function usage(): string {
  return [
    'Usage: vpx tools/social-capture/probe.ts --platform <tiktok|pinterest|youtube|x> --url <url> [options]',
    '',
    'Options:',
    `  --scroll <n>   Scroll steps after load (default: ${DEFAULT_SCROLL_STEPS}, max: ${MAX_SCROLL_STEPS})`,
    '  --out <path>   Write the JSON report to this file',
    '  --help         Show this help',
    '',
    'The probe opens a fresh headless context without stored logins or cookies.',
    'It never clicks or follows links beyond the requested URL; an explicit detail',
    'URL is allowed. It never bypasses a login wall or captcha.',
  ].join('\n');
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(usage());
    return;
  }

  const options = parseProbeArgs(argv);
  const report = await runProbe(options);

  console.log(formatProbeReport(report));

  if (options.out !== undefined) {
    const outPath = resolve(options.out);
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, serializeProbeReport(report));
    console.log(`  report: ${outPath}`);
  }

  if (!report.readable) {
    console.error(
      'social-capture probe: page-unreadable (error/blank final URL or no page signals/response events)',
    );
    process.exitCode = 1;
  }
}

const entryPoint = process.argv[1];
if (entryPoint !== undefined && pathToFileURL(resolve(entryPoint)).href === import.meta.url) {
  main().catch((error: unknown) => {
    console.error(`social-capture probe: ${errorMessage(error)}`);
    process.exitCode = 1;
  });
}
