import {
  SocialCaptureCommentSchema,
  SocialCaptureRecordSchema,
  type JsonObject,
  type SocialCaptureAuthor,
  type SocialCaptureComment,
  type SocialCaptureMedia,
  type SocialCaptureProvenance,
  type SocialCaptureRecord,
  type SocialEngagement,
} from '@product-scout/contracts';

import type {
  SocialNormalizationResult,
  SocialNormalizeInput,
  SocialPageKind,
  SocialPlatformAdapter,
} from '@product-scout/platform-contract';

/**
 * TikTok search, detail and comment adapter.
 *
 * Search replays a sanitized `/api/search/general/full/` body, where results
 * arrive under `data`, each entry wrapping an `item`. Detail supports both the
 * embedded page payload (`{ itemInfo: { itemStruct } }`, which is what the
 * committed fixture is) and the network `/api/item/detail` shape (either
 * `itemInfo.itemStruct` or a top-level `itemStruct`), mapping exactly one
 * record. Comments replay `/api/comment/list`, including the embedded
 * `reply_comment` previews as child comments.
 *
 * Missing fields stay absent, malformed rows are dropped with bounded
 * warnings, and an unknown response shape yields a warning instead of a
 * guessed mapping.
 */

const TIKTOK_DOMAIN = 'tiktok.com';
const TIKTOK_SEARCH_URL = 'https://www.tiktok.com/search?q=';
const TIKTOK_NO_HANDLE_VIDEO_URL = 'https://www.tiktok.com/@/video/';
const TIKTOK_PROFILE_URL = 'https://www.tiktok.com/@';
const SEARCH_RESPONSE_PATH = '/api/search/general/full';
const DETAIL_RESPONSE_PATH = '/api/item/detail';
const COMMENTS_RESPONSE_PATH = '/api/comment/list';
const CAPTURE_ID_PREFIX = 'social-capture:tiktok:';

const MAX_TEXT_LENGTH = 20_000;
const MAX_HANDLE_LENGTH = 200;
const MAX_DISPLAY_NAME_LENGTH = 200;
const MAX_HASHTAG_LENGTH = 100;
const MAX_HASHTAGS = 100;
const MAX_PRODUCT_LINKS = 20;
const MAX_WARNINGS = 50;
const MAX_WARNING_LENGTH = 500;

const PRODUCT_LINK_PATTERN = /https?:\/\/[^\s<>"'`]+/gi;
const TRAILING_PUNCTUATION = /[.,;:!?)\]}]+$/;

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isTiktokHost(url: URL): boolean {
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  return host === TIKTOK_DOMAIN || host.endsWith(`.${TIKTOK_DOMAIN}`);
}

/** Matches an endpoint pathname with at most one trailing slash. */
function responsePath(url: URL): string {
  return url.pathname.endsWith('/') ? url.pathname.slice(0, -1) : url.pathname;
}

/**
 * Reads a non-empty string, trimming surrounding whitespace. Values longer
 * than the contract cap are truncated rather than dropped, because the field
 * itself is real and only its serialized bound is ours.
 */
function readNonEmptyString(value: unknown, maxLength?: number): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  return maxLength === undefined || trimmed.length <= maxLength
    ? trimmed
    : trimmed.slice(0, maxLength);
}

/** Reads a string or finite numeric platform id as a non-empty string. */
function readIdentifier(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return readNonEmptyString(value);
}

/** Reads a finite, non-negative integer; 0 is a real counter, not missing. */
function readNonNegativeInteger(value: unknown): number | undefined {
  return typeof value === 'number' &&
    Number.isFinite(value) &&
    Number.isInteger(value) &&
    value >= 0
    ? value
    : undefined;
}

/**
 * Reads Unix seconds from a number or a numeric string. TikTok sometimes
 * serializes counters as strings; a non-numeric string stays absent.
 */
function readUnixSeconds(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) {
      return undefined;
    }
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
  }
  return undefined;
}

/** Converts TikTok's Unix-seconds `createTime`/`create_time` to an ISO timestamp. */
function readPublishedAt(value: unknown): string | undefined {
  const seconds = readUnixSeconds(value);
  if (seconds === undefined) {
    return undefined;
  }
  const date = new Date(seconds * 1000);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

/** Accepts only absolute http(s) URLs; anything else stays absent. */
function readHttpUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** Reads the first usable URL from a TikTok avatar string or url_list. */
function readAvatarUrl(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return readHttpUrl(value);
  }
  if (!isRecord(value)) {
    return undefined;
  }

  const direct = readHttpUrl(value['url']);
  if (direct !== undefined) {
    return direct;
  }

  const urlList = value['url_list'];
  if (!Array.isArray(urlList)) {
    return undefined;
  }
  for (const entry of urlList) {
    const url = readHttpUrl(entry);
    if (url !== undefined) {
      return url;
    }
  }
  return undefined;
}

