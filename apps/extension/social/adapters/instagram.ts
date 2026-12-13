import {
  SocialCaptureRecordSchema,
  type JsonObject,
  type SocialCaptureMedia,
  type SocialCaptureRecord,
  type SocialEngagement,
} from '@product-scout/contracts';

import type {
  SocialNormalizationResult,
  SocialNormalizeInput,
  SocialPageKind,
  SocialPlatformAdapter,
} from './types.ts';

/**
 * Instagram keyword-search adapter.
 *
 * The committed fixture is the sanitized GraphQL body Instagram serves at
 * `/api/graphql` for `/explore/search/keyword/`. Results arrive as a list of
 * top-serial units under `data.xdt_fbsearch__top_serp_graphql.edges`; only
 * media-grid units contain posts, while account and header units are expected
 * traffic and are skipped silently. A response without the captured envelope
 * yields one warning and no records instead of a guessed mapping.
 *
 * Detail and comment responses have not been recorded, so the capabilities
 * advertise search only.
 */

const INSTAGRAM_HOST = 'instagram.com';
const INSTAGRAM_WEB_ORIGIN = 'https://www.instagram.com';
const SEARCH_PAGE_PATH = /^\/explore\/search\/keyword\/?$/;
const DETAIL_PAGE_PATH = /^\/(?:p|reel)\/[^/]+\/?$/;
const SEARCH_RESPONSE_PATH = /^\/api\/graphql\/?$/;

/**
 * The unit name in the live response. The sanitizer replaces it with an opaque
 * token, so the structural `items` check below is the fixture-safe signal.
 */
const MEDIA_GRID_TYPENAME = 'XDTTopSerpMediaGridUnit';

const CAPTURE_ID_PREFIX = 'social-capture:instagram:';
const MAX_TEXT_LENGTH = 20_000;
const MAX_HANDLE_LENGTH = 200;
const MAX_DISPLAY_NAME_LENGTH = 200;
const MAX_MEDIA = 20;
const MAX_CAROUSEL_DEPTH = 2;
const MAX_IDENTIFIER_LENGTH = 300;
const MAX_MEDIA_URL_LENGTH = 2048;
const MAX_WARNING_LENGTH = 500;

/**
 * IDs and codes become a path segment, so separators and dot segments are
 * rejected. A code of "." or ".." would otherwise resolve outside /p/.
 */
const UNSAFE_ID = /[\s/\\?#.]/;

/** Publish times outside this window are treated as malformed input. */
const MIN_PUBLISHED_MS = Date.UTC(1970, 0, 1);
const MAX_PUBLISHED_MS = Date.UTC(2100, 0, 1);

const VIDEO_MEDIA_TYPE = 2;

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isInstagramHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return host === INSTAGRAM_HOST || host.endsWith(`.${INSTAGRAM_HOST}`);
}

function readPath(value: unknown, path: readonly string[]): unknown {
  let current: unknown = value;

  for (const key of path) {
    if (!isRecord(current)) {
      return undefined;
    }
    current = current[key];
  }

  return current;
}

/** Reads a string or numeric platform id as a non-empty string. */
function readId(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
}

/** Reads a non-empty string field, bounded to the record contract. */
function readText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  return trimmed.length <= maxLength ? trimmed : trimmed.slice(0, maxLength);
}

/** Reads an absolute http(s) URL and returns its normalized href. */
function readHttpUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_MEDIA_URL_LENGTH) {
    return undefined;
  }

  try {
    const url = new URL(trimmed);
    if (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      url.hostname.length > 0 &&
      url.href.length <= MAX_MEDIA_URL_LENGTH
    ) {
      return url.href;
    }
  } catch {
    // A relative or malformed value is not a usable media URL.
  }

  return undefined;
}

/** Reads a nonnegative integer counter; strings and floats are not guessed. */
function readCount(value: unknown): number | undefined {
  return typeof value === 'number' &&
    Number.isFinite(value) &&
    Number.isInteger(value) &&
    value >= 0
    ? value
    : undefined;
}

/** Reads a strictly positive integer dimension. */
function readDimension(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}

/** Converts Instagram's `taken_at` Unix seconds to a bounded ISO timestamp. */
function readPublishedAt(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    return undefined;
  }

  const milliseconds = value * 1000;
  if (
    !Number.isFinite(milliseconds) ||
    milliseconds < MIN_PUBLISHED_MS ||
    milliseconds >= MAX_PUBLISHED_MS
  ) {
    return undefined;
  }

  return new Date(milliseconds).toISOString();
}

