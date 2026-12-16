import {
  IsoDateSchema,
  SocialCaptureCommentSchema,
  SocialCaptureRecordSchema,
  type JsonObject,
  type SocialCaptureComment,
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
} from '@product-scout/platform-contract';

/**
 * Pinterest search, pin-detail and comment adapter.
 *
 * Captured responses:
 * - search: `/resource/BaseSearchResource/get/` with
 *   `resource_response.data.results[]`;
 * - detail: `/resource/PinResource/get/` with `resource_response.data` set to
 *   one pin;
 * - comments: `/resource/UnifiedCommentsResource/get/` with top-level comments
 *   under `resource_response.data`.
 *
 * Search and detail funnel through `normalizePin`, so they never map the same
 * platform field differently. The captured comment payload does not carry its
 * pin id, so comments attach to the safe `/pin/<id>/` id in the page URL. A
 * missing field stays absent and an unknown top-level shape yields a bounded
 * warning and no records.
 */

const PINTEREST_HOST = 'pinterest.com';
const PINTEREST_WEB_ORIGIN = 'https://www.pinterest.com';
const SEARCH_PAGE_PATH = /^\/search\/pins\/?$/;
const DETAIL_PAGE_PATH = /^\/pin\/([^/]+)\/?$/;
const COMMENTS_RESPONSE_PATH = /^\/resource\/UnifiedCommentsResource\/get\/?$/;
/** Exactly the three captured resources; no trailing path segments. */
const CAPTURED_RESPONSE_PATH =
  /^\/resource\/(?:BaseSearchResource|PinResource|UnifiedCommentsResource)\/get\/?$/;