function readAuthorStats(item: JsonRecord): JsonRecord | undefined {
  const stats = item['authorStats'];
  if (isRecord(stats)) {
    return stats;
  }
  const statsV2 = item['authorStatsV2'];
  return isRecord(statsV2) ? statsV2 : undefined;
}

function readHandle(item: JsonRecord): string | undefined {
  const author = item['author'];
  return isRecord(author) ? readNonEmptyString(author['uniqueId'], MAX_HANDLE_LENGTH) : undefined;
}

function buildVideoUrl(handle: string | undefined, externalId: string): string {
  // TikTok's canonical no-handle form keeps the empty `@` segment; the
  // shorter `/video/<id>` URL 302s to /404.
  return handle === undefined
    ? `${TIKTOK_NO_HANDLE_VIDEO_URL}${externalId}`
    : `${TIKTOK_PROFILE_URL}${handle}/video/${externalId}`;
}

/**
 * Builds the author only when TikTok returns its stable numeric id. The
 * sanitizer blanks that id, so the fixture honestly has no author; a handle
 * alone is not enough to pass the author schema.
 */
function readAuthor(item: JsonRecord): SocialCaptureAuthor | undefined {
  const author = item['author'];
  if (!isRecord(author)) {
    return undefined;
  }

  const externalId = readNonEmptyString(author['id']);
  if (externalId === undefined) {
    return undefined;
  }

  const result: SocialCaptureAuthor = { externalId };
  const handle = readNonEmptyString(author['uniqueId'], MAX_HANDLE_LENGTH);
  if (handle !== undefined) {
    result.handle = handle;
  }
  const displayName = readNonEmptyString(author['nickname'], MAX_DISPLAY_NAME_LENGTH);
  if (displayName !== undefined) {
    result.displayName = displayName;
  }

  const avatarUrl =
    readAvatarUrl(author['avatarMedium']) ??
    readAvatarUrl(author['avatarThumb']) ??
    readAvatarUrl(author['avatarLarger']);
  if (avatarUrl !== undefined) {
    result.avatarUrl = avatarUrl;
  }

  const bio = readNonEmptyString(author['signature'], 2_000);
  if (bio !== undefined) {
    result.bio = bio;
  }

  const authorStats = readAuthorStats(item);
  if (authorStats !== undefined) {
    const followerCount = readNonNegativeInteger(authorStats['followerCount']);
    if (followerCount !== undefined) {
      result.followerCount = followerCount;
    }
    const followingCount = readNonNegativeInteger(authorStats['followingCount']);
    if (followingCount !== undefined) {
      result.followingCount = followingCount;
    }
    const postCount = readNonNegativeInteger(authorStats['videoCount']);
    if (postCount !== undefined) {
      result.postCount = postCount;
    }
  }

  if (typeof author['verified'] === 'boolean') {
    result.isVerified = author['verified'];
  }

  return result;
}

/** Comment users carry `uid`/`unique_id`/`nickname` instead of `id`. */
function readCommentAuthor(value: unknown): SocialCaptureAuthor | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const externalId = readIdentifier(value['uid']);
  if (externalId === undefined) {
    return undefined;
  }

  const result: SocialCaptureAuthor = { externalId };
  const handle = readNonEmptyString(value['unique_id'], MAX_HANDLE_LENGTH);
  if (handle !== undefined) {
    result.handle = handle;
  }
  const displayName = readNonEmptyString(value['nickname'], MAX_DISPLAY_NAME_LENGTH);
  if (displayName !== undefined) {
    result.displayName = displayName;
  }

  const avatarUrl =
    readAvatarUrl(value['avatar_medium']) ??
    readAvatarUrl(value['avatar_thumb']) ??
    readAvatarUrl(value['avatar_larger']);
  if (avatarUrl !== undefined) {
    result.avatarUrl = avatarUrl;
  }

  if (typeof value['verified'] === 'boolean') {
    result.isVerified = value['verified'];
  }

  return result;
}

const METRIC_FIELDS = [
  ['playCount', 'viewCount'],
  ['diggCount', 'likeCount'],
  ['commentCount', 'commentCount'],
  ['shareCount', 'shareCount'],
  ['collectCount', 'saveCount'],
] as const;

