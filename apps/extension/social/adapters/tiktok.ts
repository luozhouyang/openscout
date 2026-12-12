import {
  SocialCaptureRecordSchema,
  type JsonObject,
  type SocialCaptureAuthor,
  type SocialEngagement,
  type SocialCaptureMedia,
  type SocialCaptureRecord,
} from '@product-scout/contracts';

import type {
  SocialNormalizationResult,
  SocialNormalizeInput,
  SocialPageKind,
  SocialPlatformAdapter,
} from './types.ts';

/**
 * TikTok search adapter.
 *
 * The committed fixture is a sanitized `/api/search/general/full/` body from
 * a real search page. Results arrive under `data`, each entry wrapping an
 * `item`; this adapter maps only field paths present in that response.
 * Missing fields stay absent, and a response without a `data` array yields a
 * warning and no records instead of a guessed mapping.
 *
 * Detail and comment capture are not implemented yet: their fixtures land in a
 * later slice, and the capabilities advertise that honestly.
 */

const TIKTOK_DOMAIN = 'tiktok.com';
const TIKTOK_SEARCH_URL = 'https://www.tiktok.com/search?q=';
const TIKTOK_NO_HANDLE_VIDEO_URL = 'https://www.tiktok.com/@/video/';
const TIKTOK_PROFILE_URL = 'https://www.tiktok.com/@';
const SEARCH_RESPONSE_PATH = '/api/search/general/full';
const CAPTURE_ID_PREFIX = 'social-capture:tiktok:';

const MAX_TEXT_LENGTH = 20_000;
const MAX_HANDLE_LENGTH = 200;
const MAX_DISPLAY_NAME_LENGTH = 200;
const MAX_HASHTAG_LENGTH = 100;
const MAX_HASHTAGS = 100;
const MAX_PRODUCT_LINKS = 20;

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

/** Reads a finite, non-negative integer; 0 is a real counter, not missing. */
function readNonNegativeInteger(value: unknown): number | undefined {
  return typeof value === 'number' &&
    Number.isFinite(value) &&
    Number.isInteger(value) &&
    value >= 0
    ? value
    : undefined;
}

/** Converts TikTok's Unix-seconds `createTime` to an ISO timestamp. */
function readPublishedAt(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  const date = new Date(value * 1000);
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

  const authorStats = item['authorStats'];
  if (isRecord(authorStats)) {
    const followerCount = readNonNegativeInteger(authorStats['followerCount']);
    if (followerCount !== undefined) {
      result.followerCount = followerCount;
    }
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
    provenance: {
      accessMethod: 'user-assisted',
      provider: 'chrome-extension',
      sourceUrl: input.pageUrl.href,
      capturedAt: input.capturedAt,
    },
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

  if (input.authState !== undefined) {
    record.provenance.authState = input.authState;
  }

  return record;
}

export function createTiktokAdapter(): SocialPlatformAdapter {
  return {
    platform: 'tiktok',
    version: '1',
    capabilities: { search: true, detail: false, comments: false },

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
      if (!isTiktokHost(url)) {
        return false;
      }
      const path = url.pathname.replace(/\/+$/, '');
      return path === SEARCH_RESPONSE_PATH;
    },

    normalize(input: SocialNormalizeInput): SocialNormalizationResult {
      try {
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
            warnings.push('Skipped a TikTok search entry that is not an object.');
            continue;
          }

          const item = entry['item'];
          if (!isRecord(item)) {
            warnings.push('Skipped a TikTok search entry without an item object.');
            continue;
          }

          try {
            const record = buildRecord(item, input);
            if (record === undefined) {
              warnings.push('Dropped a TikTok search item without an id.');
              continue;
            }

            const parsed = SocialCaptureRecordSchema.safeParse(record);
            if (!parsed.success) {
              warnings.push(
                `Dropped invalid TikTok video "${record.externalId}": ${firstIssueMessage(parsed.error)}.`,
              );
              continue;
            }
            posts.push(parsed.data);
          } catch (error) {
            warnings.push(`Dropped an unreadable TikTok search item: ${errorMessage(error)}.`);
          }
        }

        return { posts, comments: [], warnings };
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
