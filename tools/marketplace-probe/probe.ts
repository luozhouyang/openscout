import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type { ListingDetail, NormalizedListing } from '@product-scout/contracts';
import { isAppError } from '@product-scout/shared';
import { JSDOM } from 'jsdom';
import { chromium, type BrowserContext, type Page } from 'playwright';

import type { PageType, PlatformAdapter } from '@product-scout/contracts';
import {
  AmazonAdapter,
  detectAmazonPageType,
} from '../../apps/extension/src/platforms/amazon/adapter.ts';
import {
  EtsyAdapter,
  detectEtsyPageType,
} from '../../apps/extension/src/platforms/etsy/adapter.ts';
import {
  TemuAdapter,
  detectTemuPageType,
} from '../../apps/extension/src/platforms/temu/adapter.ts';
import { readinessSelectors } from '../../apps/extension/src/platforms/platform-manifest.ts';

/**
 * Live marketplace probe.
 *
 * Opens one real Etsy or Temu search/listing URL in a fresh headless Chromium
 * context (no stored cookies, logins or fixture routing), waits for the page's
 * own hydration markers, optionally scrolls, then runs the REAL extension
 * adapter against the serialized live DOM through jsdom. Selectors and parsing
 * stay in `apps/extension/adapters/*`; this tool adds no page knowledge of its
 * own.
 *
 * It never clicks, never follows a link discovered on the page, and never
 * bypasses a captcha, login wall or access-denied response. A block is reported
 * with the exact final URL and HTTP status and the run stops extracting.
 *
 * Run: vpx tools/marketplace-probe/probe.ts --platform etsy --url <url>
 */

export const PROBE_PLATFORMS = ['etsy', 'temu', 'amazon'] as const;

export type ProbePlatform = (typeof PROBE_PLATFORMS)[number];

/** Default auto-scroll steps after the page hydrates. */
export const DEFAULT_SCROLL_STEPS = 2;

/** Probe-only auto-scroll cap; scrolling is a convenience, not pagination. */
export const MAX_SCROLL_STEPS = 6;

/** Fields reported as coverage for every extracted listing. */
export const COVERAGE_FIELDS = [
  'id',
  'title',
  'price',
  'currency',
  'rating',
  'reviewCount',
  'image',
  'url',
  'seller',
] as const;

export type CoverageField = (typeof COVERAGE_FIELDS)[number];

export type BlockedKind =
  | 'captcha'
  | 'login'
  | 'forbidden'
  | 'rate_limit'
  | 'challenge'
  | 'region_redirect';

export type ProbeItemType = 'search' | 'listing' | 'none';

export type ProbeItem = NormalizedListing | ListingDetail;

export interface ProbeOptions {
  platform: ProbePlatform;
  url: string;
  scroll: number;
  out?: string;
  /** Persistent Chromium profile directory. Enables the persistent context. */
  profileDir?: string;
  /** Persistent context visibility; defaults to headed. */
  headed?: boolean;
  /** CSS selector that appears only after the user is logged in. */
  loginSelector?: string;
  /** Bounded interactive login wait; defaults to 5 minutes, max 30. */
  loginTimeoutMs?: number;
  /** Open the page and wait for login only; do not probe or extract. */
  loginOnly?: boolean;
}

export interface CoverageFieldSummary {
  count: number;
  total: number;
  ratio: number;
}

export type ProbeCoverage = Record<CoverageField, CoverageFieldSummary>;

/** Whether a reported page type was observed by the adapter or requested by URL. */
export type PageTypeSource = 'observed' | 'requested';

export interface ProbePageInfo {
  type: PageType;
  /** Set when the adapter could not classify and the requested URL type was used. */
  typeSource?: PageTypeSource;
  title?: string;
  documentStatus?: number;
}

export interface MarketplaceProbeReport {
  version: 1;
  platform: ProbePlatform;
  requestedUrl: string;
  finalUrl: string;
  /** Page type derived from the requested URL, before live DOM evidence. */
  requestedPageType: PageType;
  startedAt: string;
  finishedAt: string;
  scrollSteps: number;
  readable: boolean;
  blocked?: BlockedKind;
  page: ProbePageInfo;
  adapter: {
    platform: ProbePlatform;
    mode: 'live-dom';
    extractionMethod: string;
  };
  itemType: ProbeItemType;
  items: number;
  completeness: number;
  coverage: ProbeCoverage;
  warnings: string[];
  /** Total warnings produced before de-duplication and truncation. */
  warningCount: number;
  /** Set when the adapter threw for a reason other than a detected block. */
  extractionError?: string;
}

export interface ProbeReportInput {
  platform: ProbePlatform;
  requestedUrl: string;
  finalUrl: string;
  requestedPageType: PageType;
  startedAt: string;
  finishedAt: string;
  scrollSteps: number;
  readable: boolean;
  blocked?: BlockedKind;
  pageType: PageType;
  pageTypeSource?: PageTypeSource;
  pageTitle?: string;
  documentStatus?: number;
  itemType: ProbeItemType;
  completeness: number;
  items: readonly ProbeItem[];
  extractionMethod?: string;
  extractionError?: string;
  warnings: readonly string[];
}

export interface BlockedSignals {
  finalUrl?: string;
  title?: string;
  documentStatus?: number;
  /** Adapter-provided reason, e.g. `captcha`, `access_denied` or `challenge`. */
  reason?: string;
}

export interface ProbeReadabilitySignals {
  finalUrl: string;
  documentStatus?: number;
  /** Serialized document length; zero means the DOM could not be read. */
  htmlLength: number;
}

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** Default persistent profile when an interactive login is requested. */
export const DEFAULT_PROFILE_DIR = join(REPO_ROOT, '.marketplace-captures', 'profile');

