import {
  SocialCaptureRecordSchema,
  type JsonObject,
  type SocialCaptureAuthor,
  type SocialCaptureMedia,
  type SocialCaptureProvenance,
  type SocialCaptureRecord,
} from '@product-scout/contracts';

import type {
  SocialNormalizationResult,
  SocialNormalizeInput,
  SocialPageKind,
  SocialPlatformAdapter,
} from './types.ts';

/**
 * YouTube search adapter.
 *
 * The committed fixture is a sanitized `/youtubei/v1/search` body captured
 * from a real search page. YouTube nests results under
 * `onResponseReceivedCommands` (sometimes `contents`), so the adapter walks
 * the whole body instead of assuming one path. Only fields present in the
 * response are mapped; a search result has no absolute publish time, so
 * `publishedTimeText` stays an attribute and `publishedAt` is omitted.
 *
 * Detail and comment capture are not implemented yet: their fixtures land in a
 * later slice, and the capabilities advertise that honestly.
 */

const YOUTUBE_DOMAIN = 'youtube.com';
const YOUTUBE_WATCH_URL = 'https://www.youtube.com/watch?v=';
const YOUTUBE_SEARCH_URL = 'https://www.youtube.com/results?search_query=';
const CAPTURE_ID_PREFIX = 'social-capture:youtube:';

const MAX_PRODUCT_LINKS = 20;

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isYoutubeHost(url: URL): boolean {
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  return host === YOUTUBE_DOMAIN || host.endsWith(`.${YOUTUBE_DOMAIN}`);
}

function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Concatenates YouTube rich-text runs; the platform stores spacing in the runs. */
function joinRuns(value: unknown, separator = ''): string | undefined {
  if (!isRecord(value) || !Array.isArray(value['runs'])) {
    return undefined;
  }
  const parts: string[] = [];
  for (const run of value['runs']) {
    if (isRecord(run)) {
      const text = run['text'];
      if (typeof text === 'string') {
        parts.push(text);
      }
    }
  }
  const joined = parts.join(separator).trim();
  return joined.length > 0 ? joined : undefined;
}

/** Reads either a `simpleText` value or a `runs` list. */
function readText(value: unknown): string | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const simpleText = readNonEmptyString(value['simpleText']);
  return simpleText ?? joinRuns(value);
}

/**
 * Walks every nested object and array once, collecting `videoRenderer`
 * values. WeakSet guards a caller-supplied body that reuses objects; parsed
 * JSON cannot be cyclic, but `normalize` must never throw.
 */
function collectVideoRenderers(body: unknown): JsonRecord[] {
  const renderers: JsonRecord[] = [];
  if (body === null || typeof body !== 'object') {
    return renderers;
  }

  const seen = new WeakSet<object>();
  const pending: unknown[] = [body];

  while (pending.length > 0) {
    const value = pending.pop();
    if (value === null || typeof value !== 'object' || seen.has(value)) {
      continue;
    }
    seen.add(value);

    if (Array.isArray(value)) {
      for (const item of value) {
        pending.push(item);
      }
      continue;
    }

    const record = value as JsonRecord;
    const renderer = record['videoRenderer'];
    if (isRecord(renderer)) {
      renderers.push(renderer);
    }
    for (const key of Object.keys(record)) {
      // A renderer is a leaf for our purposes; scanning inside it would only
      // risk collecting a nested duplicate.
      if (key !== 'videoRenderer') {
        pending.push(record[key]);
      }
    }
  }

  return renderers;
}

/**
 * Parses only strict English view counters: `1,234 views`, `1.2M views`
 * and `No views`. Locale formats such as `1.234 visualizaciones` or
 * `1,2 mil visualizações` are not prefixes of an English format, so they
 * return undefined instead of fabricating a count. The compact suffix makes
 * the trailing `views` optional; a bare grouped number does not, because a
 * dot or comma separator is locale-dependent.
 */
const PLAIN_VIEW_COUNT_PATTERN = /^(\d{1,3}(?:,\d{3})*|\d+)\s+views?$/i;
const COMPACT_VIEW_COUNT_PATTERN = /^(\d+(?:\.\d+)?)([KMB])(?:\s+views?)?$/i;
const NO_VIEWS_PATTERN = /^no\s+views?$/i;

const COMPACT_COUNT_MULTIPLIERS: Readonly<Record<string, number>> = {
  k: 1_000,
  m: 1_000_000,
  b: 1_000_000_000,
};

