import {
  IsoDateSchema,
  SocialCaptureRecordSchema,
  type JsonObject,
  type SocialCaptureMedia,
  type SocialCaptureRecord,
  type SocialEngagement,
} from '@product-scout/contracts';
import { newId } from '@product-scout/shared';

import type {
  SocialNormalizationResult,
  SocialNormalizeInput,
  SocialPageKind,
  SocialPlatformAdapter,
} from './types.ts';

/**
 * Pinterest search-response adapter.
 *
 * The only captured response is the public search resource
 * `/resource/BaseSearchResource/get/`; detail and comments responses have not
 * been recorded, so only search is marked as a capability. Pin fields map from
 * the real payload paths below. A missing field stays absent and an unknown
 * top-level shape yields a warning and no records.
 */

const PINTEREST_HOST = 'pinterest.com';
const PINTEREST_WEB_ORIGIN = 'https://www.pinterest.com';
const SEARCH_PAGE_PATH = /^\/search\/pins\/?$/;
const DETAIL_PAGE_PATH = /^\/pin\/[^/]+\/?$/;
const SEARCH_RESPONSE_PATH = /^\/resource\/BaseSearchResource\/get\/?$/;

/** IDs become a path segment, so separators and whitespace are rejected. */
const UNSAFE_ID = /[\s/\\?#]/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPinterestHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return host === PINTEREST_HOST || host.endsWith(`.${PINTEREST_HOST}`);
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
  if (trimmed.length === 0) {
    return undefined;
  }

  try {
    const url = new URL(trimmed);
    if ((url.protocol === 'http:' || url.protocol === 'https:') && url.hostname.length > 0) {
      return url.href;
    }
  } catch {
    // A relative or malformed value is not a usable media/product URL.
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

/** Pinterest timestamps are only accepted when they satisfy the wire schema. */
function readPublishedAt(value: unknown): string | undefined {
  return typeof value === 'string' && IsoDateSchema.safeParse(value).success ? value : undefined;
}

function readAuthor(value: unknown): SocialCaptureRecord['author'] | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const externalId = readId(value['id']);
  if (externalId === undefined) {
    return undefined;
  }

  const handle = readText(value['username'], 200);
  const displayName = readText(value['full_name'], 200);

  return {
    externalId,
    ...(handle === undefined ? {} : { handle }),
    ...(displayName === undefined ? {} : { displayName }),
  };
}

/**
 * Maps Pinterest's reaction bucket "1" to `likeCount`.
 *
 * The clean-room spec maps `reaction_count` to `likeCount`. The captured
 * search response exposes the counter as `reaction_counts: {"1": <number>}`;
 * bucket "1" is the like/reaction count. Other buckets are ignored unless they
 * are proven later. A plain numeric `reaction_counts` value is also accepted
 * because it is the same counter in a collapsed shape.
 */
function readMetrics(pin: Record<string, unknown>): SocialEngagement | undefined {
  const reactionCounts = pin['reaction_counts'];
  const likeCount =
    typeof reactionCounts === 'number'
      ? readCount(reactionCounts)
      : isRecord(reactionCounts)
        ? readCount(reactionCounts['1'])
        : undefined;

  return likeCount === undefined ? undefined : { likeCount };
}

/** Uses the original image when it is an absolute http(s) URL. */
function readMedia(value: unknown): SocialCaptureMedia[] | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const original = value['orig'];
  if (!isRecord(original)) {
    return undefined;
  }

  const url = readHttpUrl(original['url']);
  return url === undefined ? undefined : [{ type: 'image', url }];
}

/** Reads only the explicit `link` field; description text is never scraped. */
function readProductLinks(pin: Record<string, unknown>): string[] | undefined {
  const url = readHttpUrl(pin['link']);
  return url === undefined ? undefined : [url];
}