/** IDs become a path segment, so separators and whitespace are rejected. */
const UNSAFE_ID = /[\s/\\?#]/;
/** Pin and comment ids stay a bounded identifier, never an unbounded blob. */
const MAX_IDENTIFIER_LENGTH = 200;

/** A batch of adapter warnings is bounded; the wire contract caps at 50. */
const MAX_ADAPTER_WARNINGS = 20;
const MAX_WARNING_LENGTH = 500;
const OMITTED_WARNING = 'Additional Pinterest warnings were omitted to keep the capture bounded.';

/** Which captured response a pin object came from. */
type PinContext = 'search' | 'detail';

interface PinTarget {
  context: PinContext;
  values: unknown[];
}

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

/** Adds a warning once and keeps both the count and each string bounded. */
function warn(warnings: string[], message: string): void {
  if (warnings.includes(OMITTED_WARNING)) {
    return;
  }
  if (warnings.length >= MAX_ADAPTER_WARNINGS) {
    warnings.push(OMITTED_WARNING);
    return;
  }
  const text = message.trim();
  if (text.length === 0) {
    return;
  }
  warnings.push(
    text.length <= MAX_WARNING_LENGTH ? text : `${text.slice(0, MAX_WARNING_LENGTH - 1)}…`,
  );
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

/**
 * Reads the pin id from the `/pin/<id>/` page that produced the comments.
 * The captured comments resource does not carry it, so an absent or unsafe
 * segment must warn instead of guessing a parent post.
 */
function readPagePinId(pageUrl: URL): string | undefined {
  const match = DETAIL_PAGE_PATH.exec(pageUrl.pathname);
  const id = match?.[1]?.trim();
  if (id === undefined || id.length === 0 || id.length > MAX_IDENTIFIER_LENGTH) {
    return undefined;
  }
  if (UNSAFE_ID.test(id)) {
    return undefined;
  }
  return id;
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

/**
 * Accepts an ISO-8601 timestamp or Pinterest's captured RFC-2822-style
 * `created_at` text and normalizes the latter to ISO. Opaque sanitizer
 * pseudonyms never parse and therefore stay absent rather than fabricated.
 */
function readPublishedAt(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  if (IsoDateSchema.safeParse(trimmed).success) {
    return trimmed;
  }

  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) {
    return undefined;
  }
  return new Date(parsed).toISOString();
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

  const avatarUrl =
    readHttpUrl(value['image_medium_url']) ??
    readHttpUrl(value['image_large_url']) ??
    readHttpUrl(value['image_small_url']);
  const bio =
    readText(value['about'], 2_000) ??
    readText(value['bio'], 2_000) ??
    readText(value['description'], 2_000);
  const followerCount = readCount(value['follower_count']) ?? readCount(value['followers_count']);
  const followingCount = readCount(value['following_count']);
  const verifiedIdentity = isRecord(value['verified_identity'])
    ? value['verified_identity']
    : undefined;
  let isVerified: boolean | undefined;
  if (typeof value['is_verified'] === 'boolean') {
    isVerified = value['is_verified'];
  } else if (typeof value['verified'] === 'boolean') {
    isVerified = value['verified'];
  } else if (typeof verifiedIdentity?.['verified'] === 'boolean') {
    isVerified = verifiedIdentity['verified'];
  }

  return {
    externalId,
    ...(handle === undefined ? {} : { handle }),
    ...(displayName === undefined ? {} : { displayName }),
    ...(avatarUrl === undefined ? {} : { avatarUrl }),
    ...(bio === undefined ? {} : { bio }),
    ...(followerCount === undefined ? {} : { followerCount }),
    ...(followingCount === undefined ? {} : { followingCount }),
    ...(isVerified === undefined ? {} : { isVerified }),
  };
}

/** Reads a numeric or textual price value without coercing it. */
function readPrice(value: unknown): string | number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  return readText(value, 100);
}

/**
 * Maps the counters the captured responses expose:
 * - `reaction_counts["1"]` is the like/reaction bucket (search fixture);
 * - `favorite_user_count` is the same like counter only when
 *   `reaction_counts` is absent;
 * - `aggregated_pin_data.comment_count` and
 *   `aggregated_pin_data.aggregated_stats.saves` are detail counters.
 */
function readMetrics(pin: Record<string, unknown>): SocialEngagement | undefined {
  const reactionCounts = pin['reaction_counts'];
  let likeCount: number | undefined;
  if (reactionCounts === undefined) {
    likeCount = readCount(pin['favorite_user_count']);
  } else if (typeof reactionCounts === 'number') {
    likeCount = readCount(reactionCounts);
  } else if (isRecord(reactionCounts)) {
    likeCount = readCount(reactionCounts['1']);
  }

  const aggregated = pin['aggregated_pin_data'];
  const aggregatedRecord = isRecord(aggregated) ? aggregated : undefined;
  const commentCount =
    aggregatedRecord === undefined ? undefined : readCount(aggregatedRecord['comment_count']);
  const stats = aggregatedRecord?.['aggregated_stats'];
  const saveCount = isRecord(stats) ? readCount(stats['saves']) : undefined;

  if (likeCount === undefined && commentCount === undefined && saveCount === undefined) {
    return undefined;
  }

  return {
    ...(likeCount === undefined ? {} : { likeCount }),
    ...(commentCount === undefined ? {} : { commentCount }),
    ...(saveCount === undefined ? {} : { saveCount }),
  };
}

/** Comment likes use the same `reaction_counts["1"]` bucket as pins. */
function readCommentMetrics(comment: Record<string, unknown>): SocialEngagement | undefined {
  const reactionCounts = comment['reaction_counts'];
  if (!isRecord(reactionCounts)) {
    return undefined;
  }

  const likeCount = readCount(reactionCounts['1']);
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

/** Detail board fields that are useful evidence; unknown values stay absent. */
function readBoard(value: unknown): JsonObject | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const board: JsonObject = {};
  const id = readId(value['id']);
  if (id !== undefined) {
    board['id'] = id;
  }
  const name = readText(value['name'], 500);
  if (name !== undefined) {
    board['name'] = name;
  }
  const type = readText(value['type'], 200);
  if (type !== undefined) {
    board['type'] = type;
  }
  const url = readHttpUrl(value['url']);
  if (url !== undefined) {
    board['url'] = url;
  }

  return Object.keys(board).length === 0 ? undefined : board;
}

function readOffers(value: unknown): JsonObject[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }

  const offers: JsonObject[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) {
      continue;
    }
    const offer: JsonObject = {};
    const id = readId(entry['id']);
    if (id !== undefined) {
      offer['id'] = id;
    }
    const name = readText(entry['name'], 500);
    if (name !== undefined) {
      offer['name'] = name;
    }
    const type = readText(entry['type'], 200);
    if (type !== undefined) {
      offer['type'] = type;
    }
    const price = readPrice(entry['price_value']);
    if (price !== undefined) {
      offer['priceValue'] = price;
    }
    const currency = readText(entry['price_currency'], 100);
    if (currency !== undefined) {
      offer['priceCurrency'] = currency;
    }
    if (Object.keys(offer).length > 0) {
      offers.push(offer);
    }
  }

  return offers;
}

