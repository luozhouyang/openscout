import {
  SocialCaptureCommentSchema,
  SocialCaptureRecordSchema,
  type JsonObject,
  type SocialCaptureComment,
  type SocialCaptureMedia,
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
const DETAIL_PAGE_CODE_PATH = /^\/(?:p|reel)\/([^/]+)\/?$/;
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
const MAX_PRODUCT_LINKS = 20;
const MAX_CAROUSEL_DEPTH = 2;
const MAX_COMMENT_CORRELATIONS = 2000;
const MAX_IDENTIFIER_LENGTH = 300;
const MAX_MEDIA_URL_LENGTH = 2048;
const MAX_WARNING_LENGTH = 500;

const PRODUCT_LINK_PATTERN = /https?:\/\/[^\s<>"'\x60]+/gi;
const TRAILING_URL_PUNCTUATION = /[),.;!?\]}]+$/;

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

/** Reads the shortcode from a /p/<code>/ or /reel/<code>/ page URL. */
function readPageShortcode(pageUrl: URL): string | undefined {
  const match = DETAIL_PAGE_CODE_PATH.exec(pageUrl.pathname);
  return match?.[1];
}

/**
 * Remembers a comment's post so a later replies-only response can join it.
 * The map is bounded and evicts the oldest entry first.
 */
