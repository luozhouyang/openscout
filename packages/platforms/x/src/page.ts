import {
  SocialCaptureCommentSchema,
  SocialCaptureRecordSchema,
  type SocialCaptureAuthor,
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
 * X (Twitter) adapter backed by real, sanitized GraphQL responses.
 *
 * Search replays a committed `SearchTimeline` body, detail replays
 * `TweetResultByRestId`, and comments replays `TweetDetail`. Only the field
 * paths present in those captures are mapped: missing fields stay absent, a
 * response that does not carry the operation's envelope yields a warning, and
 * an invalid row is dropped instead of reaching the capture pipeline.
 */

/** Version of the mapping rules; bumped when a field path changes. */
const ADAPTER_VERSION = '2';

/** Canonical web origin used for derived post URLs. */
const X_WEB_ORIGIN = 'https://x.com';

/**
 * GraphQL operation path with its rotating operation id segment.
 *
 * The id is an opaque hash, not always hexadecimal: it may contain case and
 * underscores. The operation name is the stable part and is the only thing
 * the adapter branches on.
 */
const GRAPHQL_OPERATION_PATH =
  /^\/i\/api\/graphql\/[A-Za-z0-9_-]+\/(SearchTimeline|TweetDetail|TweetResultByRestId)\/?$/u;

/** Path segment of a status page, used to scope a TweetDetail conversation. */
const STATUS_PAGE_PATH = /(?:^|\/)status\/([^/?#]+)/u;

/** Product-link cap from `SocialCaptureRecordSchema`. */
const MAX_PRODUCT_LINKS = 20;

/** Media cap from `SocialCaptureRecordSchema`. */
const MAX_MEDIA = 20;

/** Warning cap from `SocialCaptureBatchPayloadSchema`. */
const MAX_WARNINGS = 50;

/** Warning length cap from `SocialCaptureBatchPayloadSchema`. */
const MAX_WARNING_LENGTH = 500;

/** Trailing punctuation that a link's surrounding text might add. */
const TRAILING_URL_PUNCTUATION = /[),.;!?\]}]+$/u;

type JsonRecord = Record<string, unknown>;

type XOperation = 'search' | 'detail' | 'comments';

interface PostMappingOptions {
  /** Prefer the long-form `note_tweet` text over `legacy.full_text`. */
  preferNoteText: boolean;
  /** Map `legacy.bookmark_count` to `metrics.saveCount`. */
  includeBookmarkCount: boolean;
  /** Detect videos and fall back to `entities.media` for detail/comments. */
  includeVideoMedia: boolean;
}

/** Search maps the lighter field set; detail/comments add bookmarks and video media. */
const SEARCH_POST_OPTIONS: PostMappingOptions = {
  preferNoteText: false,
  includeBookmarkCount: false,
  includeVideoMedia: false,
};

const ENRICHED_POST_OPTIONS: PostMappingOptions = {
  preferNoteText: true,
  includeBookmarkCount: true,
  includeVideoMedia: true,
};

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

/** Parses a counter, accepting the numeric strings X returns for view counts. */
function count(value: unknown): number | undefined {
  let numeric: number;

  if (typeof value === 'number') {
    numeric = value;
  } else if (typeof value === 'string' && value.trim().length > 0) {
    numeric = Number(value);
  } else {
    return undefined;
  }

  return Number.isInteger(numeric) && numeric >= 0 ? numeric : undefined;
}

/** Parses X's `created_at` into an ISO timestamp only when it is valid. */
function publishedAt(value: unknown): string | undefined {
  const raw = nonEmptyString(value);
  if (raw === undefined) {
    return undefined;
  }

  const timestamp = Date.parse(raw);
  if (!Number.isFinite(timestamp)) {
    return undefined;
  }

  return new Date(timestamp).toISOString();
}

/** Adds a warning, keeping the count and each message within the wire caps. */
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

function operationForPath(pathname: string): XOperation | undefined {
  const match = GRAPHQL_OPERATION_PATH.exec(pathname);
  if (match === null) {
    return undefined;
  }

  switch (match[1]) {
    case 'SearchTimeline':
      return 'search';
    case 'TweetDetail':
      return 'comments';
    case 'TweetResultByRestId':
      return 'detail';
    default:
      return undefined;
  }
}