/** Keeps only the platform attributes this adapter can read directly. */
function readAttributes(pin: Record<string, unknown>): JsonObject | undefined {
  const attributes: JsonObject = {};

  const domain = readText(pin['domain'], 500);
  if (domain !== undefined) {
    attributes['domain'] = domain;
  }

  const board = pin['board'];
  if (isRecord(board)) {
    const boardId = readId(board['id']);
    if (boardId !== undefined) {
      attributes['boardId'] = boardId;
    }
  }

  const type = pin['type'];
  const typeValue =
    typeof type === 'string'
      ? readText(type, 200)
      : typeof type === 'number'
        ? readId(type)
        : undefined;
  if (typeValue !== undefined) {
    attributes['type'] = typeValue;
  }

  return Object.keys(attributes).length === 0 ? undefined : attributes;
}

/** Returns the search results array, or undefined for an unknown shape. */
function readSearchResults(body: unknown): unknown[] | undefined {
  if (!isRecord(body)) {
    return undefined;
  }

  const response = body['resource_response'];
  if (!isRecord(response)) {
    return undefined;
  }

  const data = response['data'];
  if (!isRecord(data)) {
    return undefined;
  }

  const results = data['results'];
  return Array.isArray(results) ? results : undefined;
}

function normalizePin(
  value: unknown,
  index: number,
  input: SocialNormalizeInput,
  warnings: string[],
): SocialCaptureRecord | undefined {
  if (!isRecord(value)) {
    warnings.push(`Pinterest search result ${index} is not an object; skipped it.`);
    return undefined;
  }

  const externalId = readId(value['id']);
  if (externalId === undefined || UNSAFE_ID.test(externalId)) {
    warnings.push(`Pinterest search result ${index} has no usable pin id; skipped it.`);
    return undefined;
  }

  const title = readText(value['title'], 500);
  const text = readText(value['description'], 20_000);
  const author = readAuthor(value['pinner']);
  const publishedAt = readPublishedAt(value['created_at']);
  const metrics = readMetrics(value);
  const media = readMedia(value['images']);
  const productLinks = readProductLinks(value);
  const attributes = readAttributes(value);

  const record: SocialCaptureRecord = {
    schemaVersion: 1,
    captureId: newId(),
    platform: 'pinterest',
    externalId,
    kind: 'pin',
    url: `${PINTEREST_WEB_ORIGIN}/pin/${externalId}/`,
    ...(title === undefined ? {} : { title }),
    ...(text === undefined ? {} : { text }),
    ...(author === undefined ? {} : { author }),
    ...(publishedAt === undefined ? {} : { publishedAt }),
    ...(metrics === undefined ? {} : { metrics }),
    ...(media === undefined ? {} : { media }),
    ...(productLinks === undefined ? {} : { productLinks }),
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
    warnings.push(
      `Dropped an invalid Pinterest pin "${externalId}": ${issueSummary(parsed.error.issues)}.`,
    );
    return undefined;
  }

  return parsed.data;
}

/** Creates the Pinterest adapter backed by the captured search fixture. */
export function createPinterestAdapter(): SocialPlatformAdapter {
  return {
    platform: 'pinterest',
    version: '1',
    capabilities: { search: true, detail: false, comments: false },
    matchesPage(url: URL): SocialPageKind {
      if (!isPinterestHost(url.hostname)) {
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
      return `${PINTEREST_WEB_ORIGIN}/search/pins/?q=${encodeURIComponent(trimmed)}`;
    },
    matchesResponse(url: URL): boolean {
      return isPinterestHost(url.hostname) && SEARCH_RESPONSE_PATH.test(url.pathname);
    },
    normalize(input: SocialNormalizeInput): SocialNormalizationResult {
      const results = readSearchResults(input.body);
      if (results === undefined) {
        return {
          posts: [],
          comments: [],
          warnings: [
            'Pinterest search response has no resource_response.data.results array; the response shape is unknown.',
          ],
        };
      }

      const warnings: string[] = [];
      const posts: SocialCaptureRecord[] = [];

      for (const [index, value] of results.entries()) {
        const record = normalizePin(value, index, input, warnings);
        if (record !== undefined) {
          posts.push(record);
        }
      }

      return { posts, comments: [], warnings };
    },
  };
}