function readMetrics(item: JsonRecord): SocialEngagement | undefined {
  const stats = item['stats'];
  if (!isRecord(stats)) {
    return undefined;
  }

  const metrics: SocialEngagement = {};
  for (const [source, target] of METRIC_FIELDS) {
    const value = readNonNegativeInteger(stats[source]);
    if (value !== undefined) {
      metrics[target] = value;
    }
  }

  return Object.keys(metrics).length > 0 ? metrics : undefined;
}

/** Prefers the display cover and falls back to the untouched origin cover. */
function readMedia(item: JsonRecord): SocialCaptureMedia[] | undefined {
  const video = item['video'];
  if (!isRecord(video)) {
    return undefined;
  }

  const url = readHttpUrl(video['cover']) ?? readHttpUrl(video['originCover']);
  if (url === undefined) {
    return undefined;
  }

  return [{ type: 'thumbnail', url }];
}

/** Dedupes challenge titles and bounds both their count and each length. */
function readHashtags(item: JsonRecord): string[] {
  const challenges = item['challenges'];
  if (!Array.isArray(challenges)) {
    return [];
  }

  const hashtags: string[] = [];
  const seen = new Set<string>();
  for (const challenge of challenges) {
    if (!isRecord(challenge)) {
      continue;
    }
    const title = readNonEmptyString(challenge['title'], MAX_HASHTAG_LENGTH);
    if (title === undefined || seen.has(title)) {
      continue;
    }

    seen.add(title);
    hashtags.push(title);
    if (hashtags.length >= MAX_HASHTAGS) {
      break;
    }
  }

  return hashtags;
}

/** Extracts unique absolute http(s) links from the caption, bounded to 20. */
function extractProductLinks(description: string | undefined): string[] {
  if (description === undefined) {
    return [];
  }

  const links: string[] = [];
  const seen = new Set<string>();
  for (const match of description.matchAll(PRODUCT_LINK_PATTERN)) {
    const candidate = match[0].replace(TRAILING_PUNCTUATION, '');
    const url = readHttpUrl(candidate);
    if (url === undefined || seen.has(url)) {
      continue;
    }

    seen.add(url);
    links.push(url);
    if (links.length >= MAX_PRODUCT_LINKS) {
      break;
    }
  }

  return links;
}

/**
 * Keeps a small, JSON-safe slice of unmapped item fields. Music is the one
 * cross-cutting field useful to later analysis; nested provider blobs
 * (`tt2dsp`, bitrate ladders) are intentionally excluded.
 */
function readAttributes(item: JsonRecord): JsonObject | undefined {
  const nested = item['itemStruct'];
  const source = isRecord(nested) ? nested : item;
  const music = source['music'];
  if (!isRecord(music)) {
    return undefined;
  }

  const entry: JsonObject = {};
  const id = readNonEmptyString(music['id']);
  if (id !== undefined) {
    entry['id'] = id;
  }
  const title = readNonEmptyString(music['title'], 500);
  if (title !== undefined) {
    entry['title'] = title;
  }
  const authorName = readNonEmptyString(music['authorName'], MAX_DISPLAY_NAME_LENGTH);
  if (authorName !== undefined) {
    entry['authorName'] = authorName;
  }
  const duration = readNonNegativeInteger(music['duration']);
  if (duration !== undefined) {
    entry['duration'] = duration;
  }

  return Object.keys(entry).length > 0 ? { music: entry } : undefined;
}

function firstIssueMessage(error: {
  issues: readonly { path: readonly PropertyKey[]; message: string }[];
}): string {
  const issue = error.issues[0];
  if (issue === undefined) {
    return 'unknown validation error';
  }
  const path = issue.path.join('.');
  return path.length > 0 ? `${path}: ${issue.message}` : issue.message;
}

/**
 * Adds one warning within the wire contract's bounded count and length.
 * Malformed batches must never turn into an unbounded warning list.
 */
function warn(warnings: string[], message: string): void {
  if (warnings.length >= MAX_WARNINGS) {
    return;
  }
  warnings.push(
    message.length <= MAX_WARNING_LENGTH
      ? message
      : `${message.slice(0, MAX_WARNING_LENGTH - 3)}...`,
  );
}