function parseCompactCount(text: string): number | undefined {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  if (NO_VIEWS_PATTERN.test(trimmed)) {
    return 0;
  }

  const plain = PLAIN_VIEW_COUNT_PATTERN.exec(trimmed);
  if (plain !== null) {
    const numericText = plain[1];
    if (numericText === undefined) {
      return undefined;
    }
    const count = Number.parseInt(numericText.replace(/,/g, ''), 10);
    return Number.isSafeInteger(count) && count >= 0 ? count : undefined;
  }

  const compact = COMPACT_VIEW_COUNT_PATTERN.exec(trimmed);
  if (compact === null) {
    return undefined;
  }

  const numericText = compact[1];
  const suffix = compact[2];
  if (numericText === undefined || suffix === undefined) {
    return undefined;
  }

  const numeric = Number.parseFloat(numericText);
  const multiplier = COMPACT_COUNT_MULTIPLIERS[suffix.toLowerCase()];
  if (!Number.isFinite(numeric) || numeric < 0 || multiplier === undefined) {
    return undefined;
  }

  const count = Math.round(numeric * multiplier);
  return Number.isSafeInteger(count) && count >= 0 ? count : undefined;
}

/** Converts `mm:ss` or `hh:mm:ss` to seconds; undefined when not a duration. */
function parseLengthSeconds(text: string): number | undefined {
  const parts = text.trim().split(':');
  if (parts.length < 2 || parts.length > 3) {
    return undefined;
  }

  let seconds = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) {
      return undefined;
    }
    seconds = seconds * 60 + Number.parseInt(part, 10);
  }

  return Number.isSafeInteger(seconds) && seconds >= 0 ? seconds : undefined;
}

function readViewCount(renderer: JsonRecord): number | undefined {
  for (const key of ['viewCountText', 'shortViewCountText'] as const) {
    const text = readText(renderer[key]);
    if (text === undefined) {
      continue;
    }
    const count = parseCompactCount(text);
    if (count !== undefined) {
      return count;
    }
  }
  return undefined;
}

function readAuthor(renderer: JsonRecord): SocialCaptureAuthor | undefined {
  const ownerText = renderer['ownerText'];
  if (!isRecord(ownerText) || !Array.isArray(ownerText['runs'])) {
    return undefined;
  }

  const run = ownerText['runs'][0];
  if (!isRecord(run)) {
    return undefined;
  }

  const displayName = readNonEmptyString(run['text']);
  const navigationEndpoint = run['navigationEndpoint'];
  const browseEndpoint =
    isRecord(navigationEndpoint) && isRecord(navigationEndpoint['browseEndpoint'])
      ? navigationEndpoint['browseEndpoint']
      : undefined;
  const externalId =
    browseEndpoint === undefined ? undefined : readNonEmptyString(browseEndpoint['browseId']);

  // The author schema requires a stable external id; without a channel id an
  // author cannot be identified, so the whole field stays absent.
  if (externalId === undefined) {
    return undefined;
  }

  const author: SocialCaptureAuthor = { externalId };
  if (displayName !== undefined) {
    author.displayName = displayName;
  }
  return author;
}

function readThumbnail(renderer: JsonRecord): SocialCaptureMedia | undefined {
  const thumbnail = renderer['thumbnail'];
  if (!isRecord(thumbnail) || !Array.isArray(thumbnail['thumbnails'])) {
    return undefined;
  }

  const first = thumbnail['thumbnails'][0];
  if (!isRecord(first)) {
    return undefined;
  }

  const rawUrl = first['url'];
  if (typeof rawUrl !== 'string') {
    return undefined;
  }

  try {
    const url = new URL(rawUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return undefined;
    }
    return { type: 'thumbnail', url: url.href };
  } catch {
    return undefined;
  }
}

/** Description text used only for product-link extraction, never guessed. */
function readDescriptionText(renderer: JsonRecord): string | undefined {
  const parts: string[] = [];

  const snippets = renderer['detailedMetadataSnippets'];
  if (Array.isArray(snippets)) {
    for (const snippet of snippets) {
      if (isRecord(snippet)) {
        const text = joinRuns(snippet['snippetText']);
        if (text !== undefined) {
          parts.push(text);
        }
      }
    }
  }

  for (const key of ['descriptionSnippet', 'descriptionText'] as const) {
    const text = readText(renderer[key]);
    if (text !== undefined) {
      parts.push(text);
    }
  }

  const joined = parts.join('\n').trim();
  return joined.length > 0 ? joined : undefined;
}

const PRODUCT_LINK_PATTERN = /https?:\/\/[^\s<>"'`]+/gi;
const TRAILING_PUNCTUATION = /[.,;:!?)\]}]+$/;

/** Extracts unique absolute http(s) URLs from free text, bounded to 20. */
function extractProductLinks(texts: readonly (string | undefined)[]): string[] {
  const links: string[] = [];
  const seen = new Set<string>();

  for (const text of texts) {
    if (text === undefined) {
      continue;
    }

    for (const match of text.matchAll(PRODUCT_LINK_PATTERN)) {
      const candidate = match[0].replace(TRAILING_PUNCTUATION, '');
      if (candidate.length === 0) {
        continue;
      }

      let url: URL;
      try {
        url = new URL(candidate);
      } catch {
        continue;
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        continue;
      }
      if (seen.has(url.href)) {
        continue;
      }

      seen.add(url.href);
      links.push(url.href);
      if (links.length >= MAX_PRODUCT_LINKS) {
        return links;
      }
    }
  }

  return links;
}