function readAuthor(value: unknown): SocialCaptureRecord['author'] | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const externalId = readId(value['pk']) ?? readId(value['id']);
  if (
    externalId === undefined ||
    externalId.length > MAX_IDENTIFIER_LENGTH ||
    UNSAFE_ID.test(externalId)
  ) {
    return undefined;
  }

  const handle = readText(value['username'], MAX_HANDLE_LENGTH);
  const displayName = readText(value['full_name'], MAX_DISPLAY_NAME_LENGTH);

  return {
    externalId,
    ...(handle === undefined ? {} : { handle }),
    ...(displayName === undefined ? {} : { displayName }),
  };
}

function readMetrics(item: JsonRecord): SocialEngagement | undefined {
  const metrics: SocialEngagement = {};

  const likeCount = readCount(item['like_count']);
  if (likeCount !== undefined) {
    metrics.likeCount = likeCount;
  }

  const commentCount = readCount(item['comment_count']);
  if (commentCount !== undefined) {
    metrics.commentCount = commentCount;
  }

  const viewCount = readCount(item['view_count']);
  if (viewCount !== undefined) {
    metrics.viewCount = viewCount;
  }

  return Object.keys(metrics).length === 0 ? undefined : metrics;
}

/** Picks the largest image candidate, which Instagram lists first in practice. */
function readImageMedia(value: unknown): SocialCaptureMedia | undefined {
  const candidates = isRecord(value) ? value['candidates'] : undefined;
  if (!Array.isArray(candidates)) {
    return undefined;
  }

  let best: { media: SocialCaptureMedia; area: number } | undefined;

  for (const candidate of candidates) {
    if (!isRecord(candidate)) {
      continue;
    }

    const url = readHttpUrl(candidate['url']);
    if (url === undefined) {
      continue;
    }

    const width = readDimension(candidate['width']);
    const height = readDimension(candidate['height']);
    const area = (width ?? 0) * (height ?? 0);

    if (best === undefined || area > best.area) {
      best = {
        media: {
          type: 'image',
          url,
          ...(width === undefined ? {} : { width }),
          ...(height === undefined ? {} : { height }),
        },
        area,
      };
    }
  }

  return best?.media;
}

/** Picks the largest video rendition from `video_versions`. */
function readVideoMedia(value: unknown): SocialCaptureMedia | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }

  let best: { media: SocialCaptureMedia; area: number } | undefined;

  for (const version of value) {
    if (!isRecord(version)) {
      continue;
    }

    const url = readHttpUrl(version['url']);
    if (url === undefined) {
      continue;
    }

    const width = readDimension(version['width']);
    const height = readDimension(version['height']);
    const area = (width ?? 0) * (height ?? 0);

    if (best === undefined || area > best.area) {
      best = {
        media: {
          type: 'video',
          url,
          ...(width === undefined ? {} : { width }),
          ...(height === undefined ? {} : { height }),
        },
        area,
      };
    }
  }

  return best?.media;
}

interface MediaCollector {
  readonly media: SocialCaptureMedia[];
  readonly seen: Set<string>;
}

function appendMedia(collector: MediaCollector, media: SocialCaptureMedia | undefined): void {
  if (media === undefined || collector.media.length >= MAX_MEDIA || collector.seen.has(media.url)) {
    return;
  }

  collector.seen.add(media.url);
  collector.media.push(media);
}

/**
 * Adds the content media for one media item.
 *
 * Videos contribute their best rendition and images their largest candidate;
 * a missing rendition falls back to the other proven representation, never to
 * an invented URL.
 */
function appendContentMedia(collector: MediaCollector, item: JsonRecord): void {
  const image = readImageMedia(item['image_versions2']);
  const video = readVideoMedia(item['video_versions']);

  if (item['media_type'] === VIDEO_MEDIA_TYPE) {
    appendMedia(collector, video ?? image);
    return;
  }

  appendMedia(collector, image ?? video);
}

/**
 * Maps one media item, recursing into carousel children up to a small depth
 * cap. Real Instagram carousels do not nest, so the cap only guards against
 * malformed payloads while the shared collector keeps the 20-entry bound.
 *
 * The parent `image_versions2` of a carousel repeats its first child, so the
 * children are the honest source of truth; the parent is only used when no
 * child yields a usable entry or the depth cap is reached.
 */