function buildProvenance(input: SocialNormalizeInput): SocialCaptureProvenance {
  const provenance: SocialCaptureProvenance = {
    accessMethod: 'user-assisted',
    provider: 'chrome-extension',
    sourceUrl: input.pageUrl.href,
    capturedAt: input.capturedAt,
  };
  if (input.authState !== undefined) {
    provenance.authState = input.authState;
  }
  return provenance;
}

function buildRecord(
  item: JsonRecord,
  input: SocialNormalizeInput,
): SocialCaptureRecord | undefined {
  const externalId = readNonEmptyString(item['id']);
  if (externalId === undefined) {
    return undefined;
  }

  const record: SocialCaptureRecord = {
    schemaVersion: 1,
    captureId: `${CAPTURE_ID_PREFIX}${externalId}`,
    platform: 'tiktok',
    externalId,
    kind: 'video',
    url: buildVideoUrl(readHandle(item), externalId),
    provenance: buildProvenance(input),
  };

  const text = readNonEmptyString(item['desc'], MAX_TEXT_LENGTH);
  if (text !== undefined) {
    record.text = text;
  }

  const author = readAuthor(item);
  if (author !== undefined) {
    record.author = author;
  }

  const publishedAt = readPublishedAt(item['createTime']);
  if (publishedAt !== undefined) {
    record.publishedAt = publishedAt;
  }

  const metrics = readMetrics(item);
  if (metrics !== undefined) {
    record.metrics = metrics;
  }

  const hashtags = readHashtags(item);
  if (hashtags.length > 0) {
    record.hashtags = hashtags;
  }

  const media = readMedia(item);
  if (media !== undefined) {
    record.media = media;
  }

  const productLinks = extractProductLinks(text);
  if (productLinks.length > 0) {
    record.productLinks = productLinks;
  }

  const attributes = readAttributes(item);
  if (attributes !== undefined) {
    record.attributes = attributes;
  }

  return record;
}

/**
 * Resolves the single item in a detail response.
 *
 * The embedded page payload and `/api/item/detail` both nest it under
 * `itemInfo.itemStruct`; the network shape may instead expose a top-level
 * `itemStruct`.
 */
function readDetailItem(body: unknown): JsonRecord | undefined {
  if (!isRecord(body)) {
    return undefined;
  }

  const itemInfo = body['itemInfo'];
  if (isRecord(itemInfo)) {
    const nested = itemInfo['itemStruct'];
    if (isRecord(nested)) {
      return nested;
    }
  }

  const direct = body['itemStruct'];
  return isRecord(direct) ? direct : undefined;
}

/** Whether the body at least claims to be a detail envelope. */
function hasDetailEnvelope(body: unknown): boolean {
  if (!isRecord(body)) {
    return false;
  }
  return isRecord(body['itemInfo']) || isRecord(body['itemStruct']);
}

/** Parses the numeric video id from a TikTok detail page URL, when present. */
function readVideoIdFromPageUrl(pageUrl: URL): string | undefined {
  const path = pageUrl.pathname.replace(/\/+$/, '');
  const patterns = [/^\/@[^/]+\/video\/([^/]+)$/, /^\/video\/([^/]+)$/];
  for (const pattern of patterns) {
    const match = pattern.exec(path);
    if (match !== null) {
      return readNonEmptyString(match[1]);
    }
  }
  return undefined;
}

/**
 * Reads a comment's `reply_id` as a real parent. TikTok uses `"0"` (or a
 * mirror of the post id) to mean "no reply parent", which must stay absent.
 */
function readParentExternalId(comment: JsonRecord, postExternalId: string): string | undefined {
  const replyId = readIdentifier(comment['reply_id']);
  if (replyId === undefined || replyId === '0' || replyId === postExternalId) {
    return undefined;
  }
  return replyId;
}

interface CommentBuildOptions {
  readonly label: string;
  readonly fallbackPostExternalId?: string;
  readonly parentExternalId?: string;
}

/**
 * Maps one comment object from `/api/comment/list`.
 *
 * The post id comes from `aweme_id`, falling back to the video id in the page
 * URL when the response omits it. Embedded reply previews pass the root
 * comment id as the parent instead of trusting their own `reply_id`.
 */