function readAttributes(renderer: JsonRecord): JsonObject | undefined {
  const attributes: JsonObject = {};

  const publishedTimeText = readText(renderer['publishedTimeText']);
  if (publishedTimeText !== undefined) {
    attributes['publishedTimeText'] = publishedTimeText;
  }

  const lengthText = readText(renderer['lengthText']);
  if (lengthText !== undefined) {
    attributes['lengthText'] = lengthText;
    const lengthSeconds = parseLengthSeconds(lengthText);
    if (lengthSeconds !== undefined) {
      attributes['lengthSeconds'] = lengthSeconds;
    }
  }

  return Object.keys(attributes).length > 0 ? attributes : undefined;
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
  renderer: JsonRecord,
  input: SocialNormalizeInput,
): { record?: SocialCaptureRecord; externalId?: string } {
  const externalId = readNonEmptyString(renderer['videoId']);
  if (externalId === undefined) {
    return {};
  }

  const title = joinRuns(renderer['title']);
  const description = readDescriptionText(renderer);
  const author = readAuthor(renderer);
  const viewCount = readViewCount(renderer);
  const thumbnail = readThumbnail(renderer);
  const attributes = readAttributes(renderer);
  const productLinks = extractProductLinks([title, description]);

  const provenance: SocialCaptureProvenance = {
    accessMethod: 'user-assisted',
    provider: 'chrome-extension',
    sourceUrl: input.pageUrl.href,
    capturedAt: input.capturedAt,
  };
  if (input.authState !== undefined) {
    provenance.authState = input.authState;
  }

  const record: SocialCaptureRecord = {
    schemaVersion: 1,
    captureId: `${CAPTURE_ID_PREFIX}${externalId}`,
    platform: 'youtube',
    externalId,
    kind: 'video',
    url: `${YOUTUBE_WATCH_URL}${externalId}`,
    provenance,
  };

  if (title !== undefined) {
    record.title = title;
  }
  if (author !== undefined) {
    record.author = author;
  }
  if (viewCount !== undefined) {
    record.metrics = { viewCount };
  }
  if (thumbnail !== undefined) {
    record.media = [thumbnail];
  }
  if (attributes !== undefined) {
    record.attributes = attributes;
  }
  if (productLinks.length > 0) {
    record.productLinks = productLinks;
  }

  return { record, externalId };
}

export function createYoutubeAdapter(): SocialPlatformAdapter {
  return {
    platform: 'youtube',
    version: '1',
    capabilities: { search: true, detail: false, comments: false },

    matchesPage(url: URL): SocialPageKind {
      if (!isYoutubeHost(url)) {
        return 'unknown';
      }
      if (url.pathname === '/results' || url.pathname === '/results/') {
        return 'search';
      }
      if (url.pathname === '/watch' || url.pathname.startsWith('/shorts/')) {
        return 'detail';
      }
      return 'unknown';
    },

    buildSearchUrl(query: string): string | undefined {
      const trimmed = query.trim();
      if (trimmed.length === 0) {
        return undefined;
      }
      return `${YOUTUBE_SEARCH_URL}${encodeURIComponent(trimmed)}`;
    },

    matchesResponse(url: URL): boolean {
      return (
        isYoutubeHost(url) &&
        (url.pathname === '/youtubei/v1/search' || url.pathname === '/youtubei/v1/search/')
      );
    },

    normalize(input: SocialNormalizeInput): SocialNormalizationResult {
      try {
        const renderers = collectVideoRenderers(input.body);
        if (renderers.length === 0) {
          return {
            posts: [],
            comments: [],
            warnings: ['No YouTube videoRenderer entries found in the response.'],
          };
        }

        const posts: SocialCaptureRecord[] = [];
        const warnings: string[] = [];

        for (const renderer of renderers) {
          try {
            const { record, externalId } = buildRecord(renderer, input);
            if (record === undefined) {
              warnings.push('Dropped a YouTube videoRenderer without a videoId.');
              continue;
            }

            const parsed = SocialCaptureRecordSchema.safeParse(record);
            if (!parsed.success) {
              warnings.push(
                `Dropped invalid YouTube video "${externalId ?? 'unknown'}": ${firstIssueMessage(parsed.error)}.`,
              );
              continue;
            }
            posts.push(parsed.data);
          } catch (error) {
            warnings.push(`Dropped an unreadable YouTube videoRenderer: ${errorMessage(error)}.`);
          }
        }

        return { posts, comments: [], warnings };
      } catch (error) {
        return {
          posts: [],
          comments: [],
          warnings: [`Failed to normalize the YouTube response: ${errorMessage(error)}.`],
        };
      }
    },
  };
}

/** Shared adapter instance; the registry wires it in a later task. */
export const youtubeAdapter = createYoutubeAdapter();