function appendItemMedia(collector: MediaCollector, item: JsonRecord, depth: number): void {
  if (collector.media.length >= MAX_MEDIA) {
    return;
  }

  const carousel = item['carousel_media'];
  if (Array.isArray(carousel) && carousel.length > 0 && depth < MAX_CAROUSEL_DEPTH) {
    const before = collector.media.length;
    for (const child of carousel) {
      if (!isRecord(child)) {
        continue;
      }
      appendItemMedia(collector, child, depth + 1);
      if (collector.media.length >= MAX_MEDIA) {
        break;
      }
    }
    if (collector.media.length > before) {
      return;
    }
  }

  appendContentMedia(collector, item);
}

function readMedia(item: JsonRecord): SocialCaptureMedia[] | undefined {
  const collector: MediaCollector = { media: [], seen: new Set<string>() };
  appendItemMedia(collector, item, 0);
  return collector.media.length === 0 ? undefined : collector.media;
}

/** Keeps only the platform attributes this adapter can read directly. */
function readAttributes(item: JsonRecord): JsonObject | undefined {
  const attributes: JsonObject = {};

  const mediaType = readCount(item['media_type']);
  if (mediaType !== undefined) {
    attributes['mediaType'] = mediaType;
  }

  const carouselMediaCount = readCount(item['carousel_media_count']);
  if (carouselMediaCount !== undefined) {
    attributes['carouselMediaCount'] = carouselMediaCount;
  }

  return Object.keys(attributes).length === 0 ? undefined : attributes;
}

function issueSummary(
  issues: readonly { path: readonly PropertyKey[]; message: string }[],
): string {
  const issue = issues[0];
  if (issue === undefined) {
    return 'unknown validation error';
  }
  const path = issue.path.join('.');
  return path.length > 0 ? `${path}: ${issue.message}` : issue.message;
}

/** Adds a warning, keeping it within the wire contract's 500-character cap. */
function warn(warnings: string[], message: string): void {
  warnings.push(
    message.length <= MAX_WARNING_LENGTH
      ? message
      : `${message.slice(0, MAX_WARNING_LENGTH - 3)}...`,
  );
}

/**
 * Detects a media-grid unit.
 *
 * The live `__typename` is authoritative. Committed fixtures replace it with
 * an opaque `str:` token, and only in that case does a structural check (a
 * numeric `media_type` or a string `code`) stand in for the missing name.
 * An explicit account/header typename is never overridden by its payload, so
 * expected non-media units stay silent.
 */
function readMediaGridItems(
  node: JsonRecord,
  edgeIndex: number,
  warnings: string[],
): unknown[] | undefined {
  const typename = node['__typename'];
  const items = node['items'];

  if (typename === MEDIA_GRID_TYPENAME) {
    if (!Array.isArray(items)) {
      warn(
        warnings,
        `Instagram media grid unit at edge ${edgeIndex} has no items array; skipped it.`,
      );
      return undefined;
    }
    return items;
  }

  const opaqueTypename =
    typename === undefined || (typeof typename === 'string' && typename.startsWith('str:'));
  if (!opaqueTypename || !Array.isArray(items)) {
    return undefined;
  }

  const hasMediaItem = items.some(
    (item) =>
      isRecord(item) &&
      (typeof item['media_type'] === 'number' || typeof item['code'] === 'string'),
  );
  return hasMediaItem ? items : undefined;
}