function readProducts(value: unknown): JsonObject[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }

  const products: JsonObject[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) {
      continue;
    }
    const product: JsonObject = {};
    const id = readId(entry['id']);
    if (id !== undefined) {
      product['id'] = id;
    }
    const itemId = readId(entry['item_id']);
    if (itemId !== undefined) {
      product['itemId'] = itemId;
    }
    const name = readText(entry['name'], 500);
    if (name !== undefined) {
      product['name'] = name;
    }
    const type = readText(entry['type'], 200);
    if (type !== undefined) {
      product['type'] = type;
    }
    const purchaseUrl = readHttpUrl(entry['purchase_url']);
    if (purchaseUrl !== undefined) {
      product['purchaseUrl'] = purchaseUrl;
    }
    const offers = readOffers(entry['offers']);
    if (offers !== undefined) {
      product['offers'] = offers;
    }
    if (Object.keys(product).length > 0) {
      products.push(product);
    }
  }

  return products;
}

function readAggregateRating(value: unknown): JsonObject | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const rating: JsonObject = {};
  const id = readId(value['id']);
  if (id !== undefined) {
    rating['id'] = id;
  }
  const name = readText(value['name'], 500);
  if (name !== undefined) {
    rating['name'] = name;
  }
  const type = readText(value['type'], 200);
  if (type !== undefined) {
    rating['type'] = type;
  }

  return Object.keys(rating).length === 0 ? undefined : rating;
}

/**
 * Maps the named `rich_metadata` fields. Products are embedded here as
 * attributes; they are never emitted as separate capture records.
 */
function readRichMetadata(value: unknown): JsonObject | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const metadata: JsonObject = {};
  const siteName = readText(value['site_name'], 500);
  if (siteName !== undefined) {
    metadata['siteName'] = siteName;
  }
  const description = readText(value['description'], 20_000);
  if (description !== undefined) {
    metadata['description'] = description;
  }
  const products = readProducts(value['products']);
  if (products !== undefined) {
    metadata['products'] = products;
  }
  const aggregateRating = readAggregateRating(value['aggregate_rating']);
  if (aggregateRating !== undefined) {
    metadata['aggregateRating'] = aggregateRating;
  }

  return Object.keys(metadata).length === 0 ? undefined : metadata;
}

