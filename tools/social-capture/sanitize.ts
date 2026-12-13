import { readFile, stat, writeFile, mkdir } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { JSDOM } from 'jsdom';

import {
  CAPTURED_FIXTURES_DIR,
  CAPTURED_MANIFEST_FILE,
  MANIFEST_VERSION,
  REDDIT_PARTIAL_CONTENT_TYPE,
  SANITIZER_VERSION,
  isFixtureKind,
  isInstagramGraphqlSource,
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
/**
 * Public engagement counters are not personal data. Numeric strings under
 * these keys are emitted as numbers so fixture replay can validate the metric
 * the adapter maps; every other string still becomes a pseudonym.
 */
const COUNTER_KEY =
  /(^|_)(view_count|views_count|like_count|likes_count|comment_count|comments_count|reply_count|replies_count|repost_count|retweet_count|quote_count|bookmark_count|favorite_count|digg_count|share_count|collect_count|play_count|save_count|follower_count|following_count|subscriber_count|reaction_count|score|total|count|child_comment_count|reply_comment_total|length_seconds|duration)(_|$)/;
/**
 * Timestamps describe when public content was published, not who captured it.
 * Parseable timestamps are normalized to ISO-8601 and numeric epoch strings to
 * numbers so detail adapters can prove their publishedAt mapping.
 */
const TIMESTAMP_KEY =
  /(^|_)(created_at|created|creation_time|create_time|created_timestamp|published_at|published|publish_date|published_time|upload_date|taken_at|timestamp|date)(_|$)/;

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

/**
 * Instagram identifies the same media object three ways: bare pk
 * (`392014...`), composite id (`392014..._697817...`) and the comments
 * endpoint's `POLARIS_392014...`. Canonicalizing before hashing keeps detail
 * and comment fixtures pointing at the same pseudonymous post.
 */
function canonicalInstagramMediaId(value: string): string | undefined {
  if (/^POLARIS_\d+$/.test(value)) {
    return value.slice('POLARIS_'.length);
  }
  const composite = /^(\d+)_(\d+)$/.exec(value);
  return composite?.[1];
}

function sanitizeString(value: string, key: string, platform: SocialPlatform): string {
  if (value.length === 0) {
    return value;
  }

  if (platform === 'instagram') {
    const canonical = canonicalInstagramMediaId(value);
    if (canonical !== undefined) {
      value = canonical;
    }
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

/** Numeric-string engagement counter, or undefined when it is not one. */
function numericCounter(value: string, key: string): number | undefined {
  if (!COUNTER_KEY.test(normalizeKey(key)) || !/^\d+$/.test(value)) {
    return undefined;
  }
  const numeric = Number(value);
  return Number.isSafeInteger(numeric) && numeric >= 0 ? numeric : undefined;
}

/**
 * Public timestamp value in its fixture-safe form: ISO-8601 for parseable date
 * text and a number for epoch-second/millisecond strings.
 */
function safeTimestamp(value: string, key: string): string | number | undefined {
  const normalizedKey = normalizeKey(key);
  if (!TIMESTAMP_KEY.test(normalizedKey) || ID_KEY.test(normalizedKey)) {
    return undefined;
  }
  if (/^\d{9,13}$/.test(value)) {
    const numeric = Number(value);
    return Number.isSafeInteger(numeric) ? numeric : undefined;
  }
  if (!/[A-Za-z]/.test(value)) {
    return undefined;
  }
  const timestamp = Date.parse(value);
  return Number.isNaN(timestamp) ? undefined : new Date(timestamp).toISOString();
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
    const counter = numericCounter(value, keyHint);
    if (counter !== undefined) {
      return counter;
    }
    const timestamp = safeTimestamp(value, keyHint);
    if (timestamp !== undefined) {
      return timestamp;
    }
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

const REDDIT_HOST = 'reddit.com';
const REDDIT_WEB_ORIGIN = 'https://www.reddit.com';
const REDDIT_TRACKING_ATTRIBUTE = 'data-faceplate-tracking-context';
const REDDIT_FULLNAME_PATTERN = /^t[1235]_[A-Za-z0-9]+$/;
const REDDIT_FULLNAME_TOKEN = /t[1235]_[A-Za-z0-9]+/g;

/**
 * Attributes that carry a URL and must never keep a real host, path id or
 * media token. Relative post permalinks keep their shape so the adapter can
 * still derive a canonical URL; every other URL becomes a pseudonym.
 */
const REDDIT_URL_ATTRIBUTES = new Set([
  'href',
  'src',
  'srcset',
  'poster',
  'content-href',
  'permalink',
  'gallery',
  'reload-url',
  'action',
  'formaction',
  'xlink:href',
  'xmlns',
  'data-src',
  'data-srcset',
  'data-lazy-src',
  'data-lazy-srcset',
  'imagesrcset',
]);

/** Attributes that are explicit text fields (title, alt, tooltip). */
const REDDIT_TEXT_ATTRIBUTES = new Set(['aria-label', 'alt', 'title', 'post-title']);

/** Attributes that may embed a Reddit fullname and must keep hashed suffixes. */
const REDDIT_ID_ATTRIBUTES = new Set([
  'id',
  'for',
  'post-id',
  'data-post-id',
  'thing-id',
  'data-thing-id',
  'parent-id',
  'data-parent-id',
  'fullname',
  'data-fullname',
  'author-id',
  'data-author-id',
  'subreddit-id',
  'data-subreddit-id',
]);

/** Viewer/session attributes that are never needed in a fixture. */
const REDDIT_REMOVED_ATTRIBUTES = new Set([
  'user-id',
  'user-logged-in',
  'navigation-session-id',
  'data-ks-item',
  'mod-tools-host',
  'moderation-verdict',
  'item-state',
  'is-desktop-viewport',
]);

/** Explicit attributes on a subreddit-feed `<shreddit-post>`. */
const REDDIT_SHREDDIT_ATTRIBUTES = new Set([
  'id',
  'post-id',
  'permalink',
  'post-title',
  'author',
  'author-id',
  'subreddit-name',
  'subreddit-id',
  'subreddit-prefixed-name',
  'score',
  'comment-count',
  'created-timestamp',
  'post-type',
  'domain',
  'content-href',
  'award-count',
  'award-id',
  'award-icon-url',
  'upvote-ratio',
  'is-nsfw',
  'is-spoiler',
  'is-crosspost',
  'gallery',
  'view-context',
  'view-type',
  'post-language',
  'feedindex',
]);

/**
 * Structural enum-like values that are safe to keep. They describe response
 * shape (action kind, discovery unit, post type), not user identity or text.
 */
const REDDIT_STRUCTURAL_VALUES = new Set([
  'post',
  'community',
  'snippet',
  'thumbnail',
  'search_posts',
  'posts',
  'Posts',
  'serp_listing',
  'search',
  'UNAVAILABLE',
  'cardView',
  'SubredditFeed',
  'image',
  'gallery',
  'video',
  'text',
  'crosspost',
  'link',
  'customPost',
  'self',
  'best',
  'hot',
  'new',
  'top',
  'DAY',
  'WEEK',
  'MONTH',
  'YEAR',
  'ALL',
]);

function isRedditHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return host === REDDIT_HOST || host.endsWith(`.${REDDIT_HOST}`);
}

/** Pseudonymizes a Reddit fullname while keeping its `tN_` entity prefix. */
function redditFullnamePseudonym(platform: SocialPlatform, value: string): string {
  const match = /^t([1235])_/.exec(value);
  if (match === null) {
    return `id:${hash12(platform, 'id', value)}`;
  }
  return `t${match[1]}_${hash12(platform, 'reddit-id', value)}`;
}

/** Suffix for a bare post id in a permalink path; matches the `t3_` fullname. */
function redditPostPathSuffix(platform: SocialPlatform, value: string): string {
  const fullname = value.startsWith('t3_') ? value : `t3_${value}`;
  return hash12(platform, 'reddit-id', fullname);
}

function redditSubredditName(platform: SocialPlatform, value: string): string {
  const name = value.startsWith('r/') ? value.slice(2) : value;
  return `subreddit_${hash12(platform, 'reddit-subreddit', name)}`;
}

function redditUserName(platform: SocialPlatform, value: string): string {
  const name = value.startsWith('u/') ? value.slice(2) : value;
  return `user_${hash12(platform, 'reddit-user', name)}`;
}

function redditTextPseudonym(platform: SocialPlatform, value: string): string {
  return `text:${hash12(platform, 'text', value)}`;
}

function redditNamePseudonym(platform: SocialPlatform, value: string): string {
  return `name:${hash12(platform, 'name', value)}`;
}

function redditPseudonymUrl(platform: SocialPlatform, value: string): string {
  return `https://example.invalid/${hash12(platform, 'url', value)}`;
}

function redditStructuralValue(value: string): string | undefined {
  return REDDIT_STRUCTURAL_VALUES.has(value) ? value : undefined;
}

/**
 * Sanitizes a Reddit query string while keeping its parameter names and order.
 * Search text and cursors are pseudonymized; structural filters are kept.
 */
function redditQueryPseudonym(platform: SocialPlatform, query: URLSearchParams): string {
  const sanitized = new URLSearchParams();

  for (const [key, value] of query) {
    if (key === 'q') {
      sanitized.set(key, `query:${hash12(platform, 'reddit-query', value)}`);
    } else if (key === 'cursor' || key === 'after') {
      sanitized.set(key, `cursor:${hash12(platform, 'cursor', value)}`);
    } else if (key === 'name') {
      sanitized.set(key, redditSubredditName(platform, value));
    } else if (
      key === 'type' ||
      key === 't' ||
      key === 'sort' ||
      key === 'feedLength' ||
      key === 'adDistance' ||
      key === 'distance'
    ) {
      sanitized.set(key, redditStructuralValue(value) ?? value);
    } else if (/^\d+$/.test(value)) {
      sanitized.set(key, value);
    } else {
      sanitized.set(key, `str:${hash12(platform, 'reddit-query', `${key}=${value}`)}`);
    }
  }

  const serialized = sanitized.toString();
  return serialized.length === 0 ? '' : `?${serialized}`;
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Sanitizes a Reddit URL attribute.
 *
 * Post permalinks keep `/r/<subreddit>/comments/<post>/<slug>/` so an adapter
 * can derive a canonical URL; subreddit, post and slug identifiers become
 * deterministic pseudonyms. Search partial pagination keeps its path and query
 * parameter shape. Every other absolute or relative URL becomes
 * `https://example.invalid/<hash12>`.
 */
function sanitizeRedditUrl(platform: SocialPlatform, raw: string): string {
  const value = raw.trim();
  if (value.length === 0) {
    return value;
  }

  let url: URL;
  try {
    url = new URL(value, REDDIT_WEB_ORIGIN);
  } catch {
    return redditPseudonymUrl(platform, value);
  }

  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !isRedditHostname(url.hostname)) {
    return redditPseudonymUrl(platform, url.href);
  }

  const path = url.pathname;

  if (path === '/svc/shreddit/search/' || path === '/svc/shreddit/search') {
    return `${path}${redditQueryPseudonym(platform, url.searchParams)}`;
  }

  const postMatch = /^\/r\/([^/]+)\/comments\/([^/]+)(?:\/([^/]*))?\/?$/.exec(path);
  if (postMatch !== null) {
    const subreddit = redditSubredditName(platform, safeDecodeURIComponent(postMatch[1] ?? ''));
    const post = redditPostPathSuffix(platform, safeDecodeURIComponent(postMatch[2] ?? ''));
    const slug = safeDecodeURIComponent(postMatch[3] ?? '');
    const slugPart = slug.length === 0 ? '' : `post_${hash12(platform, 'reddit-slug', slug)}/`;
    return `/r/${subreddit}/comments/${post}/${slugPart}`;
  }

  const subredditMatch = /^\/r\/([^/]+)(\/.*)?$/.exec(path);
  if (subredditMatch !== null) {
    const subreddit = redditSubredditName(
      platform,
      safeDecodeURIComponent(subredditMatch[1] ?? ''),
    );
    const rest = subredditMatch[2] ?? '/';
    return `/r/${subreddit}${rest.length === 0 ? '/' : rest}`;
  }

  const userMatch = /^\/(user|u)\/([^/]+)(\/.*)?$/.exec(path);
  if (userMatch !== null) {
    const prefix = userMatch[1] ?? 'user';
    const user = redditUserName(platform, safeDecodeURIComponent(userMatch[2] ?? ''));
    const rest = userMatch[3] ?? '/';
    return `/${prefix}/${user}${rest.length === 0 ? '/' : rest}`;
  }

  const hoverCardMatch = /^\/svc\/shreddit\/community-hover-card\/([^/]+)\/?$/.exec(path);
  if (hoverCardMatch !== null) {
    return `/svc/shreddit/community-hover-card/${redditSubredditName(
      platform,
      safeDecodeURIComponent(hoverCardMatch[1] ?? ''),
    )}/`;
  }

  const morePostsMatch = /^\/svc\/shreddit\/community-more-posts\/([^/]+)\/?$/.exec(path);
  if (morePostsMatch !== null) {
    const sort = redditStructuralValue(morePostsMatch[1] ?? '') ?? 'feed';
    return `/svc/shreddit/community-more-posts/${sort}/${redditQueryPseudonym(
      platform,
      url.searchParams,
    )}`;
  }

  return redditPseudonymUrl(platform, url.href);
}

/** Replaces every Reddit fullname embedded in an id-like attribute. */
function sanitizeRedditEmbeddedIds(platform: SocialPlatform, value: string): string {
  return value.replace(REDDIT_FULLNAME_TOKEN, (match) =>
    REDDIT_FULLNAME_PATTERN.test(match) ? redditFullnamePseudonym(platform, match) : match,
  );
}

/** Sanitizes one tracking-context JSON value, keeping only structural enums. */
function sanitizeRedditTrackingNode(
  value: unknown,
  platform: SocialPlatform,
  path: readonly string[],
): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeRedditTrackingNode(item, platform, path));
  }

  if (isRecord(value)) {
    const result: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      result[key] = sanitizeRedditTrackingNode(child, platform, [...path, key]);
    }
    return result;
  }

  if (typeof value !== 'string') {
    return value;
  }

  const keyPath = path.join('.');
  const lastKey = path[path.length - 1] ?? '';

  switch (keyPath) {
    case 'action_info.type':
    case 'search.safe_search':
    case 'search.structure_type':
    case 'discovery_unit.id':
    case 'discovery_unit.name':
    case 'discovery_unit.title':
    case 'discovery_unit.type':
      return redditStructuralValue(value) ?? `str:${hash12(platform, 'str', value)}`;
    case 'post.id':
    case 'profile.id':
    case 'subreddit.id':
    case 'search.snippet_id':
    case 'discovery_unit.items':
      return REDDIT_FULLNAME_PATTERN.test(value)
        ? redditFullnamePseudonym(platform, value)
        : `id:${hash12(platform, 'id', value)}`;
    case 'post.title':
    case 'search.snippet':
      return redditTextPseudonym(platform, value);
    case 'profile.name':
      return redditNamePseudonym(platform, value);
    case 'subreddit.name':
      return redditSubredditName(platform, value);
    default:
      break;
  }

  if (REDDIT_FULLNAME_PATTERN.test(value)) {
    return redditFullnamePseudonym(platform, value);
  }

  const normalizedKey = normalizeKey(lastKey);
  if (normalizedKey === 'id' || normalizedKey.endsWith('_id')) {
    return `id:${hash12(platform, 'id', value)}`;
  }
  if (NAME_KEY.test(normalizedKey)) {
    return redditNamePseudonym(platform, value);
  }
  if (TEXT_KEY.test(normalizedKey)) {
    return redditTextPseudonym(platform, value);
  }
  if (URL_KEY.test(normalizedKey) || isAbsoluteHttpUrl(value)) {
    return redditPseudonymUrl(platform, value);
  }
  return `str:${hash12(platform, 'str', value)}`;
}