function rememberCommentPost(
  commentPosts: Map<string, string>,
  commentExternalId: string,
  postExternalId: string,
): void {
  if (!commentPosts.has(commentExternalId) && commentPosts.size >= MAX_COMMENT_CORRELATIONS) {
    const oldest = commentPosts.keys().next().value;
    if (oldest !== undefined) {
      commentPosts.delete(oldest);
    }
  }
  commentPosts.set(commentExternalId, postExternalId);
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

/** Reads an identifier that must be safe as a path segment and bounded. */
function readSafeIdentifier(value: unknown): string | undefined {
  const id = readId(value);
  return id === undefined || id.length > MAX_IDENTIFIER_LENGTH || UNSAFE_ID.test(id)
    ? undefined
    : id;
}

/**
 * Instagram's comments endpoint identifies the post as `POLARIS_<pk>` while
 * the detail payload uses `pk` and a composite `<pk>_<user>` id. Canonicalize
 * to the media pk so a comment joins the post captured on the detail page.
 */
function canonicalMediaId(value: unknown): string | undefined {
  const id = readSafeIdentifier(value);
  if (id === undefined) {
    return undefined;
  }
  if (id.startsWith('POLARIS_')) {
    return readSafeIdentifier(id.slice('POLARIS_'.length));
  }
  const composite = /^(\d+)_(\d+)$/.exec(id);
  return composite?.[1] ?? id;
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

  const hdAvatar = isRecord(value['hd_profile_pic_url_info'])
    ? readHttpUrl(value['hd_profile_pic_url_info']['url'])
    : undefined;
  const avatarUrl = hdAvatar ?? readHttpUrl(value['profile_pic_url']);
  const bio = readText(value['biography'], 2_000);
  const edgeFollowedBy = isRecord(value['edge_followed_by'])
    ? value['edge_followed_by']
    : undefined;
  const edgeFollow = isRecord(value['edge_follow']) ? value['edge_follow'] : undefined;
  const followerCount =
    readCount(value['follower_count']) ??
    (edgeFollowedBy === undefined ? undefined : readCount(edgeFollowedBy['count']));
  const followingCount =
    readCount(value['following_count']) ??
    (edgeFollow === undefined ? undefined : readCount(edgeFollow['count']));
  const postCount = readCount(value['media_count']);
  const isVerified = typeof value['is_verified'] === 'boolean' ? value['is_verified'] : undefined;

  return {
    externalId,
    ...(handle === undefined ? {} : { handle }),
    ...(displayName === undefined ? {} : { displayName }),
    ...(avatarUrl === undefined ? {} : { avatarUrl }),
    ...(bio === undefined ? {} : { bio }),
    ...(followerCount === undefined ? {} : { followerCount }),
    ...(followingCount === undefined ? {} : { followingCount }),
    ...(postCount === undefined ? {} : { postCount }),
    ...(isVerified === undefined ? {} : { isVerified }),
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

  // Instagram reports views on some media and play counts on others; both
  // describe the same consumption counter, so the canonical view_count wins.
  const viewCount = readCount(item['view_count']) ?? readCount(item['play_count']);
  if (viewCount !== undefined) {
    metrics.viewCount = viewCount;
  }

  return Object.keys(metrics).length === 0 ? undefined : metrics;
}

type MediaSelection = 'first' | 'largest';

/**
 * Reads an image candidate. Search fixtures list the original first but carry
 * many duplicate crops, so search prefers the largest; detail responses use
 * the explicit `candidates[0]` the detail page displays.
 */
function readImageMedia(
  value: unknown,
  selection: MediaSelection = 'largest',
): SocialCaptureMedia | undefined {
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
    const media: SocialCaptureMedia = {
      type: 'image',
      url,
      ...(width === undefined ? {} : { width }),
      ...(height === undefined ? {} : { height }),
    };

    if (selection === 'first') {
      return media;
    }

    if (best === undefined || area > best.area) {
      best = { media, area };
    }
  }

  return best?.media;
}

/** Reads a video rendition, choosing the largest or the first as requested. */
function readVideoMedia(
  value: unknown,
  selection: MediaSelection = 'largest',
): SocialCaptureMedia | undefined {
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
    const media: SocialCaptureMedia = {
      type: 'video',
      url,
      ...(width === undefined ? {} : { width }),
      ...(height === undefined ? {} : { height }),
    };

    if (selection === 'first') {
      return media;
    }

    if (best === undefined || area > best.area) {
      best = { media, area };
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
function appendContentMedia(
  collector: MediaCollector,
  item: JsonRecord,
  selection: MediaSelection,
): void {
  const image = readImageMedia(item['image_versions2'], selection);
  const video = readVideoMedia(item['video_versions'], selection);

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
function appendItemMedia(
  collector: MediaCollector,
  item: JsonRecord,
  depth: number,
  selection: MediaSelection,
): void {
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
      appendItemMedia(collector, child, depth + 1, selection);
      if (collector.media.length >= MAX_MEDIA) {
        break;
      }
    }
    if (collector.media.length > before) {
      return;
    }
  }

  appendContentMedia(collector, item, selection);
}

/**
 * Maps an item's media. Search keeps its proven largest-candidate behavior;
 * detail uses the response's first candidate/rendition, matching the media the
 * captured page actually renders.
 */
function readMedia(
  item: JsonRecord,
  selection: MediaSelection = 'largest',
): SocialCaptureMedia[] | undefined {
  const collector: MediaCollector = { media: [], seen: new Set<string>() };
  appendItemMedia(collector, item, 0, selection);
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

  const productType = readText(item['product_type'], 200);
  if (productType !== undefined) {
    attributes['productType'] = productType;
  }

  return Object.keys(attributes).length === 0 ? undefined : attributes;
}

/** Extracts explicit absolute http(s) links from a detail caption. */
function readProductLinks(text: string | undefined): string[] | undefined {
  if (text === undefined) {
    return undefined;
  }

  const links: string[] = [];
  const seen = new Set<string>();

  for (const match of text.matchAll(PRODUCT_LINK_PATTERN)) {
    const candidate = match[0].replace(TRAILING_URL_PUNCTUATION, '');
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

  return links.length === 0 ? undefined : links;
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

function normalizeDetailItem(
  value: unknown,
  input: SocialNormalizeInput,
  warnings: string[],
): SocialCaptureRecord | undefined {
  if (!isRecord(value)) {
    warn(warnings, 'Instagram detail item is not an object; skipped it.');
    return undefined;
  }

  const externalId = canonicalMediaId(value['pk']) ?? canonicalMediaId(value['id']);
  if (externalId === undefined) {
    warn(warnings, 'Instagram detail item has no usable media id; skipped it.');
    return undefined;
  }

  const code = readSafeIdentifier(value['code']);
  if (code === undefined) {
    warn(warnings, `Instagram detail media "${externalId}" has no usable code; skipped it.`);
    return undefined;
  }

  const pageShortcode = readPageShortcode(input.pageUrl);
  if (pageShortcode !== undefined && pageShortcode !== code) {
    warn(
      warnings,
      `Instagram detail media "${externalId}" has code "${code}" but the page is "${pageShortcode}"; skipped it.`,
    );
    return undefined;
  }

  const caption = value['caption'];
  const text = isRecord(caption) ? readText(caption['text'], MAX_TEXT_LENGTH) : undefined;
  const author = readAuthor(value['user']) ?? readAuthor(value['owner']);
  const publishedAt = readPublishedAt(value['taken_at']);
  const metrics = readMetrics(value);
  const media = readMedia(value, 'first');
  const attributes = readAttributes(value);
  const productLinks = readProductLinks(text);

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
    ...(productLinks === undefined ? {} : { productLinks }),
    ...(attributes === undefined ? {} : { attributes }),
    provenance: buildProvenance(input),
  };

  const parsed = SocialCaptureRecordSchema.safeParse(record);
  if (!parsed.success) {
    warn(
      warnings,
      `Dropped an invalid Instagram detail post "${externalId}": ${issueSummary(parsed.error.issues)}.`,
    );
    return undefined;
  }

  return parsed.data;
}

function normalizeDetail(input: SocialNormalizeInput): SocialNormalizationResult {
  const items = readPath(input.body, ['data', 'xdt_api__v1__media__shortcode__web_info', 'items']);

  if (!Array.isArray(items)) {
    return {
      posts: [],
      comments: [],
      warnings: [
        'Instagram detail response has no data.xdt_api__v1__media__shortcode__web_info.items array; the response shape is unknown.',
      ],
    };
  }

  const warnings: string[] = [];
  const posts: SocialCaptureRecord[] = [];
  const first = items[0];
  if (first !== undefined) {
    const record = normalizeDetailItem(first, input, warnings);
    if (record !== undefined) {
      posts.push(record);
    }
  }

  return { posts, comments: [], warnings };
}

function readCommentMetrics(node: JsonRecord): SocialEngagement | undefined {
  const likeCount = readCount(node['comment_like_count']);
  return likeCount === undefined ? undefined : { likeCount };
}

function buildComment(
  value: unknown,
  postExternalId: string,
  parentExternalId: string | undefined,
  input: SocialNormalizeInput,
  warnings: string[],
  label: string,
): SocialCaptureComment | undefined {
  if (!isRecord(value)) {
    warn(warnings, `Instagram ${label} is not an object; skipped it.`);
    return undefined;
  }

  const externalId = readSafeIdentifier(value['id']) ?? readSafeIdentifier(value['pk']);
  if (externalId === undefined) {
    warn(warnings, `Instagram ${label} has no usable comment id; skipped it.`);
    return undefined;
  }

  const text = readText(value['text'], MAX_TEXT_LENGTH);
  if (text === undefined) {
    warn(warnings, `Instagram comment "${externalId}" has no usable text; skipped it.`);
    return undefined;
  }

  const author = readAuthor(value['user']);
  const publishedAt = readPublishedAt(value['created_at']);
  const metrics = readCommentMetrics(value);

  const comment: SocialCaptureComment = {
    schemaVersion: 1,
    captureId: `${CAPTURE_ID_PREFIX}comment:${externalId}`,
    platform: 'instagram',
    postExternalId,
    externalId,
    ...(parentExternalId === undefined ? {} : { parentExternalId }),
    text,
    ...(author === undefined ? {} : { author }),
    ...(publishedAt === undefined ? {} : { publishedAt }),
    ...(metrics === undefined ? {} : { metrics }),
    provenance: buildProvenance(input),
  };

  const parsed = SocialCaptureCommentSchema.safeParse(comment);
  if (!parsed.success) {
    warn(
      warnings,
      `Dropped an invalid Instagram comment "${externalId}": ${issueSummary(parsed.error.issues)}.`,
    );
    return undefined;
  }

  return parsed.data;
}

function normalizeComments(
  input: SocialNormalizeInput,
  commentPosts: Map<string, string>,
): SocialNormalizationResult {
  const media = readPath(input.body, ['data', 'comments_media']);
  if (!isRecord(media)) {
    return {
      posts: [],
      comments: [],
      warnings: [
        'Instagram comments response has no data.comments_media object; the response shape is unknown.',
      ],
    };
  }

  const postExternalId = canonicalMediaId(media['id']) ?? canonicalMediaId(media['pk']);
  if (postExternalId === undefined) {
    return {
      posts: [],
      comments: [],
      warnings: [
        'Instagram comments response has no data.comments_media.id; comments cannot be attributed to a post.',
      ],
    };
  }

  const edges = readPath(media, ['comments_connection', 'edges']);
  if (!Array.isArray(edges)) {
    return {
      posts: [],
      comments: [],
      warnings: [
        'Instagram comments response has no data.comments_media.comments_connection.edges array; the response shape is unknown.',
      ],
    };
  }

  const warnings: string[] = [];
  const comments: SocialCaptureComment[] = [];

  for (const [index, edge] of edges.entries()) {
    const node = isRecord(edge) ? edge['node'] : undefined;
    const parentExternalId = isRecord(node)
      ? readSafeIdentifier(node['parent_comment_id'])
      : undefined;
    const comment = buildComment(
      node,
      postExternalId,
      parentExternalId,
      input,
      warnings,
      `comment edge ${index}`,
    );
    if (comment !== undefined) {
      comments.push(comment);
      rememberCommentPost(commentPosts, comment.externalId, postExternalId);
    }
  }

  return { posts: [], comments, warnings };
}

function normalizeReplies(
  input: SocialNormalizeInput,
  commentPosts: Map<string, string>,
): SocialNormalizationResult {
  const data = readPath(input.body, ['data']);
  const fetch = isRecord(data) ? data['fetch__XIGComment'] : undefined;
  if (!isRecord(fetch)) {
    return {
      posts: [],
      comments: [],
      warnings: [
        'Instagram replies response has no data.fetch__XIGComment object; the response shape is unknown.',
      ],
    };
  }

  const parentCommentId = readSafeIdentifier(fetch['id']);
  const correlatedPostId =
    parentCommentId === undefined ? undefined : commentPosts.get(parentCommentId);
  const explicitPostId =
    readSafeIdentifier(fetch['media_id']) ??
    readSafeIdentifier(fetch['mediaId']) ??
    (isRecord(data) ? readSafeIdentifier(data['media_id']) : undefined) ??
    (isRecord(data) ? readSafeIdentifier(data['mediaId']) : undefined);
  const postExternalId = correlatedPostId ?? explicitPostId;

  if (postExternalId === undefined) {
    return {
      posts: [],
      comments: [],
      warnings: [
        'Instagram replies response has no provable post id (no comments-cache match and no media_id/mediaId); skipped the child comments rather than inventing a post.',
      ],
    };
  }

  const edges = readPath(fetch, ['child_comments_connection', 'edges']);
  if (!Array.isArray(edges)) {
    return {
      posts: [],
      comments: [],
      warnings: [
        'Instagram replies response has no data.fetch__XIGComment.child_comments_connection.edges array; the response shape is unknown.',
      ],
    };
  }

  const warnings: string[] = [];
  const comments: SocialCaptureComment[] = [];
  const parentFallback = parentCommentId;

  for (const [index, edge] of edges.entries()) {
    const node = isRecord(edge) ? edge['node'] : undefined;
    const parentExternalId = isRecord(node)
      ? (readSafeIdentifier(node['parent_comment_id']) ?? parentFallback)
      : parentFallback;
    const comment = buildComment(
      node,
      postExternalId,
      parentExternalId,
      input,
      warnings,
      `reply edge ${index}`,
    );
    if (comment !== undefined) {
      comments.push(comment);
    }
  }

  return { posts: [], comments, warnings };
}

function normalizeSearch(input: SocialNormalizeInput): SocialNormalizationResult {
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
}

function unknownShape(): SocialNormalizationResult {
  return {
    posts: [],
    comments: [],
    warnings: [
      'Instagram GraphQL response has no recognized search, detail or comments envelope; the response shape is unknown.',
    ],
  };
}

/** Creates the Instagram adapter backed by the captured GraphQL fixtures. */
export function createInstagramAdapter(): SocialPlatformAdapter {
  // Per-adapter, bounded memo of comment id -> post id. A comments response
  // fills it; a later replies-only response uses the parent comment id to join
  // its children to the post without inventing an attribution.
  const commentPosts = new Map<string, string>();

  return {
    platform: 'instagram',
    version: '2',
    capabilities: { search: true, detail: true, comments: true },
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
      const data = readPath(input.body, ['data']);
      if (!isRecord(data)) {
        return unknownShape();
      }

      if (isRecord(data['xdt_fbsearch__top_serp_graphql'])) {
        return normalizeSearch(input);
      }
      if (isRecord(data['xdt_api__v1__media__shortcode__web_info'])) {
        return normalizeDetail(input);
      }
      if (isRecord(data['comments_media'])) {
        return normalizeComments(input, commentPosts);
      }
      if (isRecord(data['fetch__XIGComment'])) {
        return normalizeReplies(input, commentPosts);
      }

      return unknownShape();
    },
  };
}