/** Reads the tweet id from a status page URL, when the page has one. */
function statusIdFor(pageUrl: URL): string | undefined {
  const match = STATUS_PAGE_PATH.exec(pageUrl.pathname);
  const raw = match?.[1];
  if (raw === undefined) {
    return undefined;
  }

  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function tweetIdFor(tweet: unknown): string | undefined {
  return (
    nonEmptyString(readPath(tweet, ['rest_id'])) ??
    nonEmptyString(readPath(tweet, ['legacy', 'id_str']))
  );
}

function conversationIdFor(tweet: unknown): string | undefined {
  return nonEmptyString(readPath(tweet, ['legacy', 'conversation_id_str']));
}

/**
 * Unwraps `TweetWithVisibilityResults`, whose `result` carries the tweet
 * under `tweet`; a plain tweet result is returned unchanged.
 */
function unwrapTweetResult(value: unknown): JsonRecord | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const nested = value['tweet'];
  return isRecord(nested) ? nested : value;
}

function textFor(tweet: JsonRecord, preferNoteText: boolean): string | undefined {
  const noteText = nonEmptyString(
    readPath(tweet, ['note_tweet', 'note_tweet_results', 'result', 'text']),
  );
  const fullText = nonEmptyString(readPath(tweet, ['legacy', 'full_text']));

  return preferNoteText ? (noteText ?? fullText) : (fullText ?? noteText);
}

function metricsFor(
  tweet: JsonRecord,
  includeBookmarkCount: boolean,
): SocialEngagement | undefined {
  const legacy = readPath(tweet, ['legacy']);
  const metrics: SocialEngagement = {};

  const likeCount = count(readPath(legacy, ['favorite_count']));
  if (likeCount !== undefined) {
    metrics.likeCount = likeCount;
  }

  const repostCount = count(readPath(legacy, ['retweet_count']));
  if (repostCount !== undefined) {
    metrics.repostCount = repostCount;
  }

  const commentCount = count(readPath(legacy, ['reply_count']));
  if (commentCount !== undefined) {
    metrics.commentCount = commentCount;
  }

  const quoteCount = count(readPath(legacy, ['quote_count']));
  if (quoteCount !== undefined) {
    metrics.quoteCount = quoteCount;
  }

  if (includeBookmarkCount) {
    const saveCount = count(readPath(legacy, ['bookmark_count']));
    if (saveCount !== undefined) {
      metrics.saveCount = saveCount;
    }
  }

  const viewCount = count(readPath(tweet, ['views', 'count']));
  if (viewCount !== undefined) {
    metrics.viewCount = viewCount;
  }

  return Object.keys(metrics).length === 0 ? undefined : metrics;
}

function screenNameFor(tweet: JsonRecord): string | undefined {
  return (
    nonEmptyString(readPath(tweet, ['core', 'user_results', 'result', 'legacy', 'screen_name'])) ??
    nonEmptyString(readPath(tweet, ['core', 'user_results', 'result', 'core', 'screen_name'])) ??
    nonEmptyString(readPath(tweet, ['core', 'user_results', 'result', 'screen_name']))
  );
}

