import {
  SocialCaptureCommentSchema,
  SocialCaptureRecordSchema,
  type JsonObject,
  type SocialCaptureAuthor,
  type SocialCaptureComment,
  type SocialCaptureMedia,
  type SocialCaptureRecord,
  type SocialEngagement,
} from '@openscout/contracts';

import type {
  SocialNormalizationResult,
  SocialNormalizeInput,
  SocialPageKind,
  SocialPlatformAdapter,
} from '@openscout/contracts';

/**
 * YouTube search, detail and comment adapter.
 *
 * The committed fixtures are sanitized `/youtubei/v1/search`,
 * `/youtubei/v1/player` and `/youtubei/v1/next` bodies captured from real
 * pages. Search nests `videoRenderer` entries under
 * `onResponseReceivedCommands` (sometimes `contents`), so the search branch
 * walks the whole body instead of assuming one path. Detail maps
 * `videoDetails` plus `microformat.playerMicroformatRenderer`; comments join
 * each `commentThreadRenderer` key to its `commentEntityPayload` under
 * `frameworkUpdates`. Only fields present in the response are mapped, and a
 * shape without a matching branch yields one warning and no records.
 */

const YOUTUBE_DOMAIN = 'youtube.com';
const YOUTUBE_WATCH_URL = 'https://www.youtube.com/watch?v=';
const YOUTUBE_SEARCH_URL = 'https://www.youtube.com/results?search_query=';
const YOUTUBE_SEARCH_ENDPOINT = '/youtubei/v1/search';
const YOUTUBE_PLAYER_ENDPOINT = '/youtubei/v1/player';
const YOUTUBE_NEXT_ENDPOINT = '/youtubei/v1/next';
const CAPTURE_ID_PREFIX = 'social-capture:youtube:';

const MAX_PRODUCT_LINKS = 20;
const MAX_MEDIA = 20;
const MAX_WARNINGS = 50;
const MAX_WARNING_LENGTH = 500;

/**
 * A real ISO-8601 timestamp, not a relative label such as "3 days ago".
 * Detail fields are converted to UTC ISO; comment `publishedTime` is usually
 * human text and must stay absent rather than be guessed.
 */
const ISO_TIMESTAMP_PATTERN =
  /^(?:\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})?)?)$/;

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

/** Reads an absolute http(s) URL and returns its normalized href. */
function readHttpUrl(value: unknown): string | undefined {
  const raw = readNonEmptyString(value);
  if (raw === undefined) {
    return undefined;
  }

  try {
    const url = new URL(raw);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** Reads a nonnegative integer counter that may be a number or a numeric string. */
function readNonNegativeCount(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  }
  if (typeof value !== 'string') {
    return undefined;
  }

  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    return undefined;
  }
  const count = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(count) && count >= 0 ? count : undefined;
}