/** Keeps only the platform attributes this adapter can read directly. */
function readAttributes(pin: Record<string, unknown>, context: PinContext): JsonObject | undefined {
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
    // Search pins only carry an id in the proven fixture; the detail response
    // adds the board name/type, which is kept as the richer board attribute.
    if (context === 'detail') {
      const detailBoard = readBoard(board);
      if (detailBoard !== undefined) {
        attributes['board'] = detailBoard;
      }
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

  const price = readPrice(pin['price_value']);
  if (price !== undefined) {
    attributes['price'] = price;
  }
  const currency = readText(pin['price_currency'], 100);
  if (currency !== undefined) {
    attributes['currency'] = currency;
  }

  const richMetadata = readRichMetadata(pin['rich_metadata']);
  if (richMetadata !== undefined) {
    attributes['richMetadata'] = richMetadata;
  }

  return Object.keys(attributes).length === 0 ? undefined : attributes;
}

/**
 * Reads the captured response's pin container.
 *
 * Search keeps its `results[]` array. Detail is either one pin object under
 * `data` or, for a controller-supplied embedded snapshot, a `pins[]` array.
 * `id` or `node_id` identifies the single-pin shape; a container that has
 * neither marker is unknown instead of guessed.
 *
 * `readEmbeddedSnapshot` returns `{ pins: [pin] }` at the top level, which is
 * accepted only for an embedded source. A network body must still use the
 * captured `resource_response` envelope.
 */
function readPinTarget(body: unknown, allowTopLevelPins: boolean): PinTarget | undefined {
  if (!isRecord(body)) {
    return undefined;
  }

  const response = body['resource_response'];
  if (isRecord(response)) {
    const data = response['data'];
    if (isRecord(data)) {
      const results = data['results'];
      if (Array.isArray(results)) {
        return { context: 'search', values: results };
      }

      const pins = data['pins'];
      if (Array.isArray(pins)) {
        return { context: 'detail', values: pins };
      }

      if (readId(data['id']) !== undefined || readId(data['node_id']) !== undefined) {
        return { context: 'detail', values: [data] };
      }
    }
  }

  if (allowTopLevelPins) {
    const pins = body['pins'];
    if (Array.isArray(pins)) {
      return { context: 'detail', values: pins };
    }
  }

  return undefined;
}

function normalizePin(
  value: unknown,
  index: number,
  input: SocialNormalizeInput,
  warnings: string[],
  context: PinContext,
): SocialCaptureRecord | undefined {
  const label = context === 'search' ? 'search result' : 'pin detail';
  if (!isRecord(value)) {
    warn(warnings, `Pinterest ${label} ${index} is not an object; skipped it.`);
    return undefined;
  }

  const externalId = readId(value['id']);
  if (externalId === undefined || UNSAFE_ID.test(externalId)) {
    warn(warnings, `Pinterest ${label} ${index} has no usable pin id; skipped it.`);
    return undefined;
  }

  const title = readText(value['title'], 500);
  const text = readText(value['description'], 20_000);
  const author = readAuthor(value['pinner']);
  const publishedAt = readPublishedAt(value['created_at']);
  const metrics = readMetrics(value);
  const media = readMedia(value['images']);
  const productLinks = readProductLinks(value);
  const attributes = readAttributes(value, context);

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
    warn(
      warnings,
      `Dropped an invalid Pinterest pin "${externalId}": ${issueSummary(parsed.error.issues)}.`,
    );
    return undefined;
  }

  return parsed.data;
}

/** Accepts the captured `data[]` array or an object map of comments. */
function readCommentsData(body: unknown): unknown[] | undefined {
  if (!isRecord(body)) {
    return undefined;
  }

  const response = body['resource_response'];
  if (!isRecord(response)) {
    return undefined;
  }

  const data = response['data'];
  if (Array.isArray(data)) {
    return data;
  }
  if (isRecord(data)) {
    return Object.values(data);
  }
  return undefined;
}

function normalizeComment(
  value: unknown,
  index: number,
  postExternalId: string,
  input: SocialNormalizeInput,
  warnings: string[],
): SocialCaptureComment | undefined {
  if (!isRecord(value)) {
    warn(warnings, `Pinterest comment ${index} is not an object; skipped it.`);
    return undefined;
  }

  const externalId = readId(value['id']) ?? readId(value['node_id']);
  if (
    externalId === undefined ||
    externalId.length > MAX_IDENTIFIER_LENGTH ||
    UNSAFE_ID.test(externalId)
  ) {
    warn(warnings, `Pinterest comment ${index} has no usable comment id; skipped it.`);
    return undefined;
  }

  const text = readText(value['text'], 20_000);
  if (text === undefined) {
    warn(warnings, `Pinterest comment ${externalId} has no usable text; skipped it.`);
    return undefined;
  }

  const author = readAuthor(value['user']);
  const publishedAt = readPublishedAt(value['created_at']);
  const metrics = readCommentMetrics(value);

  const comment: SocialCaptureComment = {
    schemaVersion: 1,
    captureId: newId(),
    platform: 'pinterest',
    postExternalId,
    externalId,
    text,
    ...(author === undefined ? {} : { author }),
    ...(metrics === undefined ? {} : { metrics }),
    ...(publishedAt === undefined ? {} : { publishedAt }),
    provenance: {
      accessMethod: 'user-assisted',
      provider: 'chrome-extension',
      sourceUrl: input.pageUrl.href,
      ...(input.authState === undefined ? {} : { authState: input.authState }),
      capturedAt: input.capturedAt,
    },
  };

  const parsed = SocialCaptureCommentSchema.safeParse(comment);
  if (!parsed.success) {
    warn(
      warnings,
      `Dropped an invalid Pinterest comment "${externalId}": ${issueSummary(parsed.error.issues)}.`,
    );
    return undefined;
  }

  return parsed.data;
}