function authorFor(tweet: JsonRecord): SocialCaptureAuthor | undefined {
  const user = readPath(tweet, ['core', 'user_results', 'result']);
  const externalId =
    nonEmptyString(readPath(user, ['rest_id'])) ??
    nonEmptyString(readPath(tweet, ['legacy', 'user_id_str']));

  if (externalId === undefined) {
    return undefined;
  }

  const handle = screenNameFor(tweet);
  const displayName =
    nonEmptyString(readPath(user, ['legacy', 'name'])) ??
    nonEmptyString(readPath(user, ['core', 'name'])) ??
    nonEmptyString(readPath(user, ['name']));

  const author: SocialCaptureAuthor = {
    externalId,
    ...(handle === undefined ? {} : { handle }),
    ...(displayName === undefined ? {} : { displayName }),
  };

  const avatarUrl =
    absoluteHttpUrl(readPath(user, ['avatar', 'image_url'])) ??
    absoluteHttpUrl(readPath(user, ['legacy', 'profile_image_url_https']));
  if (avatarUrl !== undefined) {
    author.avatarUrl = avatarUrl;
  }

  const bio =
    nonEmptyString(readPath(user, ['profile_bio', 'description'])) ??
    nonEmptyString(readPath(user, ['legacy', 'description']));
  if (bio !== undefined) {
    author.bio = bio.slice(0, 2_000);
  }

  const followerCount =
    count(readPath(user, ['relationship_counts', 'followers'])) ??
    count(readPath(user, ['legacy', 'followers_count']));
  if (followerCount !== undefined) {
    author.followerCount = followerCount;
  }

  const followingCount =
    count(readPath(user, ['relationship_counts', 'following'])) ??
    count(readPath(user, ['legacy', 'friends_count']));
  if (followingCount !== undefined) {
    author.followingCount = followingCount;
  }

  const postCount =
    count(readPath(user, ['tweet_counts', 'tweets'])) ??
    count(readPath(user, ['legacy', 'statuses_count']));
  if (postCount !== undefined) {
    author.postCount = postCount;
  }

  const verification = readPath(user, ['verification', 'verified']);
  const blueVerified = readPath(user, ['is_blue_verified']);
  let isVerified: boolean | undefined;
  if (typeof verification === 'boolean') {
    isVerified = verification;
  } else if (typeof blueVerified === 'boolean') {
    isVerified = blueVerified;
  }
  if (isVerified !== undefined) {
    author.isVerified = isVerified;
  }

  const joinedAt =
    publishedAt(readPath(user, ['core', 'created_at'])) ??
    publishedAt(readPath(user, ['legacy', 'created_at']));
  if (joinedAt !== undefined) {
    author.joinedAt = joinedAt;
  }

  return author;
}