/** Sanitizes the repeated `data-faceplate-tracking-context` JSON attribute. */
function sanitizeRedditTrackingAttribute(element: Element, platform: SocialPlatform): void {
  const raw = element.getAttribute(REDDIT_TRACKING_ATTRIBUTE);
  if (raw === null) {
    return;
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    element.setAttribute(
      REDDIT_TRACKING_ATTRIBUTE,
      JSON.stringify(sanitizeRedditTrackingNode(parsed, platform, [])),
    );
  } catch {
    // A malformed tracking blob is unknown shape; never pass it through.
    element.setAttribute(REDDIT_TRACKING_ATTRIBUTE, '{}');
  }
}

/** Sanitizes explicit attributes on a subreddit-feed `<shreddit-post>`. */
function sanitizeRedditShredditPost(element: Element, platform: SocialPlatform): void {
  for (const name of REDDIT_REMOVED_ATTRIBUTES) {
    element.removeAttribute(name);
  }

  for (const attribute of Array.from(element.attributes)) {
    const name = attribute.name.toLowerCase();
    const value = attribute.value;

    switch (name) {
      case 'id':
      case 'post-id':
      case 'author-id':
      case 'subreddit-id':
        element.setAttribute(attribute.name, redditFullnamePseudonym(platform, value));
        break;
      case 'permalink':
      case 'content-href':
      case 'gallery':
      case 'award-icon-url':
        element.setAttribute(attribute.name, sanitizeRedditUrl(platform, value));
        break;
      case 'post-title':
        if (value.trim().length > 0) {
          element.setAttribute(attribute.name, redditTextPseudonym(platform, value.trim()));
        }
        break;
      case 'author':
        element.setAttribute(attribute.name, redditNamePseudonym(platform, value.trim()));
        break;
      case 'subreddit-name':
        element.setAttribute(attribute.name, redditSubredditName(platform, value.trim()));
        break;
      case 'subreddit-prefixed-name':
        element.setAttribute(attribute.name, `r/${redditSubredditName(platform, value.trim())}`);
        break;
      case 'domain':
        element.setAttribute(
          attribute.name,
          value.startsWith('self.')
            ? `self.${redditSubredditName(platform, value.slice('self.'.length).trim())}`
            : `domain:${hash12(platform, 'domain', value)}`,
        );
        break;
      case 'post-type':
      case 'view-context':
      case 'view-type':
      case 'post-language':
        element.setAttribute(
          attribute.name,
          redditStructuralValue(value) ?? `str:${hash12(platform, 'str', value)}`,
        );
        break;
      case 'award-id':
        element.setAttribute(attribute.name, `id:${hash12(platform, 'id', value)}`);
        break;
      case 'score':
      case 'comment-count':
      case 'created-timestamp':
      case 'award-count':
      case 'upvote-ratio':
      case 'feedindex':
      case 'is-nsfw':
      case 'is-spoiler':
      case 'is-crosspost':
        break;
      default:
        break;
    }
  }
}