/**
 * Normalizes the captured top-level comments.
 *
 * The response carries no pin id, so the page URL is the only source. Without
 * a safe parent id the adapter returns a warning and no comments: attaching
 * them to a guessed post would fabricate a relationship.
 */
function normalizeComments(input: SocialNormalizeInput): SocialNormalizationResult {
  const postExternalId = readPagePinId(input.pageUrl);
  if (postExternalId === undefined) {
    return {
      posts: [],
      comments: [],
      warnings: [
        'Pinterest comments response cannot be attached to a post: the page URL has no safe /pin/<id>/ path.',
      ],
    };
  }

  const values = readCommentsData(input.body);
  if (values === undefined) {
    return {
      posts: [],
      comments: [],
      warnings: [
        'Pinterest comments response has no resource_response.data array or object map; the response shape is unknown.',
      ],
    };
  }

  const warnings: string[] = [];
  const comments: SocialCaptureComment[] = [];
  for (const [index, value] of values.entries()) {
    const comment = normalizeComment(value, index, postExternalId, input, warnings);
    if (comment !== undefined) {
      comments.push(comment);
    }
  }

  return { posts: [], comments, warnings };
}

/** Creates the Pinterest adapter backed by the captured search, detail and comment fixtures. */
export function createPinterestAdapter(): SocialPlatformAdapter {
  return {
    platform: 'pinterest',
    version: '3',
    capabilities: { search: true, detail: true, comments: true },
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
      return (
        url.protocol === 'https:' &&
        isPinterestHost(url.hostname) &&
        CAPTURED_RESPONSE_PATH.test(url.pathname)
      );
    },
    normalize(input: SocialNormalizeInput): SocialNormalizationResult {
      if (COMMENTS_RESPONSE_PATH.test(input.url.pathname)) {
        try {
          return normalizeComments(input);
        } catch {
          // Untrusted bodies must never take down normalization.
          return {
            posts: [],
            comments: [],
            warnings: ['Pinterest comments response could not be normalized; skipped it.'],
          };
        }
      }

      const target = readPinTarget(input.body, input.source === 'embedded');
      if (target === undefined) {
        return {
          posts: [],
          comments: [],
          warnings: [
            'Pinterest response has no resource_response.data.results array, no single pin detail object (id/node_id), and no resource_response.data.pins array; the response shape is unknown.',
          ],
        };
      }

      const warnings: string[] = [];
      const posts: SocialCaptureRecord[] = [];

      for (const [index, value] of target.values.entries()) {
        const record = normalizePin(value, index, input, warnings, target.context);
        if (record !== undefined) {
          posts.push(record);
        }
      }

      // A PinResource detail call can target a related pin, and the embedded
      // Redux state can contain more than one pin. Only the pin named by the
      // current /pin/<id>/ page is the focal post; a mismatch must emit no post
      // instead of enriching the wrong entity.
      const focalPinId = target.context === 'detail' ? readPagePinId(input.pageUrl) : undefined;
      if (focalPinId !== undefined && posts.length > 0) {
        const focalPosts = posts.filter((post) => post.externalId === focalPinId);
        if (focalPosts.length === 0) {
          return {
            posts: [],
            comments: [],
            warnings: [
              `Pinterest detail response does not match the focal pin "${focalPinId}" in the page URL; skipped it.`,
            ],
          };
        }
        return { posts: focalPosts, comments: [], warnings };
      }

      return { posts, comments: [], warnings };
    },
  };
}