/** Reads a strictly positive integer media dimension. */
function readPositiveDimension(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/** Converts a real ISO timestamp to UTC; relative text stays absent. */
function readIsoTimestamp(value: unknown): string | undefined {
  const text = readNonEmptyString(value);
  if (text === undefined || !ISO_TIMESTAMP_PATTERN.test(text)) {
    return undefined;
  }
  const date = new Date(text);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

/** Normalizes one optional trailing slash away from an endpoint pathname. */
function endpointPath(pathname: string): string {
  return pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
}

/** Reads the video id the current watch or shorts page is showing. */
function readPageVideoId(pageUrl: URL): string | undefined {
  if (pageUrl.pathname === '/watch' || pageUrl.pathname === '/watch/') {
    return readNonEmptyString(pageUrl.searchParams.get('v'));
  }

  const match = /^\/shorts\/([^/]+)\/?$/.exec(pageUrl.pathname);
  const segment = match?.[1];
  if (segment === undefined) {
    return undefined;
  }
  try {
    return readNonEmptyString(decodeURIComponent(segment));
  } catch {
    return readNonEmptyString(segment);
  }
}

/** Adds a bounded, contract-sized warning; later problems are dropped. */
function pushWarning(warnings: string[], message: string): void {
  if (warnings.length >= MAX_WARNINGS) {
    return;
  }
  warnings.push(
    message.length <= MAX_WARNING_LENGTH
      ? message
      : `${message.slice(0, MAX_WARNING_LENGTH - 3)}...`,
  );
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

/** Accepts an absolute URL or YouTube's relative browse path. */
function readProfileUrl(value: unknown): string | undefined {
  const text = readNonEmptyString(value);
  if (text === undefined) {
    return undefined;
  }

  if (text.startsWith('/')) {
    return `https://www.youtube.com${text}`;
  }

  try {
    const url = new URL(text);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** Reads the channel avatar from the linked channel thumbnail renderer. */
function readChannelAvatar(renderer: JsonRecord): string | undefined {
  const supported = renderer['channelThumbnailSupportedRenderers'];
  if (!isRecord(supported)) {
    return undefined;
  }
  const link = supported['channelThumbnailWithLinkRenderer'];
  if (!isRecord(link)) {
    return undefined;
  }
  return readThumbnail(link)?.url;
}

function readOwnerBadges(value: unknown): boolean | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }

  for (const badge of value) {
    if (!isRecord(badge)) {
      continue;
    }
    const renderer = badge['metadataBadgeRenderer'];
    if (!isRecord(renderer)) {
      continue;
    }
    const style = readNonEmptyString(renderer['style']);
    const icon = isRecord(renderer['icon']) ? renderer['icon'] : undefined;
    const iconType = icon === undefined ? undefined : readNonEmptyString(icon['iconType']);
    if (style?.includes('VERIFIED') === true || iconType === 'CHECK_CIRCLE_THICK') {
      return true;
    }
  }

  return undefined;
}

/**
 * Parses only strict English subscriber counters. Locale formats are skipped
 * rather than guessed; the compact suffix is the same one YouTube uses for
 * view counters.
 */
const PLAIN_SUBSCRIBER_COUNT_PATTERN = /^(\d{1,3}(?:,\d{3})*|\d+)\s+subscribers?$/i;
const COMPACT_SUBSCRIBER_COUNT_PATTERN = /^(\d+(?:\.\d+)?)([KMB])(?:\s+subscribers?)?$/i;
const NO_SUBSCRIBERS_PATTERN = /^no\s+subscribers?$/i;

function parseSubscriberCount(text: string): number | undefined {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  if (NO_SUBSCRIBERS_PATTERN.test(trimmed)) {
    return 0;
  }

  const plain = PLAIN_SUBSCRIBER_COUNT_PATTERN.exec(trimmed);
  if (plain !== null) {
    const numericText = plain[1];
    if (numericText === undefined) {
      return undefined;
    }
    const count = Number.parseInt(numericText.replace(/,/g, ''), 10);
    return Number.isSafeInteger(count) && count >= 0 ? count : undefined;
  }

  const compact = COMPACT_SUBSCRIBER_COUNT_PATTERN.exec(trimmed);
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

function readSubscriberCount(renderer: JsonRecord): number | undefined {
  const owner = renderer['videoOwnerRenderer'];
  const ownerRecord = isRecord(owner) ? owner : undefined;
  for (const value of [ownerRecord?.['subscriberCountText'], renderer['subscriberCountText']]) {
    const text = readText(value);
    if (text === undefined) {
      continue;
    }
    const count = parseSubscriberCount(text);
    if (count !== undefined) {
      return count;
    }
  }
  return undefined;
}

function readChannelBio(renderer: JsonRecord): string | undefined {
  const owner = renderer['videoOwnerRenderer'];
  if (!isRecord(owner)) {
    return undefined;
  }
  return readText(owner['description'])?.slice(0, 2_000);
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

  const profileUrl = readProfileUrl(browseEndpoint?.['canonicalBaseUrl']);
  if (profileUrl !== undefined) {
    author.profileUrl = profileUrl;
  }

  const avatarUrl = readChannelAvatar(renderer);
  if (avatarUrl !== undefined) {
    author.avatarUrl = avatarUrl;
  }

  const ownerRenderer = renderer['videoOwnerRenderer'];
  const ownerBadges = readOwnerBadges(
    isRecord(ownerRenderer) ? ownerRenderer['ownerBadges'] : renderer['ownerBadges'],
  );
  if (ownerBadges !== undefined) {
    author.isVerified = ownerBadges;
  }

  const subscriberCount = readSubscriberCount(renderer);
  if (subscriberCount !== undefined) {
    author.followerCount = subscriberCount;
  }

  const bio = readChannelBio(renderer);
  if (bio !== undefined) {
    author.bio = bio;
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

/** Maps a YouTube thumbnail list to media, preserving each real resolution once. */
function readMediaList(thumbnail: unknown): SocialCaptureMedia[] {
  if (!isRecord(thumbnail) || !Array.isArray(thumbnail['thumbnails'])) {
    return [];
  }

  const media: SocialCaptureMedia[] = [];
  const seen = new Set<string>();
  for (const candidate of thumbnail['thumbnails']) {
    if (!isRecord(candidate)) {
      continue;
    }

    const url = readHttpUrl(candidate['url']);
    if (url === undefined || seen.has(url)) {
      continue;
    }
    seen.add(url);

    const entry: SocialCaptureMedia = { type: 'thumbnail', url };
    const width = readPositiveDimension(candidate['width']);
    if (width !== undefined) {
      entry.width = width;
    }
    const height = readPositiveDimension(candidate['height']);
    if (height !== undefined) {
      entry.height = height;
    }
    media.push(entry);
    if (media.length >= MAX_MEDIA) {
      break;
    }
  }

  return media;
}

/**
 * Builds the video author only when a stable channel id exists. The committed
 * detail fixture has its channel id redacted before sanitization, so it
 * honestly carries no author; `ownerChannelName` alone is not an id.
 */
function readDetailAuthor(
  videoDetails: JsonRecord,
  microformat: JsonRecord,
): SocialCaptureAuthor | undefined {
  const externalId =
    readNonEmptyString(videoDetails['channelId']) ??
    readNonEmptyString(microformat['externalChannelId']);
  if (externalId === undefined) {
    return undefined;
  }

  const author: SocialCaptureAuthor = { externalId };
  const displayName =
    readNonEmptyString(videoDetails['author']) ??
    readNonEmptyString(microformat['ownerChannelName']);
  if (displayName !== undefined) {
    author.displayName = displayName;
  }

  const profileUrl = readProfileUrl(microformat['ownerProfileUrl']);
  if (profileUrl !== undefined) {
    author.profileUrl = profileUrl;
  }

  return author;
}

function readDetailAttributes(
  videoDetails: JsonRecord,
  microformat: JsonRecord,
): JsonObject | undefined {
  const attributes: JsonObject = {};

  const lengthSeconds =
    readNonNegativeCount(videoDetails['lengthSeconds']) ??
    readNonNegativeCount(microformat['lengthSeconds']);
  if (lengthSeconds !== undefined) {
    attributes['lengthSeconds'] = lengthSeconds;
  }

  const category = readNonEmptyString(microformat['category']);
  if (category !== undefined) {
    attributes['category'] = category;
  }

  if (Array.isArray(videoDetails['keywords'])) {
    const keywords: string[] = [];
    for (const value of videoDetails['keywords']) {
      const keyword = readNonEmptyString(value);
      if (keyword !== undefined) {
        keywords.push(keyword);
      }
    }
    if (keywords.length > 0) {
      attributes['keywords'] = keywords;
    }
  }

  return Object.keys(attributes).length > 0 ? attributes : undefined;
}

function buildDetailRecord(
  videoDetails: JsonRecord,
  microformat: JsonRecord,
  input: SocialNormalizeInput,
): SocialCaptureRecord | undefined {
  const externalId = readNonEmptyString(videoDetails['videoId']);
  if (externalId === undefined) {
    return undefined;
  }

  const title = readNonEmptyString(videoDetails['title']) ?? readText(microformat['title']);
  const text =
    readNonEmptyString(videoDetails['shortDescription']) ?? readText(microformat['description']);
  const author = readDetailAuthor(videoDetails, microformat);
  const publishedAt =
    readIsoTimestamp(microformat['publishDate']) ?? readIsoTimestamp(microformat['uploadDate']);
  const viewCount =
    readNonNegativeCount(videoDetails['viewCount']) ??
    readNonNegativeCount(microformat['viewCount']);
  const likeCount = readNonNegativeCount(microformat['likeCount']);
  const metrics: SocialEngagement = {};
  if (viewCount !== undefined) {
    metrics.viewCount = viewCount;
  }
  if (likeCount !== undefined) {
    metrics.likeCount = likeCount;
  }

  let media = readMediaList(videoDetails['thumbnail']);
  if (media.length === 0) {
    media = readMediaList(microformat['thumbnail']);
  }

  const attributes = readDetailAttributes(videoDetails, microformat);
  const productLinks = extractProductLinks([text]);

  const record: SocialCaptureRecord = {
    schemaVersion: 1,
    captureId: `${CAPTURE_ID_PREFIX}${externalId}`,
    platform: 'youtube',
    externalId,
    kind: 'video',
    url: `${YOUTUBE_WATCH_URL}${externalId}`,
    provenance: buildProvenance(input),
  };

  if (title !== undefined) {
    record.title = title;
  }
  if (text !== undefined) {
    record.text = text;
  }
  if (author !== undefined) {
    record.author = author;
  }
  if (publishedAt !== undefined) {
    record.publishedAt = publishedAt;
  }
  if (Object.keys(metrics).length > 0) {
    record.metrics = metrics;
  }
  if (media.length > 0) {
    record.media = media;
  }
  if (attributes !== undefined) {
    record.attributes = attributes;
  }
  if (productLinks.length > 0) {
    record.productLinks = productLinks;
  }

  return record;
}

/** Maps one `/youtubei/v1/player` body to at most one video record. */
function normalizeDetailResponse(input: SocialNormalizeInput): SocialNormalizationResult {
  try {
    if (!isRecord(input.body)) {
      return {
        posts: [],
        comments: [],
        warnings: ['YouTube player response is not an object; the response shape is unknown.'],
      };
    }

    const videoDetails = input.body['videoDetails'];
    if (!isRecord(videoDetails)) {
      return {
        posts: [],
        comments: [],
        warnings: [
          'YouTube player response has no videoDetails object; the response shape is unknown.',
        ],
      };
    }

    const externalId = readNonEmptyString(videoDetails['videoId']);
    if (externalId === undefined) {
      return {
        posts: [],
        comments: [],
        warnings: ['YouTube player response has no videoDetails.videoId; no video was emitted.'],
      };
    }

    // YouTube prefetches player responses for related videos. A response whose
    // video id does not match the open page is not this task's detail post.
    const expectedVideoId = readPageVideoId(input.pageUrl);
    if (expectedVideoId !== undefined && expectedVideoId !== externalId) {
      return {
        posts: [],
        comments: [],
        warnings: [
          `Skipped YouTube player response for "${externalId}" because the page expects "${expectedVideoId}".`,
        ],
      };
    }

    const microformatContainer = input.body['microformat'];
    const microformat =
      isRecord(microformatContainer) && isRecord(microformatContainer['playerMicroformatRenderer'])
        ? microformatContainer['playerMicroformatRenderer']
        : {};

    const record = buildDetailRecord(videoDetails, microformat, input);
    if (record === undefined) {
      return {
        posts: [],
        comments: [],
        warnings: [
          `YouTube player response for "${externalId}" could not be mapped; no video was emitted.`,
        ],
      };
    }

    const parsed = SocialCaptureRecordSchema.safeParse(record);
    if (!parsed.success) {
      return {
        posts: [],
        comments: [],
        warnings: [
          `Dropped invalid YouTube detail video "${externalId}": ${firstIssueMessage(parsed.error)}.`,
        ],
      };
    }

    return { posts: [parsed.data], comments: [], warnings: [] };
  } catch (error) {
    return {
      posts: [],
      comments: [],
      warnings: [`Failed to normalize the YouTube player response: ${errorMessage(error)}.`],
    };
  }
}

/**
 * Indexes `frameworkUpdates.entityBatchUpdate.mutations[].payload.commentEntityPayload`
 * by the same key the thread's `commentViewModel` carries.
 */
function collectCommentPayloads(body: unknown): Map<string, JsonRecord> {
  const payloads = new Map<string, JsonRecord>();
  const frameworkUpdates = isRecord(body) ? body['frameworkUpdates'] : undefined;
  const entityBatchUpdate = isRecord(frameworkUpdates)
    ? frameworkUpdates['entityBatchUpdate']
    : undefined;
  const mutations = isRecord(entityBatchUpdate) ? entityBatchUpdate['mutations'] : undefined;
  if (!Array.isArray(mutations)) {
    return payloads;
  }

  for (const mutation of mutations) {
    if (!isRecord(mutation)) {
      continue;
    }
    const payload = mutation['payload'];
    if (!isRecord(payload)) {
      continue;
    }
    const entity = payload['commentEntityPayload'];
    if (!isRecord(entity)) {
      continue;
    }
    const key = readNonEmptyString(entity['key']);
    if (key !== undefined && !payloads.has(key)) {
      payloads.set(key, entity);
    }
  }

  return payloads;
}

/**
 * Collects only outermost `commentThreadRenderer` values. Nested replies are
 * reached through their parent's `replies.commentRepliesRenderer.contents`,
 * so a reply is never mistaken for a top-level thread.
 */
function collectThreadRenderers(body: unknown): JsonRecord[] {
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
    const renderer = record['commentThreadRenderer'];
    if (isRecord(renderer)) {
      renderers.push(renderer);
      continue;
    }
    for (const key of Object.keys(record)) {
      pending.push(record[key]);
    }
  }

  return renderers;
}

function readThreadViewModel(thread: JsonRecord): JsonRecord | undefined {
  const wrapper = thread['commentViewModel'];
  if (!isRecord(wrapper)) {
    return undefined;
  }
  const viewModel = wrapper['commentViewModel'];
  return isRecord(viewModel) ? viewModel : undefined;
}

/** Reads loaded reply threads; continuation items are intentionally ignored. */
function readThreadReplies(thread: JsonRecord): JsonRecord[] {
  const replies = thread['replies'];
  if (!isRecord(replies)) {
    return [];
  }
  const renderer = replies['commentRepliesRenderer'];
  if (!isRecord(renderer) || !Array.isArray(renderer['contents'])) {
    return [];
  }

  const children: JsonRecord[] = [];
  for (const item of renderer['contents']) {
    if (isRecord(item) && isRecord(item['commentThreadRenderer'])) {
      children.push(item['commentThreadRenderer']);
    }
  }
  return children;
}

function readCommentAuthor(properties: JsonRecord): SocialCaptureAuthor | undefined {
  const author = properties['author'];
  if (!isRecord(author)) {
    return undefined;
  }
  const externalId = readNonEmptyString(author['channelId']);
  if (externalId === undefined) {
    return undefined;
  }

  const result: SocialCaptureAuthor = { externalId };
  const displayName = readNonEmptyString(author['displayName']);
  if (displayName !== undefined) {
    result.displayName = displayName;
  }
  return result;
}

function readCommentText(properties: JsonRecord): string | undefined {
  const content = properties['content'];
  return isRecord(content) ? readNonEmptyString(content['content']) : undefined;
}

interface ThreadComment {
  comment?: SocialCaptureComment;
  externalId?: string;
}

function buildThreadComment(
  thread: JsonRecord,
  parentExternalId: string | undefined,
  postExternalId: string,
  input: SocialNormalizeInput,
  payloads: Map<string, JsonRecord>,
  warnings: string[],
): ThreadComment {
  const viewModel = readThreadViewModel(thread);
  const commentKey =
    viewModel === undefined ? undefined : readNonEmptyString(viewModel['commentKey']);
  if (commentKey === undefined) {
    pushWarning(
      warnings,
      'Skipped a YouTube comment thread without a commentViewModel.commentKey.',
    );
    return {};
  }

  const payload = payloads.get(commentKey);
  if (payload === undefined) {
    pushWarning(
      warnings,
      `Skipped a YouTube comment thread whose key has no commentEntityPayload: "${commentKey}".`,
    );
    return {};
  }

  const properties = payload['properties'];
  if (!isRecord(properties)) {
    pushWarning(
      warnings,
      `Skipped a YouTube commentEntityPayload without properties: "${commentKey}".`,
    );
    return {};
  }

  const externalId =
    readNonEmptyString(properties['commentId']) ??
    (viewModel === undefined ? undefined : readNonEmptyString(viewModel['commentId']));
  if (externalId === undefined) {
    pushWarning(warnings, `Skipped a YouTube comment without a commentId: "${commentKey}".`);
    return {};
  }

  const text = readCommentText(properties);
  if (text === undefined) {
    pushWarning(warnings, `Skipped a YouTube comment "${externalId}" without text.`);
    return { externalId };
  }

  const toolbar = payload['toolbar'];
  const likeCount = isRecord(toolbar)
    ? (readNonNegativeCount(toolbar['likeCountNotliked']) ??
      readNonNegativeCount(toolbar['likeCountLiked']))
    : undefined;
  const metrics: SocialEngagement = {};
  if (likeCount !== undefined) {
    metrics.likeCount = likeCount;
  }

  const comment: SocialCaptureComment = {
    schemaVersion: 1,
    captureId: `${CAPTURE_ID_PREFIX}comment:${externalId}`,
    platform: 'youtube',
    postExternalId,
    externalId,
    text,
    provenance: buildProvenance(input),
  };
  if (parentExternalId !== undefined) {
    comment.parentExternalId = parentExternalId;
  }
  const author = readCommentAuthor(properties);
  if (author !== undefined) {
    comment.author = author;
  }
  const publishedAt = readIsoTimestamp(properties['publishedTime']);
  if (publishedAt !== undefined) {
    comment.publishedAt = publishedAt;
  }
  if (Object.keys(metrics).length > 0) {
    comment.metrics = metrics;
  }

  const parsed = SocialCaptureCommentSchema.safeParse(comment);
  if (!parsed.success) {
    pushWarning(
      warnings,
      `Dropped an invalid YouTube comment "${externalId}": ${firstIssueMessage(parsed.error)}.`,
    );
    return { externalId };
  }

  return { comment: parsed.data, externalId };
}

/** Maps one `/youtubei/v1/next` comment page to wire-level comments. */
function normalizeCommentsResponse(input: SocialNormalizeInput): SocialNormalizationResult {
  try {
    const shortsMatch = /^\/shorts\/([^/]+)\/?/.exec(input.pageUrl.pathname);
    const postExternalId =
      readNonEmptyString(input.pageUrl.searchParams.get('v')) ??
      readNonEmptyString(shortsMatch?.[1]);
    if (postExternalId === undefined) {
      return {
        posts: [],
        comments: [],
        warnings: [
          'YouTube comments response has no watch-page v video id; comments cannot be attributed to a post.',
        ],
      };
    }

    const threads = collectThreadRenderers(input.body);
    if (threads.length === 0) {
      return {
        posts: [],
        comments: [],
        warnings: [
          'YouTube next response has no commentThreadRenderer entries; the response shape is unknown.',
        ],
      };
    }

    const payloads = collectCommentPayloads(input.body);
    if (payloads.size === 0) {
      return {
        posts: [],
        comments: [],
        warnings: [
          'YouTube next response has no commentEntityPayload entries; the response shape is unknown.',
        ],
      };
    }

    const warnings: string[] = [];
    const comments: SocialCaptureComment[] = [];
    const seen = new Set<string>();

    const visit = (thread: JsonRecord, parentExternalId: string | undefined): void => {
      const parsed = buildThreadComment(
        thread,
        parentExternalId,
        postExternalId,
        input,
        payloads,
        warnings,
      );
      if (parsed.comment !== undefined) {
        if (seen.has(parsed.comment.externalId)) {
          pushWarning(
            warnings,
            `Skipped duplicate YouTube comment "${parsed.comment.externalId}".`,
          );
        } else {
          seen.add(parsed.comment.externalId);
          comments.push(parsed.comment);
        }
      }

      for (const reply of readThreadReplies(thread)) {
        visit(reply, parsed.externalId);
      }
    };

    for (const thread of threads) {
      visit(thread, undefined);
    }

    return { posts: [], comments, warnings };
  } catch (error) {
    return {
      posts: [],
      comments: [],
      warnings: [`Failed to normalize the YouTube comments response: ${errorMessage(error)}.`],
    };
  }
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

function buildProvenance(input: SocialNormalizeInput): SocialCaptureRecord['provenance'] {
  return {
    accessMethod: 'user-assisted',
    provider: 'chrome-extension',
    sourceUrl: input.pageUrl.href,
    ...(input.authState === undefined ? {} : { authState: input.authState }),
    capturedAt: input.capturedAt,
  };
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

  const record: SocialCaptureRecord = {
    schemaVersion: 1,
    captureId: `${CAPTURE_ID_PREFIX}${externalId}`,
    platform: 'youtube',
    externalId,
    kind: 'video',
    url: `${YOUTUBE_WATCH_URL}${externalId}`,
    provenance: buildProvenance(input),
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

/** Maps one `/youtubei/v1/search` body to video records. */
function normalizeSearchResponse(input: SocialNormalizeInput): SocialNormalizationResult {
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
          pushWarning(warnings, 'Dropped a YouTube videoRenderer without a videoId.');
          continue;
        }

        const parsed = SocialCaptureRecordSchema.safeParse(record);
        if (!parsed.success) {
          pushWarning(
            warnings,
            `Dropped invalid YouTube video "${externalId ?? 'unknown'}": ${firstIssueMessage(parsed.error)}.`,
          );
          continue;
        }
        posts.push(parsed.data);
      } catch (error) {
        pushWarning(
          warnings,
          `Dropped an unreadable YouTube videoRenderer: ${errorMessage(error)}.`,
        );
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
}

export function createYoutubeAdapter(): SocialPlatformAdapter {
  return {
    platform: 'youtube',
    version: '2',
    capabilities: { search: true, detail: true, comments: true },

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
      if (url.protocol !== 'https:' || !isYoutubeHost(url)) {
        return false;
      }
      const path = endpointPath(url.pathname);
      return (
        path === YOUTUBE_SEARCH_ENDPOINT ||
        path === YOUTUBE_PLAYER_ENDPOINT ||
        path === YOUTUBE_NEXT_ENDPOINT
      );
    },

    normalize(input: SocialNormalizeInput): SocialNormalizationResult {
      const path = endpointPath(input.url.pathname);
      const pagePath = input.pageUrl.pathname;
      const embedded = input.source === 'embedded';
      const embeddedSearch = embedded && (pagePath === '/results' || pagePath === '/results/');
      const embeddedDetail =
        embedded &&
        (pagePath === '/watch' || pagePath === '/watch/' || pagePath.startsWith('/shorts/'));

      if (path === YOUTUBE_SEARCH_ENDPOINT || embeddedSearch) {
        return normalizeSearchResponse(input);
      }
      if (path === YOUTUBE_PLAYER_ENDPOINT || embeddedDetail) {
        return normalizeDetailResponse(input);
      }
      if (path === YOUTUBE_NEXT_ENDPOINT) {
        return normalizeCommentsResponse(input);
      }

      return {
        posts: [],
        comments: [],
        warnings: [
          `YouTube response endpoint "${input.url.pathname}" has no search, detail or comments branch; the response shape is unknown.`,
        ],
      };
    },
  };
}

/** Shared adapter instance; the registry wires it in a later task. */
export const youtubeAdapter = createYoutubeAdapter();