function buildComment(
  value: unknown,
  input: SocialNormalizeInput,
  options: CommentBuildOptions,
  warnings: string[],
): SocialCaptureComment | undefined {
  if (!isRecord(value)) {
    warn(warnings, `Skipped ${options.label}: expected a comment object.`);
    return undefined;
  }

  const externalId = readIdentifier(value['cid']);
  if (externalId === undefined) {
    warn(warnings, `Skipped ${options.label}: missing cid.`);
    return undefined;
  }

  const text = readNonEmptyString(value['text'], MAX_TEXT_LENGTH);
  if (text === undefined) {
    warn(warnings, `Skipped ${options.label} "${externalId}": missing text.`);
    return undefined;
  }

  const postExternalId = readIdentifier(value['aweme_id']) ?? options.fallbackPostExternalId;
  if (postExternalId === undefined) {
    warn(
      warnings,
      `Skipped ${options.label} "${externalId}": missing aweme_id and no video id in the page URL.`,
    );
    return undefined;
  }

  const comment: SocialCaptureComment = {
    schemaVersion: 1,
    captureId: `${CAPTURE_ID_PREFIX}${externalId}`,
    platform: 'tiktok',
    postExternalId,
    externalId,
    text,
    provenance: buildProvenance(input),
  };

  const parentExternalId = options.parentExternalId ?? readParentExternalId(value, postExternalId);
  if (parentExternalId !== undefined) {
    comment.parentExternalId = parentExternalId;
  }

  const author = readCommentAuthor(value['user']);
  if (author !== undefined) {
    comment.author = author;
  }

  const likeCount = readNonNegativeInteger(value['digg_count']);
  if (likeCount !== undefined) {
    comment.metrics = { likeCount };
  }

  const publishedAt = readPublishedAt(value['create_time']);
  if (publishedAt !== undefined) {
    comment.publishedAt = publishedAt;
  }

  const parsed = SocialCaptureCommentSchema.safeParse(comment);
  if (!parsed.success) {
    warn(
      warnings,
      `Dropped invalid TikTok comment "${externalId}": ${firstIssueMessage(parsed.error)}.`,
    );
    return undefined;
  }

  return parsed.data;
}

function normalizeSearch(input: SocialNormalizeInput): SocialNormalizationResult {
  const data = isRecord(input.body) ? input.body['data'] : undefined;
  if (!Array.isArray(data)) {
    return {
      posts: [],
      comments: [],
      warnings: ['TikTok response has an unknown shape: expected a data array.'],
    };
  }

  const posts: SocialCaptureRecord[] = [];
  const warnings: string[] = [];

  for (const entry of data) {
    if (!isRecord(entry)) {
      warn(warnings, 'Skipped a TikTok search entry that is not an object.');
      continue;
    }

    const item = entry['item'];
    if (!isRecord(item)) {
      warn(warnings, 'Skipped a TikTok search entry without an item object.');
      continue;
    }

    try {
      const record = buildRecord(item, input);
      if (record === undefined) {
        warn(warnings, 'Dropped a TikTok search item without an id.');
        continue;
      }

      const parsed = SocialCaptureRecordSchema.safeParse(record);
      if (!parsed.success) {
        warn(
          warnings,
          `Dropped invalid TikTok video "${record.externalId}": ${firstIssueMessage(parsed.error)}.`,
        );
        continue;
      }
      posts.push(parsed.data);
    } catch (error) {
      warn(warnings, `Dropped an unreadable TikTok search item: ${errorMessage(error)}.`);
    }
  }

  return { posts, comments: [], warnings };
}

function normalizeDetail(input: SocialNormalizeInput): SocialNormalizationResult {
  const item = readDetailItem(input.body);
  if (item === undefined) {
    return {
      posts: [],
      comments: [],
      warnings: [
        'TikTok detail response has no itemInfo.itemStruct or itemStruct object; the shape is unknown.',
      ],
    };
  }

  const expectedExternalId = readVideoIdFromPageUrl(input.pageUrl);
  const externalId = readNonEmptyString(item['id']);
  if (
    expectedExternalId !== undefined &&
    externalId !== undefined &&
    externalId !== expectedExternalId
  ) {
    return {
      posts: [],
      comments: [],
      warnings: [
        `Skipped TikTok detail item "${externalId}" because it does not match video "${expectedExternalId}" from the page URL.`,
      ],
    };
  }

  const warnings: string[] = [];
  try {
    const record = buildRecord(item, input);
    if (record === undefined) {
      warn(warnings, 'Dropped a TikTok detail item without an id.');
      return { posts: [], comments: [], warnings };
    }

    const parsed = SocialCaptureRecordSchema.safeParse(record);
    if (!parsed.success) {
      warn(
        warnings,
        `Dropped invalid TikTok video "${record.externalId}": ${firstIssueMessage(parsed.error)}.`,
      );
      return { posts: [], comments: [], warnings };
    }

    return { posts: [parsed.data], comments: [], warnings };
  } catch (error) {
    warn(warnings, `Dropped an unreadable TikTok detail item: ${errorMessage(error)}.`);
    return { posts: [], comments: [], warnings };
  }
}