function absoluteHttpUrl(value: unknown): string | undefined {
  const candidate = nonEmptyString(value);
  if (candidate === undefined) {
    return undefined;
  }

  const cleaned = candidate.trim().replace(TRAILING_URL_PUNCTUATION, '');
  try {
    const url = new URL(cleaned);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function addLink(links: string[], seen: Set<string>, candidate: string): void {
  if (links.length >= MAX_PRODUCT_LINKS) {
    return;
  }

  const normalized = absoluteHttpUrl(candidate);
  if (normalized === undefined || seen.has(normalized)) {
    return;
  }

  seen.add(normalized);
  links.push(normalized);
}

function addEntityLinks(entities: unknown, links: string[], seen: Set<string>): void {
  const urls = readPath(entities, ['urls']);
  if (!Array.isArray(urls)) {
    return;
  }

  for (const item of urls) {
    if (typeof item === 'string') {
      addLink(links, seen, item);
      continue;
    }

    if (!isRecord(item)) {
      continue;
    }

    // Each entity contributes exactly one link: the expanded target when it is
    // absolute, otherwise the t.co `url`. Never both, or the cap would count
    // the same link twice.
    const preferred = absoluteHttpUrl(item['expanded_url']) ?? absoluteHttpUrl(item['url']);
    if (preferred !== undefined) {
      addLink(links, seen, preferred);
    }
  }
}

function productLinksFor(tweet: JsonRecord): string[] | undefined {
  const links: string[] = [];
  const seen = new Set<string>();

  addEntityLinks(readPath(tweet, ['legacy', 'entities']), links, seen);
  addEntityLinks(
    readPath(tweet, ['note_tweet', 'note_tweet_results', 'result', 'entity_set']),
    links,
    seen,
  );

  return links.length === 0 ? undefined : links;
}

/**
 * Picks the playable rendition of a video.
 *
 * A `media_url_https` video is only the poster frame, so variants are used
 * when X exposes them. MP4 is preferred over a streaming manifest and, within
 * the same kind, the highest bitrate wins. A sanitized fixture masks
 * `content_type`, which leaves the bitrate as the stable discriminator.
 */
function preferredVideoUrl(videoInfo: JsonRecord): string | undefined {
  const variants = videoInfo['variants'];
  if (!Array.isArray(variants)) {
    return undefined;
  }

  let best: { url: string; score: number } | undefined;

  for (const variant of variants) {
    if (!isRecord(variant)) {
      continue;
    }

    const url = absoluteHttpUrl(variant['url']);
    if (url === undefined) {
      continue;
    }

    const contentType = nonEmptyString(variant['content_type'])?.toLowerCase();
    const playable =
      contentType === undefined || contentType === 'video/mp4' || contentType === 'video/webm';
    const score = (playable ? 1_000_000_000 : 0) + (count(variant['bitrate']) ?? 0);

    if (best === undefined || score > best.score) {
      best = { url, score };
    }
  }

  return best?.url;
}

function mediaFor(tweet: JsonRecord, includeVideoMedia: boolean): SocialCaptureMedia[] | undefined {
  const extended = readPath(tweet, ['legacy', 'extended_entities', 'media']);
  const rawMedia =
    includeVideoMedia && !Array.isArray(extended)
      ? readPath(tweet, ['legacy', 'entities', 'media'])
      : extended;

  if (!Array.isArray(rawMedia)) {
    return undefined;
  }

  const media: SocialCaptureMedia[] = [];
  const seen = new Set<string>();

  for (const item of rawMedia) {
    if (!isRecord(item)) {
      continue;
    }

    // The sanitizer masks `type`, so `video_info` is the stable signal for
    // a video. Photos expose `media_url_https`; `media_url` is the fallback.
    const videoInfo = item['video_info'];
    const isVideo = includeVideoMedia && isRecord(videoInfo);
    const videoUrl = isVideo ? preferredVideoUrl(videoInfo) : undefined;
    const url =
      videoUrl ?? absoluteHttpUrl(item['media_url_https']) ?? absoluteHttpUrl(item['media_url']);
    if (url === undefined || seen.has(url)) {
      continue;
    }

    seen.add(url);
    media.push({ type: isVideo ? 'video' : 'image', url });
    if (media.length >= MAX_MEDIA) {
      break;
    }
  }

  return media.length === 0 ? undefined : media;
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

function provenanceFor(input: SocialNormalizeInput): SocialCaptureRecord['provenance'] {
  return {
    accessMethod: 'user-assisted',
    provider: 'chrome-extension',
    sourceUrl: input.pageUrl.href,
    ...(input.authState === undefined ? {} : { authState: input.authState }),
    capturedAt: input.capturedAt,
  };
}

function unknownShape(
  operation: 'SearchTimeline' | 'TweetDetail' | 'TweetResultByRestId',
  reason: string,
): SocialNormalizationResult {
  return {
    posts: [],
    comments: [],
    warnings: [`Unrecognized X ${operation} response: ${reason}.`],
  };
}

function toRecord(
  tweet: JsonRecord,
  input: SocialNormalizeInput,
  options: PostMappingOptions,
): SocialCaptureRecord | undefined {
  const externalId = tweetIdFor(tweet);

  if (externalId === undefined) {
    return undefined;
  }

  const screenName = screenNameFor(tweet);
  const url =
    screenName === undefined
      ? `${X_WEB_ORIGIN}/i/status/${externalId}`
      : `${X_WEB_ORIGIN}/${screenName}/status/${externalId}`;

  const text = textFor(tweet, options.preferNoteText);
  const language = nonEmptyString(readPath(tweet, ['legacy', 'lang']));
  const createdAt = publishedAt(readPath(tweet, ['legacy', 'created_at']));
  const author = authorFor(tweet);
  const metrics = metricsFor(tweet, options.includeBookmarkCount);
  const productLinks = productLinksFor(tweet);
  const media = mediaFor(tweet, options.includeVideoMedia);

  return {
    schemaVersion: 1,
    captureId: `x:${externalId}`,
    platform: 'x',
    externalId,
    kind: 'post',
    url,
    ...(text === undefined ? {} : { text }),
    ...(language === undefined ? {} : { language }),
    ...(author === undefined ? {} : { author }),
    ...(createdAt === undefined ? {} : { publishedAt: createdAt }),
    ...(metrics === undefined ? {} : { metrics }),
    ...(media === undefined ? {} : { media }),
    ...(productLinks === undefined ? {} : { productLinks }),
    provenance: provenanceFor(input),
  };
}

function validateRecord(
  candidate: SocialCaptureRecord,
  warnings: string[],
): SocialCaptureRecord | undefined {
  const parsed = SocialCaptureRecordSchema.safeParse(candidate);
  if (!parsed.success) {
    warn(
      warnings,
      `Dropped an invalid X post "${candidate.externalId}": ${issueSummary(parsed.error.issues)}.`,
    );
    return undefined;
  }

  return parsed.data;
}

function toComment(
  tweet: JsonRecord,
  focalExternalId: string,
  postExternalId: string,
  input: SocialNormalizeInput,
  warnings: string[],
): SocialCaptureComment | undefined {
  const externalId = tweetIdFor(tweet);
  if (externalId === undefined) {
    warn(warnings, 'Skipped an X TweetDetail reply without a tweet id.');
    return undefined;
  }

  const text = textFor(tweet, true);
  if (text === undefined) {
    warn(warnings, `Skipped X reply "${externalId}" because it has no text.`);
    return undefined;
  }

  const replyTo = nonEmptyString(readPath(tweet, ['legacy', 'in_reply_to_status_id_str']));
  const parentExternalId =
    replyTo !== undefined && replyTo !== focalExternalId ? replyTo : undefined;
  const language = nonEmptyString(readPath(tweet, ['legacy', 'lang']));
  const author = authorFor(tweet);
  const metrics = metricsFor(tweet, true);
  const createdAt = publishedAt(readPath(tweet, ['legacy', 'created_at']));

  const candidate: SocialCaptureComment = {
    schemaVersion: 1,
    captureId: `x:${externalId}`,
    platform: 'x',
    postExternalId,
    externalId,
    ...(parentExternalId === undefined ? {} : { parentExternalId }),
    text,
    ...(language === undefined ? {} : { language }),
    ...(author === undefined ? {} : { author }),
    ...(metrics === undefined ? {} : { metrics }),
    ...(createdAt === undefined ? {} : { publishedAt: createdAt }),
    provenance: provenanceFor(input),
  };

  const parsed = SocialCaptureCommentSchema.safeParse(candidate);
  if (!parsed.success) {
    warn(
      warnings,
      `Dropped an invalid X comment "${externalId}": ${issueSummary(parsed.error.issues)}.`,
    );
    return undefined;
  }

  return parsed.data;
}

/**
 * Flattens every tweet result in a TweetDetail body.
 *
 * The focal tweet is a direct `entry.content.itemContent` result while the
 * replies are module entries under `entry.content.items[].item.itemContent`.
 * `TweetWithVisibilityResults` wraps either shape in `tweet`.
 */
function conversationTweets(instructions: readonly unknown[]): JsonRecord[] {
  const tweets: JsonRecord[] = [];
  const seen = new Set<string>();

  function add(value: unknown): void {
    const tweet = unwrapTweetResult(value);
    if (tweet === undefined) {
      return;
    }

    const externalId = tweetIdFor(tweet);
    if (externalId === undefined || seen.has(externalId)) {
      return;
    }

    seen.add(externalId);
    tweets.push(tweet);
  }

  for (const instruction of instructions) {
    const entries = readPath(instruction, ['entries']);
    if (!Array.isArray(entries)) {
      continue;
    }

    for (const entry of entries) {
      const content = readPath(entry, ['content']);
      add(readPath(content, ['itemContent', 'tweet_results', 'result']));

      const items = readPath(content, ['items']);
      if (!Array.isArray(items)) {
        continue;
      }

      for (const item of items) {
        add(readPath(item, ['item', 'itemContent', 'tweet_results', 'result']));
      }
    }
  }

  return tweets;
}

function normalizeSearch(
  input: SocialNormalizeInput,
  warnings: string[],
): SocialNormalizationResult {
  const instructions = readPath(input.body, [
    'data',
    'search_by_raw_query',
    'search_timeline',
    'timeline',
    'instructions',
  ]);

  if (!Array.isArray(instructions)) {
    return unknownShape(
      'SearchTimeline',
      'missing data.search_by_raw_query.search_timeline.timeline.instructions',
    );
  }

  const posts: SocialCaptureRecord[] = [];

  for (const instruction of instructions) {
    const entries = readPath(instruction, ['entries']);
    if (!Array.isArray(entries)) {
      continue;
    }

    for (const entry of entries) {
      const tweet = readPath(entry, ['content', 'itemContent', 'tweet_results', 'result']);

      // Cursor and module entries have no tweet result and are expected
      // traffic, not an unknown shape.
      if (!isRecord(tweet)) {
        continue;
      }

      const candidate = toRecord(tweet, input, SEARCH_POST_OPTIONS);
      if (candidate === undefined) {
        continue;
      }

      const parsed = validateRecord(candidate, warnings);
      if (parsed !== undefined) {
        posts.push(parsed);
      }
    }
  }

  return { posts, comments: [], warnings };
}

function normalizeDetail(
  input: SocialNormalizeInput,
  warnings: string[],
): SocialNormalizationResult {
  const tweet = unwrapTweetResult(readPath(input.body, ['data', 'tweetResult', 'result']));

  if (tweet === undefined) {
    return unknownShape('TweetResultByRestId', 'missing data.tweetResult.result');
  }

  // A status page can receive a detail response for a quoted or embedded
  // tweet. Only the requested status may become the page's post.
  const pageStatusId = statusIdFor(input.pageUrl);
  if (pageStatusId !== undefined && tweetIdFor(tweet) !== pageStatusId) {
    warn(
      warnings,
      `X TweetResultByRestId result does not match page status "${pageStatusId}"; skipped it.`,
    );
    return { posts: [], comments: [], warnings };
  }

  const candidate = toRecord(tweet, input, ENRICHED_POST_OPTIONS);
  if (candidate === undefined) {
    return unknownShape('TweetResultByRestId', 'the tweet result has no usable id');
  }

  const post = validateRecord(candidate, warnings);
  return { posts: post === undefined ? [] : [post], comments: [], warnings };
}

function normalizeComments(
  input: SocialNormalizeInput,
  warnings: string[],
): SocialNormalizationResult {
  const instructions = readPath(input.body, [
    'data',
    'threaded_conversation_with_injections_v2',
    'instructions',
  ]);

  if (!Array.isArray(instructions)) {
    return unknownShape(
      'TweetDetail',
      'missing data.threaded_conversation_with_injections_v2.instructions',
    );
  }

  const tweets = conversationTweets(instructions);
  if (tweets.length === 0) {
    return unknownShape(
      'TweetDetail',
      'no tweet results under data.threaded_conversation_with_injections_v2.instructions',
    );
  }

  const pageStatusId = statusIdFor(input.pageUrl);
  const firstConversationId = conversationIdFor(tweets[0]);
  const conversationId = pageStatusId ?? firstConversationId ?? tweetIdFor(tweets[0]);

  if (conversationId === undefined) {
    return unknownShape('TweetDetail', 'the conversation has no tweet id');
  }

  // On a detail page a TweetDetail response can contain promoted or suggested
  // tweets. Only the page's own conversation is acceptable in that case.
  const isPageConversation = (tweet: JsonRecord): boolean =>
    conversationIdFor(tweet) === conversationId || tweetIdFor(tweet) === conversationId;

  // The page URL identifies the exact tweet the user opened. Prefer it over
  // the conversation root so a reply page captures that reply, not the root.
  const focal =
    (pageStatusId === undefined
      ? undefined
      : (tweets.find((tweet) => tweetIdFor(tweet) === pageStatusId) ??
        tweets.find(isPageConversation))) ?? tweets[0];
  if (focal === undefined) {
    return unknownShape('TweetDetail', 'missing a focal tweet');
  }

  const focalExternalId = tweetIdFor(focal);
  if (focalExternalId === undefined) {
    return unknownShape('TweetDetail', 'the focal tweet has no id');
  }

  if (pageStatusId !== undefined && !tweets.some(isPageConversation)) {
    warn(
      warnings,
      `X TweetDetail response is not the conversation for status "${pageStatusId}"; skipped it.`,
    );
    return { posts: [], comments: [], warnings };
  }

  // Comments belong to the tweet shown on the page. A reply page's
  // `conversation_id_str` points at the root; using it would attach the
  // replies to a post this capture never stored.
  const postExternalId = focalExternalId;
  const posts: SocialCaptureRecord[] = [];
  const comments: SocialCaptureComment[] = [];

  const candidate = toRecord(focal, input, ENRICHED_POST_OPTIONS);
  if (candidate === undefined) {
    warn(warnings, `Skipped the focal X tweet "${focalExternalId}" because its record is invalid.`);
  } else {
    const post = validateRecord(candidate, warnings);
    if (post !== undefined) {
      posts.push(post);
    }
  }

  // Replies are emitted from a reply tree anchored at the focal tweet. A
  // conversation-id match only counts when it equals the focal id, so a reply
  // page excludes the conversation root; unrelated promoted tweets never join.
  const candidates = tweets.filter((tweet) => {
    const externalId = tweetIdFor(tweet);
    return externalId !== undefined && externalId !== focalExternalId;
  });
  const includedIds = new Set<string>([focalExternalId]);

  // Walk the reply tree outward from the page's tweet. This includes direct
  // and nested replies and excludes unrelated promoted/suggested tweets even
  // when they share the conversation id.
  let changed = true;
  while (changed) {
    changed = false;
    for (const tweet of candidates) {
      const externalId = tweetIdFor(tweet);
      if (externalId === undefined || includedIds.has(externalId)) {
        continue;
      }

      const replyTo = nonEmptyString(readPath(tweet, ['legacy', 'in_reply_to_status_id_str']));
      const inConversation =
        conversationIdFor(tweet) === postExternalId ||
        (replyTo !== undefined && includedIds.has(replyTo));
      if (inConversation) {
        includedIds.add(externalId);
        changed = true;
      }
    }
  }

  for (const tweet of candidates) {
    const externalId = tweetIdFor(tweet);
    if (externalId === undefined || !includedIds.has(externalId)) {
      continue;
    }

    const comment = toComment(tweet, focalExternalId, postExternalId, input, warnings);
    if (comment !== undefined) {
      comments.push(comment);
    }
  }

  return { posts, comments, warnings };
}

function matchesXHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return (
    host === 'x.com' ||
    host.endsWith('.x.com') ||
    host === 'twitter.com' ||
    host.endsWith('.twitter.com')
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createXAdapter(): SocialPlatformAdapter {
  return {
    platform: 'x',
    version: ADAPTER_VERSION,
    capabilities: {
      search: true,
      detail: true,
      comments: true,
    },

    matchesPage(url: URL): SocialPageKind {
      if (!matchesXHost(url.hostname)) {
        return 'unknown';
      }
      if (/^\/search(?:\/|$)/u.test(url.pathname)) {
        return 'search';
      }
      if (url.pathname.includes('/status/')) {
        return 'detail';
      }
      return 'unknown';
    },

    buildSearchUrl(query: string): string | undefined {
      if (query.trim().length === 0) {
        return undefined;
      }
      return `${X_WEB_ORIGIN}/search?q=${encodeURIComponent(query)}&f=live`;
    },

    matchesResponse(url: URL): boolean {
      return (
        url.protocol === 'https:' &&
        matchesXHost(url.hostname) &&
        GRAPHQL_OPERATION_PATH.test(url.pathname)
      );
    },

    normalize(input: SocialNormalizeInput): SocialNormalizationResult {
      const warnings: string[] = [];

      try {
        if (!matchesXHost(input.url.hostname) || input.url.protocol !== 'https:') {
          warn(warnings, `Unrecognized X response host "${input.url.hostname}"; skipped it.`);
          return { posts: [], comments: [], warnings };
        }

        switch (operationForPath(input.url.pathname)) {
          case 'search':
            return normalizeSearch(input, warnings);
          case 'detail':
            return normalizeDetail(input, warnings);
          case 'comments':
            return normalizeComments(input, warnings);
          default:
            warn(
              warnings,
              'Unrecognized X response operation; expected SearchTimeline, TweetDetail or TweetResultByRestId.',
            );
            return { posts: [], comments: [], warnings };
        }
      } catch (error) {
        warn(warnings, `Failed to normalize the X response: ${errorMessage(error)}.`);
        return { posts: [], comments: [], warnings };
      }
    },
  };
}