/** Default time allowed for the user to finish logging in: 5 minutes. */
export const DEFAULT_LOGIN_TIMEOUT_MS = 300_000;

/** Hard bound on the interactive login wait: 30 minutes. */
export const MAX_LOGIN_TIMEOUT_MS = 1_800_000;

const NAVIGATION_TIMEOUT_MS = 60_000;
const HYDRATION_TIMEOUT_MS = 20_000;
const SETTLE_AFTER_HYDRATION_MS = 1_500;
const MIN_SCROLL_WAIT_MS = 1_500;
const MAX_SCROLL_WAIT_MS = 3_000;

const ETSY_ADAPTER = new EtsyAdapter();
const TEMU_ADAPTER = new TemuAdapter();
const AMAZON_ADAPTER = new AmazonAdapter();

const PROBES: Readonly<
  Record<
    ProbePlatform,
    {
      adapter: PlatformAdapter;
      detectUrlPageType: (url: string) => PageType;
      extractionMethod: string;
    }
  >
> = {
  etsy: {
    adapter: ETSY_ADAPTER,
    detectUrlPageType: detectEtsyPageType,
    extractionMethod: 'adapter-dom-selector',
  },
  temu: {
    adapter: TEMU_ADAPTER,
    detectUrlPageType: (url) => detectTemuPageType(url),
    extractionMethod: 'adapter-dom',
  },
  amazon: {
    adapter: AMAZON_ADAPTER,
    detectUrlPageType: (url) => detectAmazonPageType(url),
    extractionMethod: 'adapter-dom-selector',
  },
};

const CAPTCHA_URL_PATTERN = /captcha|\/challenge\b|\/verify\b|\/sorry\b|px\/captcha|robot-check/i;
const LOGIN_URL_PATTERN = /\/(?:signin|sign_in|login|account\/login)\b/i;
const CAPTCHA_TITLE_PATTERN =
  /captcha|verify (that )?you are (a )?human|are you a robot|robot check|enter the characters you see below|checking your browser|just a moment|enable javascript and cookies|unusual traffic|security verification|access to this page has been denied/i;
const FORBIDDEN_TITLE_PATTERN =
  /access denied|403 forbidden|request blocked|too many requests|rate limit|service unavailable|sorry! something went wrong|automated access to amazon data/i;
const LOGIN_TITLE_PATTERN =
  /^(?:sign in|log in|login)\b|sign in to (?:continue|see|view)|log in to (?:continue|see|view)/i;

const BLOCKED_REASONS: Readonly<Record<string, BlockedKind>> = {
  captcha: 'captcha',
  challenge: 'challenge',
  login: 'login',
  forbidden: 'forbidden',
  access_denied: 'forbidden',
  rate_limit: 'rate_limit',
  too_many_requests: 'rate_limit',
};

function isProbePlatform(value: unknown): value is ProbePlatform {
  return typeof value === 'string' && (PROBE_PLATFORMS as readonly string[]).includes(value);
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

const URL_IN_TEXT_PATTERN = /https?:\/\/[^\s"'<>]+/gi;

/**
 * Removes query strings, fragments and userinfo from a report URL, keeping
 * only origin and pathname. Session ids such as Temu's `_x_sessn_id` live in
 * query parameters and must never reach logs or JSON reports. Extraction still
 * uses the untouched live URL.
 */
export function redactReportUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return value;
  }
  if (url.protocol === 'http:' || url.protocol === 'https:') {
    return `${url.origin}${url.pathname}`;
  }
  // Browser error and other hierarchical URLs can also carry query secrets;
  // keep only scheme, host and pathname.
  return `${url.protocol}//${url.host}${url.pathname}`;
}