function normalizeItem(
  value: unknown,
  edgeIndex: number,
  itemIndex: number,
  input: SocialNormalizeInput,
  warnings: string[],
): SocialCaptureRecord | undefined {
  if (!isRecord(value)) {
    warn(warnings, `Instagram media item ${edgeIndex}:${itemIndex} is not an object; skipped it.`);
    return undefined;
  }

  const externalId = readId(value['pk']) ?? readId(value['id']);
  if (
    externalId === undefined ||
    externalId.length > MAX_IDENTIFIER_LENGTH ||
    UNSAFE_ID.test(externalId)
  ) {
    warn(
      warnings,
      `Instagram media item ${edgeIndex}:${itemIndex} has no usable post id; skipped it.`,
    );
    return undefined;
  }

  const code = readId(value['code']);
  if (code === undefined || code.length > MAX_IDENTIFIER_LENGTH || UNSAFE_ID.test(code)) {
    warn(
      warnings,
      `Instagram media item ${edgeIndex}:${itemIndex} has no usable code; skipped it.`,
    );
    return undefined;
  }

  const caption = value['caption'];
  const text = isRecord(caption) ? readText(caption['text'], MAX_TEXT_LENGTH) : undefined;
  const author = readAuthor(value['user']);
  const publishedAt = readPublishedAt(value['taken_at']);
  const metrics = readMetrics(value);
  const media = readMedia(value);
  const attributes = readAttributes(value);

  const record: SocialCaptureRecord = {
    schemaVersion: 1,
    captureId: `${CAPTURE_ID_PREFIX}${externalId}`,
    platform: 'instagram',
    externalId,
    kind: value['media_type'] === VIDEO_MEDIA_TYPE ? 'video' : 'image',
    url: `${INSTAGRAM_WEB_ORIGIN}/p/${code}/`,
    ...(text === undefined ? {} : { text }),
    ...(author === undefined ? {} : { author }),
    ...(publishedAt === undefined ? {} : { publishedAt }),
    ...(metrics === undefined ? {} : { metrics }),
    ...(media === undefined ? {} : { media }),
    ...(attributes === undefined ? {} : { attributes }),
    provenance: {
      accessMethod: 'user-assisted',
      provider: 'chrome-extension',
      sourceUrl: input.pageUrl.href,
      ...(input.authState === undefined ? {} : { authState: input.authState }),
      capturedAt: input.capturedAt,
    },
  };

  const parsed = SocialCaptureRecordSchema.safeParse(record);
  if (!parsed.success) {
    warn(
      warnings,
      `Dropped an invalid Instagram post "${externalId}": ${issueSummary(parsed.error.issues)}.`,
    );
    return undefined;
  }

  return parsed.data;
}

/** Creates the Instagram adapter backed by the captured keyword-search fixture. */
export function createInstagramAdapter(): SocialPlatformAdapter {
  return {
    platform: 'instagram',
    version: '1',
    capabilities: { search: true, detail: false, comments: false },
    matchesPage(url: URL): SocialPageKind {
      if (!isInstagramHost(url.hostname)) {
        return 'unknown';
      }
      if (SEARCH_PAGE_PATH.test(url.pathname)) {
        return 'search';
      }
      if (DETAIL_PAGE_PATH.test(url.pathname)) {
        return 'detail';
      }
      return 'unknown';
    },
    buildSearchUrl(query: string): string | undefined {
      const trimmed = query.trim();
      if (trimmed.length === 0) {
        return undefined;
      }
      return `${INSTAGRAM_WEB_ORIGIN}/explore/search/keyword/?${new URLSearchParams({ q: trimmed }).toString()}`;
    },
    matchesResponse(url: URL): boolean {
      return (
        url.protocol === 'https:' &&
        isInstagramHost(url.hostname) &&
        SEARCH_RESPONSE_PATH.test(url.pathname)
      );
    },
    normalize(input: SocialNormalizeInput): SocialNormalizationResult {
      const edges = readPath(input.body, ['data', 'xdt_fbsearch__top_serp_graphql', 'edges']);

      if (!Array.isArray(edges)) {
        return {
          posts: [],
          comments: [],
          warnings: [
            'Instagram search response has no data.xdt_fbsearch__top_serp_graphql.edges array; the response shape is unknown.',
          ],
        };
      }

      const warnings: string[] = [];
      const posts: SocialCaptureRecord[] = [];

      for (const [edgeIndex, edge] of edges.entries()) {
        const node = isRecord(edge) ? edge['node'] : undefined;
        if (!isRecord(node)) {
          warn(warnings, `Instagram search edge ${edgeIndex} has no node object; skipped it.`);
          continue;
        }

        const items = readMediaGridItems(node, edgeIndex, warnings);
        if (items === undefined) {
          // Account and header units are expected traffic, not warnings.
          continue;
        }

        for (const [itemIndex, item] of items.entries()) {
          const record = normalizeItem(item, edgeIndex, itemIndex, input, warnings);
          if (record !== undefined) {
            posts.push(record);
          }
        }
      }

      return { posts, comments: [], warnings };
    },
  };
}