function normalizeComments(input: SocialNormalizeInput): SocialNormalizationResult {
  const body = isRecord(input.body) ? input.body : undefined;
  const data = body === undefined ? undefined : body['comments'];
  if (!Array.isArray(data)) {
    return {
      posts: [],
      comments: [],
      warnings: ['TikTok comments response has an unknown shape: expected a comments array.'],
    };
  }

  const pageVideoId = readVideoIdFromPageUrl(input.pageUrl);
  const comments: SocialCaptureComment[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();

  for (const [index, entry] of data.entries()) {
    try {
      const comment = buildComment(
        entry,
        input,
        {
          label: `a comments entry at index ${index}`,
          ...(pageVideoId === undefined ? {} : { fallbackPostExternalId: pageVideoId }),
        },
        warnings,
      );
      if (comment === undefined || seen.has(comment.externalId)) {
        continue;
      }

      seen.add(comment.externalId);
      comments.push(comment);

      // TikTok embeds a bounded reply preview on some root comments. A full
      // preview is a comment object, so it becomes a child of that root.
      const root = isRecord(entry) ? entry : undefined;
      const previews = root === undefined ? undefined : root['reply_comment'];
      const previewList = Array.isArray(previews) ? previews : isRecord(previews) ? [previews] : [];

      for (const [previewIndex, preview] of previewList.entries()) {
        const child = buildComment(
          preview,
          input,
          {
            label: `a reply preview at index ${previewIndex} of comment "${comment.externalId}"`,
            fallbackPostExternalId: comment.postExternalId,
            parentExternalId: comment.externalId,
          },
          warnings,
        );
        if (child === undefined || seen.has(child.externalId)) {
          continue;
        }

        seen.add(child.externalId);
        comments.push(child);
      }
    } catch (error) {
      warn(
        warnings,
        `Skipped an unreadable TikTok comment at index ${index}: ${errorMessage(error)}.`,
      );
    }
  }

  return { posts: [], comments, warnings };
}

export function createTiktokAdapter(): SocialPlatformAdapter {
  return {
    platform: 'tiktok',
    version: '2',
    capabilities: { search: true, detail: true, comments: true },

    matchesPage(url: URL): SocialPageKind {
      if (!isTiktokHost(url)) {
        return 'unknown';
      }
      if (url.pathname === '/search' || url.pathname === '/search/') {
        return 'search';
      }
      if (/^\/@[^/]+\/video\/[^/]+/.test(url.pathname) || /^\/video\/[^/]+/.test(url.pathname)) {
        return 'detail';
      }
      return 'unknown';
    },

    buildSearchUrl(query: string): string | undefined {
      const trimmed = query.trim();
      if (trimmed.length === 0) {
        return undefined;
      }
      return `${TIKTOK_SEARCH_URL}${encodeURIComponent(trimmed)}`;
    },

    matchesResponse(url: URL): boolean {
      if (url.protocol !== 'https:' || !isTiktokHost(url)) {
        return false;
      }
      const path = responsePath(url);
      return (
        path === SEARCH_RESPONSE_PATH ||
        path === DETAIL_RESPONSE_PATH ||
        path === COMMENTS_RESPONSE_PATH
      );
    },

    normalize(input: SocialNormalizeInput): SocialNormalizationResult {
      try {
        const path = responsePath(input.url);
        if (path === SEARCH_RESPONSE_PATH) {
          return normalizeSearch(input);
        }
        if (path === DETAIL_RESPONSE_PATH) {
          return normalizeDetail(input);
        }
        if (path === COMMENTS_RESPONSE_PATH) {
          return normalizeComments(input);
        }

        // Embedded page JSON has the page URL, not an API pathname. Shape is
        // the honest discriminator there, and it never overrides a known path.
        if (hasDetailEnvelope(input.body)) {
          return normalizeDetail(input);
        }
        if (isRecord(input.body) && Array.isArray(input.body['comments'])) {
          return normalizeComments(input);
        }
        return normalizeSearch(input);
      } catch (error) {
        return {
          posts: [],
          comments: [],
          warnings: [`Failed to normalize the TikTok response: ${errorMessage(error)}.`],
        };
      }
    },
  };
}

/** Shared adapter instance; the registry wires it in a later task. */
export const tiktokAdapter = createTiktokAdapter();