/** Redacts URL-shaped substrings in page titles before they are reported. */
export function redactReportText(value: string): string {
  return value.replace(URL_IN_TEXT_PATTERN, (candidate) => redactReportUrl(candidate));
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

export interface LoginWaitPlan {
  selector: string;
  timeoutMs: number;
}

/**
 * Resolves whether a probe should wait for an interactive login and with which
 * selector/timeout. Pure so validation and the wait decision are unit-tested
 * without a browser.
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

/**
 * Resolves the persistent profile directory. A fresh headless context stays the
 * default; any interactive setting opts into the persistent profile.
 */
export function resolveProfileDir(
  options: Pick<ProbeOptions, 'profileDir' | 'headed' | 'loginSelector' | 'loginOnly'>,
): string | undefined {
  if (options.profileDir !== undefined) {
    return resolve(options.profileDir);
  }
  if (
    options.headed === true ||
    options.loginSelector !== undefined ||
    options.loginOnly === true
  ) {
    return DEFAULT_PROFILE_DIR;
  }
  return undefined;
}

export interface LoginTimeoutMessageInput {
  plan: LoginWaitPlan;
  profileDir: string;
  /** Cause of the first (login-pass) navigation failure, if any. */
  navigationError?: string;
  /** Playwright's wait error, if any. */
  waitError?: string;
}

/** Composes the login-timeout error without touching a browser. */
export function composeLoginTimeoutMessage(input: LoginTimeoutMessageInput): string {
  const parts = [
    `login not detected within ${input.plan.timeoutMs} ms (selector: ${input.plan.selector}).`,
    `Log in inside the opened Chromium window before the wait ends; the persistent profile at ${input.profileDir} is preserved.`,
  ];

  if (input.navigationError !== undefined && input.navigationError.length > 0) {
    parts.push(`First-pass navigation failed: ${input.navigationError}.`);
  }
  if (input.waitError !== undefined && input.waitError.length > 0) {
    parts.push(`Login wait error: ${input.waitError}`);
  }

  return parts.join(' ');
}

const VALUE_OPTIONS = new Set([
  'platform',
  'url',
  'scroll',
  'out',
  'profile',
  'login-selector',
  'login-timeout-ms',
]);
const FLAG_OPTIONS = new Set(['headed', 'headless', 'login-only']);

interface ParsedCli {
  values: Map<string, string>;
  flags: Set<string>;
}

function parseCli(argv: readonly string[]): ParsedCli {
  const values = new Map<string, string>();
  const flags = new Set<string>();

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

    if (FLAG_OPTIONS.has(name)) {
      if (equals !== -1) {
        throw new Error(`--${name} does not take a value`);
      }
      flags.add(name);
      continue;
    }

    if (!VALUE_OPTIONS.has(name)) {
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

  return { values, flags };
}

/**
 * Parses and validates probe arguments. Throws a plain Error for any tool
 * error; main turns it into a non-zero exit without creating a report.
 */
export function parseProbeArgs(argv: readonly string[]): ProbeOptions {
  const { values, flags } = parseCli(argv);

  const rawPlatform = requireValue(values, 'platform');
  if (!isProbePlatform(rawPlatform)) {
    throw new Error(`unsupported platform: ${rawPlatform} (expected ${PROBE_PLATFORMS.join('|')})`);
  }

  const rawUrl = requireValue(values, 'url');
  parseHttpUrl(rawUrl);

  const out = values.get('out');
  if (out !== undefined && out.trim().length === 0) {
    throw new Error('--out must be a file path');
  }

  const profileRaw = values.get('profile');
  const profile = profileRaw?.trim();
  if (profileRaw !== undefined && (profile === undefined || profile.length === 0)) {
    throw new Error('--profile must be a directory path');
  }

  const loginSelectorRaw = values.get('login-selector');
  const loginSelector = loginSelectorRaw?.trim();
  if (
    loginSelectorRaw !== undefined &&
    (loginSelector === undefined || loginSelector.length === 0)
  ) {
    throw new Error('--login-selector must be a non-empty CSS selector');
  }

  const loginTimeoutRaw = values.get('login-timeout-ms');
  if (loginTimeoutRaw !== undefined && loginSelector === undefined) {
    throw new Error('--login-timeout-ms requires --login-selector');
  }
  const loginTimeoutMs =
    loginSelector === undefined ? undefined : parseLoginTimeoutMs(loginTimeoutRaw);

  const headedFlag = flags.has('headed');
  const headlessFlag = flags.has('headless');
  if (headedFlag && headlessFlag) {
    throw new Error('--headed and --headless are mutually exclusive');
  }

  const loginOnly = flags.has('login-only');
  if (loginOnly && loginSelector === undefined) {
    throw new Error('--login-only requires --login-selector');
  }
  if (loginOnly && headlessFlag) {
    throw new Error('--login-only requires a visible window; remove --headless');
  }
  if (loginSelector !== undefined && headlessFlag) {
    throw new Error('--login-selector requires a visible window; remove --headless');
  }

  // A fresh headless context remains the default. Any interactive/profile
  // setting opts into the persistent Chromium profile.
  const persistent =
    profile !== undefined || loginSelector !== undefined || loginOnly || headedFlag;
  const profileDir = persistent ? (profile ?? DEFAULT_PROFILE_DIR) : undefined;

  return {
    platform: rawPlatform,
    url: rawUrl,
    scroll: parseScrollSteps(values.get('scroll')),
    ...(out === undefined ? {} : { out: out.trim() }),
    ...(profileDir === undefined ? {} : { profileDir }),
    ...(persistent ? { headed: !headlessFlag } : {}),
    ...(loginSelector === undefined ? {} : { loginSelector }),
    ...(loginTimeoutMs === undefined ? {} : { loginTimeoutMs }),
    ...(loginOnly ? { loginOnly: true } : {}),
  };
}

/**
 * Validates that the requested URL is a search or listing page for the chosen
 * platform. Classification reuses the adapter's URL logic; no probe-local
 * page patterns are involved.
 */
export function validateProbeTarget(
  platform: ProbePlatform,
  rawUrl: string,
): { url: URL; pageType: 'search' | 'listing' } {
  if (!isProbePlatform(platform)) {
    throw new Error(`unsupported platform: ${String(platform)}`);
  }
  const url = parseHttpUrl(rawUrl);
  const pageType = PROBES[platform].detectUrlPageType(url.href);
  if (pageType !== 'search' && pageType !== 'listing') {
    throw new Error(
      `--url is not a ${platform} search or listing page (detected: ${pageType}): ${rawUrl}`,
    );
  }
  return { url, pageType };
}

/** Builds the common search URL used by docs and the live test. */
export function searchUrl(platform: ProbePlatform, query: string): string {
  const trimmed = query.trim();
  if (trimmed.length === 0) {
    throw new Error('search query must not be empty');
  }
  const encoded = encodeURIComponent(trimmed).replace(/%20/g, '+');
  switch (platform) {
    case 'etsy':
      return `https://www.etsy.com/search?q=${encoded}`;
    case 'temu':
      return `https://www.temu.com/search_result.html?search_key=${encoded}`;
    case 'amazon':
      return `https://www.amazon.com/s?k=${encoded}`;
  }
}

/** Non-negative scroll delay in [1.5s, 3s], injectable for deterministic tests. */
export function scrollJitterMs(random: () => number = Math.random): number {
  const sample = random();
  const bounded = Number.isFinite(sample) ? Math.min(1, Math.max(0, sample)) : 0;
  return MIN_SCROLL_WAIT_MS + Math.floor(bounded * (MAX_SCROLL_WAIT_MS - MIN_SCROLL_WAIT_MS));
}

/** Maps an adapter block reason to the shared report vocabulary. */
export function blockedKindFromReason(reason: string | undefined): BlockedKind | undefined {
  if (reason === undefined) {
    return undefined;
  }
  return BLOCKED_REASONS[reason.trim().toLowerCase()];
}

/**
 * Detects an obvious captcha, login wall or access-denied response from the
 * final URL, page title, HTTP status or an adapter-provided reason. It never
 * attempts to bypass a block; the caller records the kind and stops.
 */
export function detectBlocked(signals: BlockedSignals): BlockedKind | undefined {
  const explicit = blockedKindFromReason(signals.reason);
  if (explicit !== undefined) {
    return explicit;
  }

  const finalUrl = signals.finalUrl ?? '';
  const path = (() => {
    try {
      return new URL(finalUrl).pathname;
    } catch {
      return '';
    }
  })();
  const title = signals.title ?? '';

  if (CAPTCHA_URL_PATTERN.test(path) || CAPTCHA_TITLE_PATTERN.test(title)) {
    return 'captcha';
  }
  if (LOGIN_URL_PATTERN.test(path) || LOGIN_TITLE_PATTERN.test(title)) {
    return 'login';
  }
  if (FORBIDDEN_TITLE_PATTERN.test(title)) {
    return 'forbidden';
  }

  switch (signals.documentStatus) {
    case 401:
    case 403:
      return 'forbidden';
    case 429:
      return 'rate_limit';
    default:
      return undefined;
  }
}

/**
 * Whether the final document still belongs to the requested platform's
 * registrable domain.
 *
 * Amazon redirects amazon.com to a ccTLD (amazon.co.jp, amazon.co.uk) for some
 * delivery countries. v1 has no region matrix, so a ccTLD render must not be
 * extracted as if it were the US store; the probe reports the redirect instead.
 * Apex and www forms of the same domain stay equivalent.
 */
export function samePlatformHost(requestedUrl: string, finalUrl: string): boolean {
  const registrableDomain = (value: string): string | undefined => {
    try {
      const host = new URL(value).hostname.toLowerCase().replace(/\.$/u, '');
      const parts = host.split('.');
      return parts.length >= 2 ? parts.slice(-2).join('.') : host;
    } catch {
      return undefined;
    }
  };
  const requested = registrableDomain(requestedUrl);
  const final = registrableDomain(finalUrl);
  return requested !== undefined && final !== undefined && requested === final;
}

/**
 * Pre-hydration guard. A captcha/login/access-denied signal is enough to stop
 * before the page-specific hydration wait and before scrolling; blocked pages
 * must not be scrolled or extracted.
 */
export function shouldSkipHydration(signals: BlockedSignals): boolean {
  return detectBlocked(signals) !== undefined;
}

/**
 * Resolves the page type shown in the report. When the adapter cannot classify
 * the live DOM, extraction still uses the URL-derived type, but the report
 * labels that value as requested rather than observed.
 */
export function resolveReportedPageType(
  adapterType: PageType,
  requestedType: PageType,
): { type: PageType; source: PageTypeSource } {
  return adapterType === 'unknown'
    ? { type: requestedType, source: 'requested' }
    : { type: adapterType, source: 'observed' };
}

/** Extracts a block reason from an adapter's typed extraction error. */
export function blockedKindFromError(error: unknown): BlockedKind | undefined {
  if (!isAppError(error) || error.code !== 'EXTRACTION_FAILED') {
    return undefined;
  }
  const reason = error.context?.['reason'];
  return blockedKindFromReason(typeof reason === 'string' ? reason : undefined);
}

/** Whether Chromium produced a real http(s) document rather than an error page. */
export function isProbeReadable(signals: ProbeReadabilitySignals): boolean {
  let url: URL;
  try {
    url = new URL(signals.finalUrl);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return false;
  }
  if (
    signals.documentStatus !== undefined &&
    Number.isInteger(signals.documentStatus) &&
    signals.documentStatus >= 200 &&
    signals.documentStatus <= 599
  ) {
    return true;
  }
  return signals.htmlLength > 0;
}

function isListingDetail(item: ProbeItem): item is ListingDetail {
  return 'imageUrls' in item && 'firstSeenAt' in item;
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Whether an extracted listing carries a real value for the coverage field. */
export function itemHasField(item: ProbeItem, field: CoverageField): boolean {
  switch (field) {
    case 'id':
      return nonEmpty(item.externalId) !== undefined;
    case 'title':
      return nonEmpty(item.title) !== undefined;
    case 'url':
      return isHttpUrl(item.url);
    case 'price':
      if (isListingDetail(item)) {
        return typeof item.price === 'number' && Number.isFinite(item.price) && item.price >= 0;
      }
      return (
        item.price !== undefined && Number.isFinite(item.price.amount) && item.price.amount >= 0
      );
    case 'currency':
      if (isListingDetail(item)) {
        return nonEmpty(item.currency) !== undefined;
      }
      return nonEmpty(item.price?.currency) !== undefined;
    case 'rating':
      return (
        typeof item.rating === 'number' &&
        Number.isFinite(item.rating) &&
        item.rating >= 0 &&
        item.rating <= 5
      );
    case 'reviewCount':
      return (
        typeof item.reviewCount === 'number' &&
        Number.isInteger(item.reviewCount) &&
        item.reviewCount >= 0
      );
    case 'image':
      return Array.isArray(item.images) && item.images.some((value) => isHttpUrl(value));
    case 'seller': {
      const seller = item.seller;
      return (
        seller !== undefined &&
        (nonEmpty(seller.externalId) !== undefined || nonEmpty(seller.name) !== undefined)
      );
    }
  }
}

/** Computes the share of extracted listings carrying each field. */
export function buildCoverage(items: readonly ProbeItem[]): ProbeCoverage {
  const coverage = {} as ProbeCoverage;
  for (const field of COVERAGE_FIELDS) {
    const count = items.reduce((total, item) => total + (itemHasField(item, field) ? 1 : 0), 0);
    coverage[field] = {
      count,
      total: items.length,
      ratio: items.length === 0 ? 0 : count / items.length,
    };
  }
  return coverage;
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

/**
 * Redacts URL secrets at the report boundary. Idempotent, so callers that
 * already built a report through `buildProbeReport` are safe.
 */
function redactReportForOutput(report: MarketplaceProbeReport): MarketplaceProbeReport {
  return {
    ...report,
    requestedUrl: redactReportUrl(report.requestedUrl),
    finalUrl: redactReportUrl(report.finalUrl),
    page: {
      ...report.page,
      ...(report.page.title === undefined ? {} : { title: redactReportText(report.page.title) }),
    },
  };
}

/** Builds the serializable report from adapter output and live page signals. */
export function buildProbeReport(input: ProbeReportInput): MarketplaceProbeReport {
  const rawWarnings = input.warnings
    .map((warning) => warning.trim())
    .filter((warning) => warning.length > 0);
  const pageTitle = nonEmpty(input.pageTitle);

  return redactReportForOutput({
    version: 1,
    platform: input.platform,
    requestedUrl: input.requestedUrl,
    finalUrl: input.finalUrl,
    requestedPageType: input.requestedPageType,
    startedAt: input.startedAt,
    finishedAt: input.finishedAt,
    scrollSteps: input.scrollSteps,
    readable: input.readable,
    ...(input.blocked === undefined ? {} : { blocked: input.blocked }),
    page: {
      type: input.pageType,
      ...(input.pageTypeSource === undefined ? {} : { typeSource: input.pageTypeSource }),
      ...(pageTitle === undefined ? {} : { title: pageTitle }),
      ...(input.documentStatus === undefined ? {} : { documentStatus: input.documentStatus }),
    },
    adapter: {
      platform: input.platform,
      mode: 'live-dom',
      extractionMethod: input.extractionMethod ?? 'adapter-dom',
    },
    itemType: input.itemType,
    items: input.items.length,
    completeness: input.completeness,
    coverage: buildCoverage(input.items),
    warnings: aggregateWarnings(rawWarnings),
    warningCount: rawWarnings.length,
    ...(input.extractionError === undefined ? {} : { extractionError: input.extractionError }),
  });
}

/** Serializes a report as pretty JSON with one trailing newline. */
export function serializeProbeReport(report: MarketplaceProbeReport): string {
  return `${JSON.stringify(redactReportForOutput(report), null, 2)}\n`;
}

function percent(ratio: number): string {
  return `${(Math.round(ratio * 1000) / 10).toFixed(1)}%`;
}

/** Compact human-readable report for CI logs and terminal runs. */
export function formatProbeReport(report: MarketplaceProbeReport): string {
  const safe = redactReportForOutput(report);
  const pageDetails = [
    ...(safe.page.documentStatus === undefined ? [] : [`HTTP ${safe.page.documentStatus}`]),
    ...(safe.page.typeSource === 'requested' ? ['requested type'] : []),
  ];
  const pageDetail = pageDetails.length === 0 ? '' : ` (${pageDetails.join(', ')})`;
  const lines: string[] = [`marketplace probe: ${safe.platform}`, `  url: ${safe.requestedUrl}`];
  if (safe.finalUrl !== safe.requestedUrl) {
    lines.push(`  final url: ${safe.finalUrl}`);
  }
  lines.push(`  target: ${safe.requestedPageType}`);
  lines.push(
    `  page: ${safe.page.type}${pageDetail}${safe.page.title === undefined ? '' : `, title: ${safe.page.title}`}`,
  );
  lines.push(`  readable: ${safe.readable ? 'yes' : 'no'}`);
  lines.push(`  blocked: ${safe.blocked ?? 'none'}`);
  lines.push(`  items: ${safe.items} (${safe.itemType})`);
  lines.push(`  completeness: ${percent(safe.completeness)}`);
  lines.push(
    `  coverage: ${COVERAGE_FIELDS.map((field) => `${field} ${percent(safe.coverage[field].ratio)}`).join(', ')}`,
  );
  lines.push(`  warnings: ${safe.warningCount} total, ${safe.warnings.length} unique`);
  for (const warning of safe.warnings.slice(0, 10)) {
    lines.push(`    - ${warning}`);
  }
  if (safe.warnings.length > 10) {
    lines.push(`    ... ${safe.warnings.length - 10} more`);
  }
  if (safe.extractionError !== undefined) {
    lines.push(`  extraction error: ${safe.extractionError}`);
  }
  return lines.join('\n');
}
/** Minimal shape used inside `page.evaluate`; keeps this file DOM-lib-light. */
interface EvaluationDocument {
  body?: { scrollHeight?: number };
  documentElement?: { scrollHeight?: number };
}

async function waitForHydration(
  page: Page,
  platform: ProbePlatform,
  pageType: 'search' | 'listing',
  warnings: string[],
): Promise<void> {
  try {
    await page.waitForLoadState('load', { timeout: HYDRATION_TIMEOUT_MS });
  } catch (error) {
    warnings.push(`Page load state did not settle: ${errorMessage(error)}`);
  }

  const selectors = readinessSelectors(platform, pageType);
  if (selectors.length > 0) {
    try {
      await page.waitForFunction(
        (candidates) =>
          candidates.some((selector) => {
            try {
              return document.querySelector(selector) !== null;
            } catch {
              return false;
            }
          }),
        selectors,
        { timeout: HYDRATION_TIMEOUT_MS },
      );
    } catch {
      warnings.push(
        `Hydration marker not observed within ${HYDRATION_TIMEOUT_MS}ms; continuing with the settled DOM`,
      );
    }
  }

  await page.waitForTimeout(SETTLE_AFTER_HYDRATION_MS);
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

function pageDocument(html: string, url: string, warnings: string[]): Document | undefined {
  try {
    return new JSDOM(html, { url }).window.document;
  } catch (error) {
    warnings.push(`Unable to parse the live HTML with jsdom: ${errorMessage(error)}`);
    return undefined;
  }
}

function extractionResultFor(
  adapter: PlatformAdapter,
  pageType: 'search' | 'listing',
  document: Document,
): Promise<{
  items: ProbeItem[];
  itemType: ProbeItemType;
  completeness: number;
  warnings: string[];
}> {
  if (pageType === 'search') {
    return adapter.extractSearchResults(document).then((result) => ({
      items: result.data,
      itemType: 'search' as const,
      completeness: result.completeness,
      warnings: result.warnings,
    }));
  }
  return adapter.extractListingDetail(document).then((result) => ({
    items: result.data,
    itemType: 'listing' as const,
    completeness: result.completeness,
    warnings: result.warnings,
  }));
}

interface BrowserSession {
  context: BrowserContext;
  page: Page;
  profileDir?: string;
  close: () => Promise<void>;
}

/**
 * Opens the browser session. The default is the original fresh headless
 * context (no cookies, no logins) so CI and the live test stay offline and
 * deterministic. Supplying a profile — directly or through a login option —
 * switches to a persistent Chromium profile instead.
 */
async function openBrowserSession(options: ProbeOptions): Promise<BrowserSession> {
  const profileDir = resolveProfileDir(options);

  if (profileDir !== undefined) {
    await mkdir(profileDir, { recursive: true });
    const context = await chromium.launchPersistentContext(profileDir, {
      headless: options.headed === false,
      acceptDownloads: false,
    });
    const page = context.pages()[0] ?? (await context.newPage());
    return {
      context,
      page,
      profileDir,
      close: async () => {
        await context.close().catch(() => undefined);
      },
    };
  }

  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({
      acceptDownloads: false,
      locale: 'en-US',
      extraHTTPHeaders: { 'Accept-Language': 'en-US,en;q=0.9' },
      viewport: { width: 1280, height: 900 },
    });
    const page = await context.newPage();
    return {
      context,
      page,
      close: async () => {
        await context.close().catch(() => undefined);
        await browser.close().catch(() => undefined);
      },
    };
  } catch (error) {
    await browser.close().catch(() => undefined);
    throw error;
  }
}

async function navigateTo(page: Page, url: string): Promise<string | undefined> {
  try {
    await page.goto(url, {
      waitUntil: 'domcontentloaded',
      timeout: NAVIGATION_TIMEOUT_MS,
    });
    return undefined;
  } catch (error) {
    return errorMessage(error);
  }
}

/**
 * Blocks until the login selector appears. Playwright polls the page in the
 * headed window; the timeout is bounded and the profile is always preserved.
 * No cookies or headers are read.
 */
async function waitForLoginSelector(
  page: Page,
  plan: LoginWaitPlan,
  profileDir: string,
  navigationError: string | undefined,
): Promise<void> {
  try {
    await page.waitForSelector(plan.selector, { state: 'visible', timeout: plan.timeoutMs });
  } catch (error) {
    throw new Error(
      composeLoginTimeoutMessage({
        plan,
        profileDir,
        ...(navigationError === undefined ? {} : { navigationError }),
        waitError: errorMessage(error),
      }),
    );
  }
}

export interface LoginOnlyResult {
  profileDir: string;
  loginSelector: string;
  waitedMs: number;
}

/**
 * `--login-only`: opens the platform page in a headed persistent profile,
 * waits for the user-supplied authenticated selector, then closes. The profile
 * remains on disk for a later probe. No extraction, cookies or headers.
 */
export async function runLoginOnly(options: ProbeOptions): Promise<LoginOnlyResult> {
  if (!isProbePlatform(options.platform)) {
    throw new Error(`unsupported platform: ${String(options.platform)}`);
  }
  if (options.loginOnly !== true) {
    throw new Error('login-only mode is required for runLoginOnly');
  }
  if (options.headed === false) {
    throw new Error('--login-only requires a visible window; remove --headless');
  }

  const plan = resolveLoginWait(options.loginSelector, options.loginTimeoutMs);
  if (plan === undefined) {
    throw new Error('--login-only requires --login-selector');
  }

  const target = validateProbeTarget(options.platform, options.url);
  const profileDir = resolveProfileDir({ ...options, loginOnly: true }) ?? DEFAULT_PROFILE_DIR;
  const startedAt = Date.now();
  let session: BrowserSession | undefined;

  try {
    session = await openBrowserSession({ ...options, profileDir, headed: true });
    const navigationError = await navigateTo(session.page, target.url.href);
    await waitForLoginSelector(session.page, plan, profileDir, navigationError);
    return {
      profileDir,
      loginSelector: plan.selector,
      waitedMs: Date.now() - startedAt,
    };
  } finally {
    await session?.close();
  }
}

/**
 * Opens the target in a fresh headless context by default, or in the
 * persistent Chromium profile when a profile/login option is supplied. When a
 * login selector is configured, the first navigation shows the site's login
 * wall, the probe waits (bounded) for the authenticated selector, then
 * re-navigates to the target before the normal hydration/extraction flow.
 * The live DOM is still passed to the real extension adapter; no fixture data
 * is injected and no cookies or headers are read.
 */
export async function runProbe(options: ProbeOptions): Promise<MarketplaceProbeReport> {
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
  if (options.loginOnly === true) {
    throw new Error('login-only mode does not produce a probe report; use runLoginOnly');
  }
  if (options.loginSelector !== undefined && options.headed === false) {
    throw new Error('--login-selector requires a visible window; remove --headless');
  }

  const target = validateProbeTarget(options.platform, options.url);
  const loginWait = resolveLoginWait(options.loginSelector, options.loginTimeoutMs);
  const probe = PROBES[options.platform];
  const startedAt = new Date().toISOString();
  const warnings: string[] = [];

  let session: BrowserSession | undefined;
  let documentStatus: number | undefined;
  let finalUrl = target.url.href;
  let pageTitle: string | undefined;
  let pageType: PageType = target.pageType;
  // Until the adapter observes the live DOM, the type is the URL-derived
  // request. This also keeps an unreadable DOM from looking observed.
  let pageTypeSource: PageTypeSource | undefined = 'requested';
  let blocked: BlockedKind | undefined;
  let items: ProbeItem[] = [];
  let itemType: ProbeItemType = 'none';
  let completeness = 0;
  let extractionError: string | undefined;
  let html = '';
  let scrollSteps = 0;

  try {
    session = await openBrowserSession(options);
    const page = session.page;
    const mainFrame = page.mainFrame();

    page.on('response', (response) => {
      try {
        const request = response.request();
        if (
          request.resourceType() === 'document' &&
          request.isNavigationRequest() &&
          response.frame() === mainFrame
        ) {
          documentStatus = response.status();
        }
      } catch {
        // A response without a readable request/frame is not the page document.
      }
    });

    if (loginWait !== undefined) {
      // First pass shows the site's login wall. The user logs in inside the
      // opened window; only after the authenticated selector appears do we
      // reopen the target and start the probe.
      const loginNavigationError = await navigateTo(page, target.url.href);
      await waitForLoginSelector(
        page,
        loginWait,
        session.profileDir ?? DEFAULT_PROFILE_DIR,
        loginNavigationError,
      );
      warnings.push(
        `Login selector observed (${loginWait.selector}); reopened the target with the persistent profile.`,
      );
      const postLoginError = await navigateTo(page, target.url.href);
      if (postLoginError !== undefined) {
        warnings.push(`Navigation failed after login: ${postLoginError}`);
      }
    } else {
      const navigationError = await navigateTo(page, target.url.href);
      if (navigationError !== undefined) {
        // A redirect, timeout or client challenge can still leave a readable page.
        warnings.push(`Navigation failed: ${navigationError}`);
      }
    }

    const readPageIdentity = async (): Promise<void> => {
      finalUrl = page.url();
      try {
        pageTitle = await page.title();
      } catch (error) {
        warnings.push(`Failed to read the page title: ${errorMessage(error)}`);
      }
    };

    // Check block signals before paying the hydration wait or scrolling. A
    // 403, a captcha interstitial or a login redirect is already terminal.
    await readPageIdentity();
    if (!samePlatformHost(target.url.href, finalUrl)) {
      blocked = 'region_redirect';
      warnings.push(
        `Redirected outside the requested platform host (${finalUrl}); region redirects are out of scope`,
      );
    }
    const preHydrationSignals: BlockedSignals = {
      finalUrl,
      ...(pageTitle === undefined ? {} : { title: pageTitle }),
      ...(documentStatus === undefined ? {} : { documentStatus }),
    };
    const preHydrationBlock =
      blocked === undefined && shouldSkipHydration(preHydrationSignals)
        ? detectBlocked(preHydrationSignals)
        : undefined;

    if (preHydrationBlock !== undefined) {
      blocked = preHydrationBlock;
    } else if (blocked === undefined) {
      await waitForHydration(page, options.platform, target.pageType, warnings);
      await readPageIdentity();
      if (!samePlatformHost(target.url.href, finalUrl)) {
        blocked = 'region_redirect';
        warnings.push(
          `Redirected outside the requested platform host (${finalUrl}); region redirects are out of scope`,
        );
      }

      const postHydrationSignals: BlockedSignals = {
        finalUrl,
        ...(pageTitle === undefined ? {} : { title: pageTitle }),
        ...(documentStatus === undefined ? {} : { documentStatus }),
      };
      blocked = blocked ?? detectBlocked(postHydrationSignals);
    }

    if (blocked === undefined) {
      for (let step = 0; step < options.scroll; step += 1) {
        try {
          await scrollToBottom(page);
        } catch (error) {
          warnings.push(`Scroll step ${step + 1} failed: ${errorMessage(error)}`);
          break;
        }

        await page.waitForTimeout(scrollJitterMs());
        scrollSteps += 1;
      }

      await readPageIdentity();
      const postScrollSignals: BlockedSignals = {
        finalUrl,
        ...(pageTitle === undefined ? {} : { title: pageTitle }),
        ...(documentStatus === undefined ? {} : { documentStatus }),
      };
      blocked = samePlatformHost(target.url.href, finalUrl)
        ? detectBlocked(postScrollSignals)
        : 'region_redirect';
    }

    try {
      html = await page.content();
    } catch (error) {
      warnings.push(`Failed to serialize the live DOM: ${errorMessage(error)}`);
    }

    const document = html.length > 0 ? pageDocument(html, finalUrl, warnings) : undefined;
    if (document !== undefined && blocked === undefined) {
      const liveContext = probe.adapter.detectPage(finalUrl, document);
      const adapterReason =
        'blockedReason' in liveContext && typeof liveContext.blockedReason === 'string'
          ? liveContext.blockedReason
          : undefined;
      const adapterBlock = detectBlocked({
        finalUrl,
        ...(pageTitle === undefined ? {} : { title: pageTitle }),
        ...(documentStatus === undefined ? {} : { documentStatus }),
        ...(adapterReason === undefined ? {} : { reason: adapterReason }),
      });

      if (adapterBlock !== undefined) {
        blocked = adapterBlock;
      } else {
        const reported = resolveReportedPageType(liveContext.pageType, target.pageType);
        pageType = reported.type;
        pageTypeSource = reported.source;

        if (pageType === 'search' || pageType === 'listing') {
          try {
            const result = await extractionResultFor(probe.adapter, pageType, document);
            items = result.items;
            itemType = result.itemType;
            completeness = result.completeness;
            warnings.push(...result.warnings);
          } catch (error) {
            blocked = blockedKindFromError(error);
            if (blocked === undefined) {
              extractionError = errorMessage(error);
              warnings.push(`Adapter extraction failed: ${extractionError}`);
            }
          }
        } else {
          warnings.push(
            `Adapter detected page type "${pageType}" after load; expected search or listing`,
          );
        }
      }
    }

    if (blocked !== undefined) {
      warnings.push(`Blocked (${blocked}); the probe did not attempt to bypass it.`);
      // A captcha/login/error page is not a search or listing page, even when
      // the requested URL was one. Keep the requested type in
      // `requestedPageType` and report the observed page as unknown.
      pageType = 'unknown';
      pageTypeSource = undefined;
    }
    return buildProbeReport({
      platform: options.platform,
      requestedUrl: options.url,
      finalUrl,
      requestedPageType: target.pageType,
      startedAt,
      finishedAt: new Date().toISOString(),
      scrollSteps,
      readable: isProbeReadable({
        finalUrl,
        htmlLength: html.length,
        ...(documentStatus === undefined ? {} : { documentStatus }),
      }),
      ...(blocked === undefined ? {} : { blocked }),
      pageType,
      ...(pageTypeSource === undefined ? {} : { pageTypeSource }),
      ...(pageTitle === undefined ? {} : { pageTitle }),
      ...(documentStatus === undefined ? {} : { documentStatus }),
      itemType,
      completeness,
      items,
      extractionMethod: probe.extractionMethod,
      ...(extractionError === undefined ? {} : { extractionError }),
      warnings,
    });
  } finally {
    await session?.close();
  }
}

function usage(): string {
  return [
    'Usage: vpx tools/marketplace-probe/probe.ts --platform <etsy|temu|amazon> --url <url> [options]',
    '',
    'Options:',
    `  --scroll <n>   Scroll steps after hydration (default: ${DEFAULT_SCROLL_STEPS}, max: ${MAX_SCROLL_STEPS})`,
    '  --out <path>   Write the JSON report to this file',
    `  --profile <dir> Persistent Chromium profile (default: ${DEFAULT_PROFILE_DIR})`,
    '  --headed       Show the persistent Chromium window (default for profiles)',
    '  --headless     Hide the persistent Chromium window',
    '  --login-selector <css>  Wait for this selector while the user logs in',
    `  --login-timeout-ms <ms> Login wait (default: ${DEFAULT_LOGIN_TIMEOUT_MS}, max: ${MAX_LOGIN_TIMEOUT_MS})`,
    '  --login-only   Open the page headed, wait for the selector, then exit',
    '  --help         Show this help',
    '',
    'Default mode uses a fresh headless context without stored logins or cookies',
    'for deterministic CI runs. Supplying --profile or any login option switches',
    'to a persistent, user-logged-in Chromium profile. With --login-selector the',
    'probe waits for the authenticated page, reopens the target, then hydrates and',
    'extracts. Cookies and headers are never read, and blocks are never bypassed.',
    '',
    'Login once:',
    "  pnpm marketplace:login --platform etsy --url 'https://www.etsy.com/search?q=ceramic+mug' --login-selector '[data-account-menu]'",
    'Then probe with the preserved profile:',
    "  pnpm marketplace:probe --platform etsy --url 'https://www.etsy.com/search?q=ceramic+mug' --profile .marketplace-captures/profile",
  ].join('\n');
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(usage());
    return;
  }

  const options = parseProbeArgs(argv);

  if (options.loginOnly === true) {
    const result = await runLoginOnly(options);
    console.log(
      [
        `marketplace login: ${options.platform}`,
        `  profile: ${result.profileDir}`,
        `  selector: ${result.loginSelector}`,
        `  waited: ${result.waitedMs}ms`,
        '  status: logged in; profile preserved',
        `  next: pnpm marketplace:probe --platform ${options.platform} --url '${options.url}' --profile '${result.profileDir}'`,
      ].join('\n'),
    );
    return;
  }

  const report = await runProbe(options);

  console.log(formatProbeReport(report));

  if (options.out !== undefined) {
    const outPath = resolve(options.out);
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, serializeProbeReport(report));
    console.log(`  report: ${outPath}`);
  }

  if (!report.readable) {
    console.error('marketplace probe: page-unreadable (error/blank final URL or no readable DOM)');
    process.exitCode = 1;
  } else if (report.extractionError !== undefined) {
    console.error('marketplace probe: adapter-extraction-failed');
    process.exitCode = 1;
  }
}
const entryPoint = process.argv[1];
if (entryPoint !== undefined && pathToFileURL(resolve(entryPoint)).href === import.meta.url) {
  main().catch((error: unknown) => {
    console.error(`marketplace probe: ${errorMessage(error)}`);
    process.exitCode = 1;
  });
}