/**
 * Parses a Reddit `text/vnd.reddit.partial+html` response and returns an
 * equivalent HTML fragment with every user-controlled value replaced:
 *
 * - `t3_`/`t1_`/`t2_`/`t5_` fullnames keep their prefix and get a hash suffix;
 * - author handles, subreddit names, titles and snippets become pseudonyms;
 * - permalinks keep their `/r/.../comments/.../` shape with hashed segments;
 * - tracking-context JSON is recursively sanitized while counters, booleans,
 *   timestamps, structural enums and pagination parameter names survive;
 * - thumbnail and media URLs become `https://example.invalid/<hash12>`.
 *
 * The output is deterministic for the same input and platform.
 */
export function sanitizeRedditPartialHtml(html: string, platform: SocialPlatform): string {
  const dom = new JSDOM(html, { contentType: 'text/html' });
  const document = dom.window.document;

  for (const element of document.querySelectorAll(`[${REDDIT_TRACKING_ATTRIBUTE}]`)) {
    sanitizeRedditTrackingAttribute(element, platform);
  }

  for (const element of document.querySelectorAll('shreddit-post')) {
    sanitizeRedditShredditPost(element, platform);
  }

  for (const element of document.querySelectorAll('*')) {
    const isShredditPost = element.localName === 'shreddit-post';

    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();

      if (name === REDDIT_TRACKING_ATTRIBUTE) {
        continue;
      }
      if (REDDIT_REMOVED_ATTRIBUTES.has(name)) {
        element.removeAttribute(attribute.name);
        continue;
      }
      if (isShredditPost && REDDIT_SHREDDIT_ATTRIBUTES.has(name)) {
        continue;
      }
      if (name === 'nonce') {
        element.setAttribute(attribute.name, `nonce:${hash12(platform, 'token', attribute.value)}`);
        continue;
      }
      if (REDDIT_URL_ATTRIBUTES.has(name)) {
        element.setAttribute(attribute.name, sanitizeRedditUrl(platform, attribute.value));
        continue;
      }
      if (REDDIT_ID_ATTRIBUTES.has(name)) {
        element.setAttribute(attribute.name, sanitizeRedditEmbeddedIds(platform, attribute.value));
        continue;
      }
      if (name === 'label') {
        const label = attribute.value.trim();
        if (label.startsWith('r/')) {
          element.setAttribute(
            attribute.name,
            `r/${redditSubredditName(platform, label.slice(2))}`,
          );
        } else if (label.startsWith('u/')) {
          element.setAttribute(attribute.name, `u/${redditUserName(platform, label.slice(2))}`);
        } else if (label.length > 0) {
          element.setAttribute(attribute.name, redditTextPseudonym(platform, label));
        }
        continue;
      }
      if (REDDIT_TEXT_ATTRIBUTES.has(name)) {
        if (name === 'title' && element.localName === 'time') {
          continue;
        }
        const text = attribute.value.trim();
        if (text.length > 0) {
          element.setAttribute(attribute.name, redditTextPseudonym(platform, text));
        }
        continue;
      }

      // Any other attribute that embeds a fullname keeps its hashed suffix.
      const replaced = sanitizeRedditEmbeddedIds(platform, attribute.value);
      if (replaced !== attribute.value) {
        element.setAttribute(attribute.name, replaced);
      }
    }
  }

  // Text nodes carry titles, snippets and visible subreddit names. Keep only
  // structural text: timeago labels, counter labels/numbers and the r/ prefix.
  const walker = document.createTreeWalker(document.body, 4 /* SHOW_TEXT */);
  const textNodes: Text[] = [];
  while (walker.nextNode()) {
    if (walker.currentNode.nodeType === 3) {
      textNodes.push(walker.currentNode as Text);
    }
  }

  for (const node of textNodes) {
    const raw = node.nodeValue ?? '';
    const text = raw.trim();
    if (text.length === 0 || text === 'r/' || text === 'u/' || text === '•') {
      continue;
    }

    const parent = node.parentElement;
    if (parent === null) {
      continue;
    }
    const tag = parent.tagName.toLowerCase();
    if (tag === 'script' || tag === 'style' || tag === 'noscript') {
      continue;
    }
    if (tag === 'time' || tag === 'faceplate-number') {
      continue;
    }
    if (parent.closest('[data-testid="search-counter-row"]') !== null) {
      continue;
    }

    node.nodeValue = redditTextPseudonym(platform, text);
  }

  // Inline bootstrap scripts can carry opaque module ids or page state. The
  // adapter never reads them, so drop them instead of committing a text
  // pass-through the privacy gate cannot inspect.
  for (const element of document.querySelectorAll('script, style, noscript')) {
    element.remove();
  }

  return document.body.innerHTML;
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
  const contentType = normalizeContentType(rawContentType);

  let body: unknown;
  if (contentType === REDDIT_PARTIAL_CONTENT_TYPE) {
    if (platform !== 'reddit') {
      throw new Error(
        `${REDDIT_PARTIAL_CONTENT_TYPE} is only supported for reddit, not ${platform}: ${responsePath}`,
      );
    }
    if (typeof response.body !== 'string' || response.body.trim().length === 0) {
      throw new Error(`Reddit partial response body is not HTML text: ${responsePath}`);
    }

    body = {
      ...(typeof response.status === 'number' ? { status: response.status } : {}),
      contentType,
      capturedAt,
      body: sanitizeRedditPartialHtml(response.body, platform),
    };
  } else if (
    platform === 'instagram' &&
    contentType === 'text/javascript' &&
    isInstagramGraphqlSource(rawUrl)
  ) {
    // The hook already parsed this JSON body; accept the real Instagram
    // content type without weakening the check for any other response.
    const graphqlBody =
      typeof response.body === 'string' ? (JSON.parse(response.body) as unknown) : response.body;
    body = sanitizeBody(graphqlBody, platform);
  } else {
    assertJsonContentType(rawContentType, responsePath);
    body = sanitizeBody(response.body, platform);
  }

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
