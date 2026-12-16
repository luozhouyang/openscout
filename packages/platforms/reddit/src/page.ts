import {
  SocialCaptureCommentSchema,
  SocialCaptureRecordSchema,
  type JsonObject,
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
 * Reddit search adapter backed by a real `text/vnd.reddit.partial+html`
 * response.
 *
 * Search renders SDUI cards (`div[data-testid="search-post-with-content-preview"]`),
 * not `<shreddit-post>`. Every field comes from an explicit structured
 * attribute or the card's `data-faceplate-tracking-context` JSON: the adapter
 * never infers an id, author, score or product link from visible text. A
 * subreddit-feed `<shreddit-post>` fallback covers the older attribute-rich
 * shape when no search card exists.
 *
 * Detail and comments are server-rendered into the page DOM, so they arrive as
 * a structured snapshot (`{ post, comments }`) produced by
 * `extractRedditDomSnapshot` rather than as a network response. In that shape
 * the supplied Reddit fullnames are the record external ids: `t3_...`/`t1_...`
 * in production and `reddit:post:...`/`reddit:comment:...` in sanitized
 * fixtures. Prefixes are stripped only when a bare id is needed for a URL path;
 * comment `parentId` values therefore compare directly with the post id.
 */

const ADAPTER_VERSION = '2';
const REDDIT_DOMAIN = 'reddit.com';
const REDDIT_WEB_ORIGIN = 'https://www.reddit.com';
const SEARCH_RESPONSE_PATH = /^\/svc\/shreddit\/search\/?$/;
const SEARCH_PAGE_PATH = /^\/search\/?$/;
const DETAIL_PAGE_PATH = /^\/r\/[^/]+\/comments\/[^/]+(?:\/.*)?$/;
const PAGE_POST_PATH = /^\/(?:r\/[^/]+\/comments|comments)\/([^/]+)(?:\/|$)/;
const TRACKING_ATTRIBUTE = 'data-faceplate-tracking-context';
const POST_ID_PREFIX = 't3_';
const COMMENT_ID_PREFIX = 't1_';
const SANITIZED_POST_ID_PREFIX = 'reddit:post:';
const SANITIZED_COMMENT_ID_PREFIX = 'reddit:comment:';
const DELETED_COMMENT_TEXT = new Set(['[deleted]', '[removed]']);

const MAX_TEXT_LENGTH = 20_000;
const MAX_TITLE_LENGTH = 500;
const MAX_HANDLE_LENGTH = 200;
const MAX_MEDIA = 20;

/** IDs become a path segment, so separators and whitespace are rejected. */
const UNSAFE_ID = /[\s/\\?#]/;

type JsonRecord = Record<string, unknown>;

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

function readId(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value)) {
    return String(value);
  }
  return readText(value, 200);
}

/** Reads an explicit integer counter; abbreviations such as `43K` stay absent. */
function readInteger(value: unknown, minimum?: number): number | undefined {
  let numeric: number;

  if (typeof value === 'number') {
    numeric = value;
  } else if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
    numeric = Number(value.trim());
  } else {
    return undefined;
  }

  if (!Number.isFinite(numeric) || !Number.isInteger(numeric)) {
    return undefined;
  }
  if (minimum !== undefined && numeric < minimum) {
    return undefined;
  }
  return numeric;
}

function readRatio(value: unknown): number | undefined {
  const numeric =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim().length > 0
        ? Number(value)
        : Number.NaN;
  return Number.isFinite(numeric) && numeric >= 0 && numeric <= 1 ? numeric : undefined;
}

function readHttpUrl(value: unknown): string | undefined {
  const raw = readText(value, 2_000);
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

/** Converts any parseable explicit timestamp to an ISO-8601 UTC string. */
function readPublishedAt(value: unknown): string | undefined {
  const raw = readText(value, 100);
  if (raw === undefined) {
    return undefined;
  }

  // `<shreddit-post created-timestamp>` uses `+0000` and microseconds.
  const normalized = raw.replace(/([+-]\d{2})(\d{2})$/, '$1:$2').replace(/(\.\d{3})\d+/, '$1');
  const timestamp = Date.parse(normalized);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : undefined;
}

function readBooleanAttribute(element: Element | undefined, name: string): boolean | undefined {
  if (element === undefined || !element.hasAttribute(name)) {
    return undefined;
  }
  return element.getAttribute(name)?.trim().toLowerCase() === 'false' ? false : true;
}

function isRedditHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return host === REDDIT_DOMAIN || host.endsWith(`.${REDDIT_DOMAIN}`);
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

function unknownShape(reason: string): SocialNormalizationResult {
  return {
    posts: [],
    comments: [],
    warnings: [`Unrecognized Reddit search response: ${reason}.`],
  };
}

/** Reads the HTML payload, accepting a raw string or a fixture wrapper. */
function readHtml(body: unknown): string | undefined {
  if (typeof body === 'string') {
    return body;
  }
  if (isRecord(body) && typeof body['body'] === 'string') {
    return body['body'];
  }
  return undefined;
}

function shredditPostFor(element: Element): Element | undefined {
  if (element.localName === 'shreddit-post') {
    return element;
  }
  return element.querySelector('shreddit-post') ?? undefined;
}

/**
 * Returns the first tracking context that carries an explicit post object.
 * Cards repeat the same JSON on several nested trackers; any of them is the
 * same structured source and no visible text is consulted.
 */
function trackingContext(element: Element): JsonRecord | undefined {
  const candidates: Element[] = [element, ...element.querySelectorAll(`[${TRACKING_ATTRIBUTE}]`)];

  for (const candidate of candidates) {
    const raw = candidate.getAttribute(TRACKING_ATTRIBUTE);
    if (raw === null || raw.length === 0) {
      continue;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    if (!isRecord(parsed)) {
      continue;
    }

    const post = parsed['post'];
    if (isRecord(post) && (typeof post['id'] === 'string' || typeof post['title'] === 'string')) {
      return parsed;
    }
  }

  return undefined;
}

function readExternalId(
  context: JsonRecord | undefined,
  shreddit: Element | undefined,
): string | undefined {
  const post = isRecord(context?.['post']) ? context['post'] : undefined;
  const trackingId = readId(post?.['id']);
  if (trackingId !== undefined) {
    return trackingId;
  }

  return readId(shreddit?.getAttribute('id')) ?? readId(shreddit?.getAttribute('post-id'));
}

function readTitle(
  context: JsonRecord | undefined,
  card: Element,
  shreddit: Element | undefined,
): string | undefined {
  const trackingTitle = readText(readPath(context, ['post', 'title']), MAX_TITLE_LENGTH);
  if (trackingTitle !== undefined) {
    return trackingTitle;
  }

  const titleAnchor = card.querySelector('a[data-testid="post-title"]');
  const ariaTitle = readText(titleAnchor?.getAttribute('aria-label'), MAX_TITLE_LENGTH);
  if (ariaTitle !== undefined) {
    return ariaTitle;
  }

  const titleText = card.querySelector('[data-testid="post-title-text"]');
  const anchorText = readText(titleText?.textContent, MAX_TITLE_LENGTH);
  if (anchorText !== undefined) {
    return anchorText;
  }

  const slotTitle = shreddit?.querySelector('a[slot="title"]');
  return (
    readText(shreddit?.getAttribute('post-title'), MAX_TITLE_LENGTH) ??
    readText(slotTitle?.textContent, MAX_TITLE_LENGTH)
  );
}

/** Reads an explicit permalink and normalizes it to the canonical web origin. */
function readPermalink(card: Element, shreddit: Element | undefined): string | undefined {
  const candidates: Array<string | null | undefined> = [
    card.querySelector('a[data-testid="post-title"]')?.getAttribute('href'),
    card.querySelector('a[data-testid="post-title-text"]')?.getAttribute('href'),
    card.querySelector('a[href*="/comments/"]')?.getAttribute('href'),
    shreddit?.getAttribute('permalink'),
  ];

  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || candidate.trim().length === 0) {
      continue;
    }

    try {
      const url = new URL(candidate, REDDIT_WEB_ORIGIN);
      if (isRedditHost(url.hostname) && /^\/r\/[^/]+\/comments\/[^/]+/.test(url.pathname)) {
        return `${REDDIT_WEB_ORIGIN}${url.pathname}`;
      }
    } catch {
      // A malformed href is not a usable permalink.
    }
  }

  return undefined;
}

/** Strips a post/comment prefix only when a bare id is needed for a URL path. */
function bareFullname(externalId: string, entity: 'post' | 'comment'): string {
  const sanitizedPrefix =
    entity === 'post' ? SANITIZED_POST_ID_PREFIX : SANITIZED_COMMENT_ID_PREFIX;
  if (externalId.startsWith(sanitizedPrefix)) {
    return externalId.slice(sanitizedPrefix.length);
  }

  const platformPrefix = entity === 'post' ? POST_ID_PREFIX : COMMENT_ID_PREFIX;
  return externalId.startsWith(platformPrefix)
    ? externalId.slice(platformPrefix.length)
    : externalId;
}

function postUrlFor(externalId: string): string {
  return `${REDDIT_WEB_ORIGIN}/comments/${encodeURIComponent(bareFullname(externalId, 'post'))}/`;
}

/**
 * Keeps the supplied fullname as the record external id (comments reference
 * that exact form) and only avoids a doubled prefix in the capture id.
 */
function captureIdFor(entity: 'post' | 'comment', externalId: string): string {
  const sanitizedPrefix =
    entity === 'post' ? SANITIZED_POST_ID_PREFIX : SANITIZED_COMMENT_ID_PREFIX;
  return externalId.startsWith(sanitizedPrefix) ? externalId : `reddit:${externalId}`;
}

function samePostExternalId(left: string, right: string): boolean {
  return left === right || bareFullname(left, 'post') === bareFullname(right, 'post');
}

/**
 * Reads the post id encoded in a Reddit page path. Both the subreddit form and
 * the canonical short form are accepted; undefined means the URL carries no
 * post id and the snapshot cannot be checked against it.
 */
function pagePostIdFor(pageUrl: URL): string | undefined {
  if (!isRedditHost(pageUrl.hostname)) {
    return undefined;
  }

  const match = PAGE_POST_PATH.exec(pageUrl.pathname);
  if (match === null || match[1] === undefined) {
    return undefined;
  }

  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

function readAuthor(
  context: JsonRecord | undefined,
  shreddit: Element | undefined,
): SocialCaptureAuthor | undefined {
  const profile = isRecord(context?.['profile']) ? context['profile'] : undefined;
  const trackingId = readId(profile?.['id']);
  const trackingHandle = readText(profile?.['name'], MAX_HANDLE_LENGTH);

  if (trackingId !== undefined || trackingHandle !== undefined) {
    return {
      externalId: trackingId ?? trackingHandle ?? '',
      ...(trackingHandle === undefined ? {} : { handle: trackingHandle }),
    };
  }

  const attributeHandle = readText(shreddit?.getAttribute('author'), MAX_HANDLE_LENGTH);
  const attributeId = readId(shreddit?.getAttribute('author-id'));
  if (attributeId === undefined && attributeHandle === undefined) {
    return undefined;
  }

  return {
    externalId: attributeId ?? attributeHandle ?? '',
    ...(attributeHandle === undefined ? {} : { handle: attributeHandle }),
  };
}

interface SubredditInfo {
  name?: string;
  id?: string;
  nsfw?: boolean;
  quarantined?: boolean;
}

function stripSubredditPrefix(value: string | undefined): string | undefined {
  return value?.startsWith('r/') ? value.slice(2) : value;
}

function readSubreddit(
  context: JsonRecord | undefined,
  shreddit: Element | undefined,
): SubredditInfo {
  const subreddit = isRecord(context?.['subreddit']) ? context['subreddit'] : undefined;
  const info: SubredditInfo = {};

  const name =
    readText(subreddit?.['name'], 200) ??
    stripSubredditPrefix(readText(shreddit?.getAttribute('subreddit-name'), 200)) ??
    stripSubredditPrefix(readText(shreddit?.getAttribute('subreddit-prefixed-name'), 200));
  if (name !== undefined) {
    info.name = name;
  }

  const id = readId(subreddit?.['id']) ?? readId(shreddit?.getAttribute('subreddit-id'));
  if (id !== undefined) {
    info.id = id;
  }

  if (typeof subreddit?.['nsfw'] === 'boolean') {
    info.nsfw = subreddit['nsfw'];
  }
  if (typeof subreddit?.['quarantined'] === 'boolean') {
    info.quarantined = subreddit['quarantined'];
  }

  return info;
}

function readPublishedTimestamp(card: Element, shreddit: Element | undefined): string | undefined {
  const timeago = card.querySelector('faceplate-timeago[ts]');
  const time = card.querySelector('time[datetime]');
  return readPublishedAt(
    timeago?.getAttribute('ts') ??
      time?.getAttribute('datetime') ??
      shreddit?.getAttribute('created-timestamp'),
  );
}

function readMetrics(card: Element, shreddit: Element | undefined): SocialEngagement | undefined {
  const metrics: SocialEngagement = {};
  const counterRow = card.querySelector('[data-testid="search-counter-row"]');

  if (counterRow !== null) {
    const numbers = [...counterRow.querySelectorAll('faceplate-number[number]')];

    for (const [index, element] of numbers.entries()) {
      const label = (element.closest('span')?.textContent ?? '').trim().toLowerCase();
      const raw = element.getAttribute('number');

      if (label.includes('vote')) {
        const score = readInteger(raw);
        if (score !== undefined) {
          metrics.score = score;
        }
      } else if (label.includes('comment')) {
        const commentCount = readInteger(raw, 0);
        if (commentCount !== undefined) {
          metrics.commentCount = commentCount;
        }
      } else if (index === 0) {
        const score = readInteger(raw);
        if (score !== undefined) {
          metrics.score = score;
        }
      } else if (index === 1) {
        const commentCount = readInteger(raw, 0);
        if (commentCount !== undefined) {
          metrics.commentCount = commentCount;
        }
      }
    }
  }

  if (metrics.score === undefined) {
    const score = readInteger(shreddit?.getAttribute('score'));
    if (score !== undefined) {
      metrics.score = score;
    }
  }
  if (metrics.commentCount === undefined) {
    const commentCount = readInteger(shreddit?.getAttribute('comment-count'), 0);
    if (commentCount !== undefined) {
      metrics.commentCount = commentCount;
    }
  }

  const upvoteRatio = readRatio(shreddit?.getAttribute('upvote-ratio'));
  if (upvoteRatio !== undefined) {
    metrics.upvoteRatio = upvoteRatio;
  }

  return Object.keys(metrics).length === 0 ? undefined : metrics;
}

function readMedia(card: Element, shreddit: Element | undefined): SocialCaptureMedia[] | undefined {
  const media: SocialCaptureMedia[] = [];
  const seen = new Set<string>();

  function add(element: Element | null | undefined, type: SocialCaptureMedia['type']): void {
    if (media.length >= MAX_MEDIA) {
      return;
    }
    const url = readHttpUrl(element?.getAttribute('src') ?? element?.getAttribute('poster'));
    if (url === undefined || seen.has(url)) {
      return;
    }
    seen.add(url);
    media.push({ type, url });
  }

  add(card.querySelector('[data-testid="search_post_thumbnail"]'), 'thumbnail');

  if (shreddit !== undefined) {
    add(shreddit.querySelector('img[data-post-media-primary]'), 'image');
    add(shreddit.querySelector('img.z-1.cursor-zoom-in'), 'image');
    add(shreddit.querySelector('shreddit-player[poster]'), 'image');
  }

  return media.length === 0 ? undefined : media;
}

function readAttributes(
  context: JsonRecord | undefined,
  shreddit: Element | undefined,
): JsonObject | undefined {
  const attributes: JsonObject = {};
  const subreddit = readSubreddit(context, shreddit);
  const post = isRecord(context?.['post']) ? context['post'] : undefined;

  if (subreddit.name !== undefined) {
    attributes['subreddit'] = subreddit.name;
  }
  if (subreddit.id !== undefined) {
    attributes['subredditId'] = subreddit.id;
  }
  if (subreddit.nsfw !== undefined) {
    attributes['subredditNsfw'] = subreddit.nsfw;
  }
  if (subreddit.quarantined !== undefined) {
    attributes['quarantined'] = subreddit.quarantined;
  }

  const nsfw = typeof post?.['nsfw'] === 'boolean' ? post['nsfw'] : undefined;
  const spoiler = typeof post?.['spoiler'] === 'boolean' ? post['spoiler'] : undefined;
  if (nsfw !== undefined) {
    attributes['nsfw'] = nsfw;
  }
  if (spoiler !== undefined) {
    attributes['spoiler'] = spoiler;
  }

  const snippet = readText(readPath(context, ['search', 'snippet']), MAX_TEXT_LENGTH);
  if (snippet !== undefined) {
    attributes['snippet'] = snippet;
  }

  if (shreddit !== undefined) {
    const postType = readText(shreddit.getAttribute('post-type'), 200);
    if (postType !== undefined) {
      attributes['postType'] = postType;
    }

    const domain = readText(shreddit.getAttribute('domain'), 500);
    if (domain !== undefined) {
      attributes['domain'] = domain;
    }

    const awardCount = readInteger(shreddit.getAttribute('award-count'), 0);
    if (awardCount !== undefined) {
      attributes['awardCount'] = awardCount;
    }

    const viewContext = readText(shreddit.getAttribute('view-context'), 200);
    if (viewContext !== undefined) {
      attributes['viewContext'] = viewContext;
    }

    const viewType = readText(shreddit.getAttribute('view-type'), 200);
    if (viewType !== undefined) {
      attributes['viewType'] = viewType;
    }

    const attributeNsfw = readBooleanAttribute(shreddit, 'is-nsfw');
    if (attributeNsfw !== undefined) {
      attributes['nsfw'] = attributeNsfw;
    }
    const attributeSpoiler = readBooleanAttribute(shreddit, 'is-spoiler');
    if (attributeSpoiler !== undefined) {
      attributes['spoiler'] = attributeSpoiler;
    }
    const isCrosspost = readBooleanAttribute(shreddit, 'is-crosspost');
    if (isCrosspost !== undefined) {
      attributes['isCrosspost'] = isCrosspost;
    }
  }

  return Object.keys(attributes).length === 0 ? undefined : attributes;
}

function toPost(
  element: Element,
  index: number,
  input: SocialNormalizeInput,
  shape: 'card' | 'shreddit-post',
  warnings: string[],
): SocialCaptureRecord | undefined {
  const context = trackingContext(element);
  const shreddit = shredditPostFor(element);
  const externalId = readExternalId(context, shreddit);

  if (externalId === undefined || UNSAFE_ID.test(externalId)) {
    warnings.push(
      shape === 'card'
        ? `Reddit search card ${index} has no explicit post id; skipped it.`
        : `Reddit shreddit-post ${index} has no explicit post id; skipped it.`,
    );
    return undefined;
  }

  const title = readTitle(context, element, shreddit);
  const permalink = readPermalink(element, shreddit);
  const author = readAuthor(context, shreddit);
  const publishedAt = readPublishedTimestamp(element, shreddit);
  const metrics = readMetrics(element, shreddit);
  const media = readMedia(element, shreddit);
  const attributes = readAttributes(context, shreddit);
  const language = readText(shreddit?.getAttribute('post-language'), 16);

  const record: SocialCaptureRecord = {
    schemaVersion: 1,
    captureId: `reddit:${externalId}`,
    platform: 'reddit',
    externalId,
    kind: 'post',
    url: permalink ?? postUrlFor(externalId),
    ...(title === undefined ? {} : { title }),
    ...(language === undefined ? {} : { language }),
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
    warnings.push(
      `Dropped an invalid Reddit post "${externalId}": ${issueSummary(parsed.error.issues)}.`,
    );
    return undefined;
  }

  return parsed.data;
}

interface RedditDetailSnapshot {
  post: JsonRecord;
  comments: readonly unknown[];
}

/**
 * Recognizes the structured DOM extract regardless of URL or observation
 * source. Search partials are HTML strings and tracking JSON has no comments
 * array, so neither can be mistaken for this shape.
 */
function readDetailSnapshot(body: unknown): RedditDetailSnapshot | undefined {
  const candidate = isRecord(body) && isRecord(body['body']) ? body['body'] : body;
  if (!isRecord(candidate)) {
    return undefined;
  }

  const post = candidate['post'];
  const comments = candidate['comments'];
  if (!isRecord(post) || !Array.isArray(comments)) {
    return undefined;
  }

  return { post, comments };
}

/** Reads a snapshot media object or array; invalid entries are dropped. */
function readSnapshotMedia(value: unknown): SocialCaptureMedia[] | undefined {
  const candidates: readonly unknown[] = Array.isArray(value) ? value : [value];
  const media: SocialCaptureMedia[] = [];
  const seen = new Set<string>();

  for (const candidate of candidates) {
    if (media.length >= MAX_MEDIA) {
      break;
    }

    const entry = isRecord(candidate)
      ? candidate
      : typeof candidate === 'string'
        ? { url: candidate }
        : undefined;
    if (entry === undefined) {
      continue;
    }

    const url = readHttpUrl(entry['url']);
    if (url === undefined || seen.has(url)) {
      continue;
    }

    const rawType = readText(entry['type'], 32);
    const type: SocialCaptureMedia['type'] =
      rawType === 'image' || rawType === 'video' || rawType === 'thumbnail'
        ? rawType
        : entry['hasPlayer'] === true
          ? 'video'
          : 'image';
    seen.add(url);
    media.push({ type, url });
  }

  return media.length === 0 ? undefined : media;
}

/** Reads a Reddit user icon from the string fields the API exposes. */
function readAvatarUrl(value: JsonRecord): string | undefined {
  for (const key of ['icon_img', 'snoovatar_img', 'icon_url', 'avatar'] as const) {
    const url = readHttpUrl(value[key]);
    if (url !== undefined) {
      return url;
    }
  }
  return undefined;
}

/** Accepts a Reddit epoch-seconds field or an ISO timestamp field. */
function readCreatedAt(value: JsonRecord): string | undefined {
  const createdUtc = readInteger(value['created_utc'], 0);
  if (createdUtc !== undefined) {
    const milliseconds = createdUtc * 1000;
    if (Number.isFinite(milliseconds)) {
      return new Date(milliseconds).toISOString();
    }
  }
  return readPublishedAt(value['created_at']) ?? readPublishedAt(value['created']);
}

/**
 * Accepts an explicit author object or the name-only string the DOM extract
 * carries. A Reddit username is both the external id and the handle, but only
 * the external id is emitted for a bare pseudonym so the shape stays compact.
 */
function readSnapshotAuthor(value: unknown): SocialCaptureAuthor | undefined {
  if (typeof value === 'string') {
    const name = readText(value, MAX_HANDLE_LENGTH);
    return name === undefined ? undefined : { externalId: name };
  }
  if (!isRecord(value)) {
    return undefined;
  }

  const id = readId(value['id']);
  const name =
    readText(value['name'], MAX_HANDLE_LENGTH) ??
    readText(value['handle'], MAX_HANDLE_LENGTH) ??
    readText(value['username'], MAX_HANDLE_LENGTH);
  if (id === undefined && name === undefined) {
    return undefined;
  }

  const avatarUrl = readAvatarUrl(value);
  const followerCount =
    readInteger(value['follower_count'], 0) ?? readInteger(value['followers'], 0);
  const verified = value['verified'];
  let isVerified: boolean | undefined;
  if (typeof verified === 'boolean') {
    isVerified = verified;
  } else if (typeof value['is_verified'] === 'boolean') {
    isVerified = value['is_verified'];
  }
  const joinedAt = readCreatedAt(value);

  return {
    externalId: id ?? name ?? '',
    ...(name === undefined ? {} : { handle: name }),
    ...(avatarUrl === undefined ? {} : { avatarUrl }),
    ...(followerCount === undefined ? {} : { followerCount }),
    ...(isVerified === undefined ? {} : { isVerified }),
    ...(joinedAt === undefined ? {} : { joinedAt }),
  };
}

function readDetailMetrics(post: JsonRecord): SocialEngagement | undefined {
  const metrics: SocialEngagement = {};
  const score = readInteger(post['score']);
  const commentCount = readInteger(post['commentCount'], 0);

  if (score !== undefined) {
    metrics.score = score;
  }
  if (commentCount !== undefined) {
    metrics.commentCount = commentCount;
  }

  return Object.keys(metrics).length === 0 ? undefined : metrics;
}

function readDetailAttributes(post: JsonRecord): JsonObject | undefined {
  const attributes: JsonObject = {};
  const subreddit = stripSubredditPrefix(readText(post['subreddit'], 200));
  const postType = readText(post['postType'], 200);

  if (subreddit !== undefined) {
    attributes['subreddit'] = subreddit;
  }
  if (postType !== undefined) {
    attributes['postType'] = postType;
  }

  return Object.keys(attributes).length === 0 ? undefined : attributes;
}

/**
 * Prefers an absolute Reddit permalink, then the page URL when it is a Reddit
 * post, then the canonical comments URL. The canonical origin keeps an
 * old.reddit or query-bearing page from leaking into the record.
 */
function readDetailUrl(value: unknown, pageUrl: URL, externalId: string): string {
  const raw = readText(value, 2_000);
  if (raw !== undefined) {
    try {
      // Only an absolute Reddit permalink wins; a relative one is not proof of
      // the post's canonical location and falls back to the captured page URL.
      const url = new URL(raw);
      if ((url.protocol === 'http:' || url.protocol === 'https:') && isRedditHost(url.hostname)) {
        return `${REDDIT_WEB_ORIGIN}${url.pathname}`;
      }
    } catch {
      // A malformed permalink is not a usable URL.
    }
  }

  if (isRedditHost(pageUrl.hostname) && DETAIL_PAGE_PATH.test(pageUrl.pathname)) {
    return `${REDDIT_WEB_ORIGIN}${pageUrl.pathname}`;
  }

  return postUrlFor(externalId);
}

function toDetailPost(
  post: JsonRecord,
  externalId: string,
  input: SocialNormalizeInput,
  warnings: string[],
): SocialCaptureRecord | undefined {
  const title = readText(post['title'], MAX_TITLE_LENGTH);
  const text = readText(post['text'], MAX_TEXT_LENGTH) ?? readText(post['body'], MAX_TEXT_LENGTH);
  const author = readSnapshotAuthor(post['author']);
  const publishedAt = readPublishedAt(post['timestamp']);
  const metrics = readDetailMetrics(post);
  const media = readSnapshotMedia(post['media']);
  const attributes = readDetailAttributes(post);
  const url = readDetailUrl(post['permalink'], input.pageUrl, externalId);

  const record: SocialCaptureRecord = {
    schemaVersion: 1,
    captureId: captureIdFor('post', externalId),
    platform: 'reddit',
    externalId,
    kind: 'post',
    url,
    ...(title === undefined ? {} : { title }),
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
    warnings.push(
      `Dropped an invalid Reddit post "${externalId}": ${issueSummary(parsed.error.issues)}.`,
    );
    return undefined;
  }

  return parsed.data;
}

function toDetailComment(
  value: unknown,
  postExternalId: string,
  input: SocialNormalizeInput,
): SocialCaptureComment | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const externalId = readId(value['id']);
  if (externalId === undefined) {
    return undefined;
  }

  // Reddit renders deleted or media-only comments as an empty body; the wire
  // comment contract requires text, so those are skipped rather than invented.
  const text = readText(value['text'], MAX_TEXT_LENGTH);
  if (text === undefined || DELETED_COMMENT_TEXT.has(text)) {
    return undefined;
  }

  const parentId = readId(value['parentId']);
  const parentExternalId =
    parentId === undefined || samePostExternalId(parentId, postExternalId) ? undefined : parentId;
  const author = readSnapshotAuthor(value['author']);
  const publishedAt = readPublishedAt(value['timestamp']);
  const score = readInteger(value['score']);
  const metrics = score === undefined ? undefined : { score };

  const comment: SocialCaptureComment = {
    schemaVersion: 1,
    captureId: captureIdFor('comment', externalId),
    platform: 'reddit',
    postExternalId,
    externalId,
    ...(parentExternalId === undefined ? {} : { parentExternalId }),
    text,
    ...(author === undefined ? {} : { author }),
    ...(publishedAt === undefined ? {} : { publishedAt }),
    ...(metrics === undefined ? {} : { metrics }),
    provenance: {
      accessMethod: 'user-assisted',
      provider: 'chrome-extension',
      sourceUrl: input.pageUrl.href,
      ...(input.authState === undefined ? {} : { authState: input.authState }),
      capturedAt: input.capturedAt,
    },
  };

  const parsed = SocialCaptureCommentSchema.safeParse(comment);
  return parsed.success ? parsed.data : undefined;
}

function normalizeDetailSnapshot(
  snapshot: RedditDetailSnapshot,
  input: SocialNormalizeInput,
): SocialNormalizationResult {
  const warnings: string[] = [];
  const postExternalId = readId(snapshot.post['id']);
  if (postExternalId === undefined) {
    return {
      posts: [],
      comments: [],
      warnings: ['Reddit detail snapshot has no explicit post id; skipped it.'],
    };
  }

  // A stale SPA DOM can keep the previous post after navigation. When the page
  // URL names a post, only that post may be emitted; the id comparison strips
  // t3_/reddit:post: prefixes but never changes the record external id.
  const pagePostId = pagePostIdFor(input.pageUrl);
  if (
    pagePostId !== undefined &&
    bareFullname(postExternalId, 'post') !== bareFullname(pagePostId, 'post')
  ) {
    return {
      posts: [],
      comments: [],
      warnings: [
        `Reddit detail snapshot post "${postExternalId}" does not match page post "${pagePostId}"; skipped the stale snapshot.`,
      ],
    };
  }

  const post = toDetailPost(snapshot.post, postExternalId, input, warnings);
  if (post === undefined) {
    return { posts: [], comments: [], warnings };
  }

  const comments: SocialCaptureComment[] = [];
  const seen = new Set<string>();
  for (const candidate of snapshot.comments) {
    const comment = toDetailComment(candidate, postExternalId, input);
    if (comment === undefined || seen.has(comment.externalId)) {
      continue;
    }
    seen.add(comment.externalId);
    comments.push(comment);
  }

  return { posts: [post], comments, warnings };
}

function readStructuredUrl(
  raw: string | null | undefined,
  pageUrl: URL,
  redditOnly = false,
): string | undefined {
  const value = readText(raw, 2_000);
  if (value === undefined) {
    return undefined;
  }

  try {
    const url = new URL(value, pageUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return undefined;
    }
    if (redditOnly && !isRedditHost(url.hostname)) {
      return undefined;
    }
    return url.href;
  } catch {
    return undefined;
  }
}

function readDomMedia(
  post: Element,
  postType: string | undefined,
  domain: string | undefined,
  pageUrl: URL,
): JsonRecord | undefined {
  const player = post.querySelector('shreddit-player');
  let url = readStructuredUrl(player?.getAttribute('src'), pageUrl);
  let type: 'video' | 'image' = 'video';

  if (url === undefined) {
    const image =
      post.querySelector('img[data-post-media-primary]') ?? post.querySelector('img[src]');
    url = readStructuredUrl(image?.getAttribute('src'), pageUrl);
    type = postType === 'video' ? 'video' : 'image';
  }

  if (url === undefined) {
    return undefined;
  }

  return {
    ...(domain === undefined ? {} : { domain }),
    hasPlayer: player !== null,
    type,
    url,
  };
}

function readDomCommentText(element: Element): string | undefined {
  const slot = element.querySelector('[slot="comment"]');
  const slotText = readText(slot?.textContent, MAX_TEXT_LENGTH);
  if (slotText !== undefined) {
    return slotText;
  }

  const richText = element.querySelector('div[id$="-post-rtjson-content"]');
  const richTextValue = readText(richText?.textContent, MAX_TEXT_LENGTH);
  if (richTextValue !== undefined) {
    return richTextValue;
  }

  for (const child of element.children) {
    if (child.localName !== 'p') {
      continue;
    }
    const paragraph = readText(child.textContent, MAX_TEXT_LENGTH);
    if (paragraph !== undefined) {
      return paragraph;
    }
  }

  return undefined;
}

function readDomComment(element: Element, order: number, pageUrl: URL): JsonRecord | undefined {
  const externalId =
    readId(element.getAttribute('thing-id')) ??
    readId(element.getAttribute('comment-id')) ??
    readId(element.getAttribute('id'));
  if (externalId === undefined) {
    return undefined;
  }

  const text = readDomCommentText(element);
  if (text === undefined || DELETED_COMMENT_TEXT.has(text)) {
    return undefined;
  }

  const comment: JsonRecord = { id: externalId, order, text };

  const parentId = readId(element.getAttribute('parent-id'));
  if (parentId !== undefined) {
    comment['parentId'] = parentId;
  }

  const author = readText(element.getAttribute('author'), MAX_HANDLE_LENGTH);
  if (author !== undefined) {
    comment['author'] = author;
  }

  const score = readInteger(element.getAttribute('score'));
  if (score !== undefined) {
    comment['score'] = score;
  }

  const depth = readInteger(element.getAttribute('depth'), 0);
  if (depth !== undefined) {
    comment['depth'] = depth;
  }

  const timestamp = readPublishedAt(element.getAttribute('created-timestamp'));
  if (timestamp !== undefined) {
    comment['timestamp'] = timestamp;
  }

  const permalink = readStructuredUrl(element.getAttribute('permalink'), pageUrl, true);
  if (permalink !== undefined) {
    comment['permalink'] = permalink;
  }

  return comment;
}

/**
 * Extracts the Reddit SSR detail page into the adapter's structured snapshot.
 *
 * Every id and counter comes from an explicit attribute; visible text is read
 * only for the comment body from known structural containers. Missing
 * attributes stay absent, empty comments are skipped and the function never
 * throws: a page without `shreddit-post` returns undefined.
 */
export function extractRedditDomSnapshot(document: Document, pageUrl: URL): unknown {
  try {
    const postElement = document.querySelector('shreddit-post');
    if (postElement === null) {
      return undefined;
    }

    const post: JsonRecord = {};
    const externalId =
      readId(postElement.getAttribute('id')) ?? readId(postElement.getAttribute('post-id'));
    if (externalId !== undefined) {
      post['id'] = externalId;
    }

    const permalink = readStructuredUrl(postElement.getAttribute('permalink'), pageUrl, true);
    if (permalink !== undefined) {
      post['permalink'] = permalink;
    }

    const title = readText(postElement.getAttribute('post-title'), MAX_TITLE_LENGTH);
    if (title !== undefined) {
      post['title'] = title;
    }

    const author = readText(postElement.getAttribute('author'), MAX_HANDLE_LENGTH);
    if (author !== undefined) {
      post['author'] = author;
    }

    const score = readInteger(postElement.getAttribute('score'));
    if (score !== undefined) {
      post['score'] = score;
    }

    const commentCount = readInteger(postElement.getAttribute('comment-count'), 0);
    if (commentCount !== undefined) {
      post['commentCount'] = commentCount;
    }

    const timestamp = readPublishedAt(postElement.getAttribute('created-timestamp'));
    if (timestamp !== undefined) {
      post['timestamp'] = timestamp;
    }

    const subreddit = stripSubredditPrefix(
      readText(postElement.getAttribute('subreddit-prefixed-name'), 200) ??
        readText(postElement.getAttribute('subreddit-name'), 200),
    );
    if (subreddit !== undefined) {
      post['subreddit'] = subreddit;
    }

    const postType = readText(postElement.getAttribute('post-type'), 200);
    if (postType !== undefined) {
      post['postType'] = postType;
    }

    const domain = readText(postElement.getAttribute('domain'), 500);
    if (domain !== undefined) {
      post['domain'] = domain;
    }

    const contentHref = readStructuredUrl(postElement.getAttribute('content-href'), pageUrl);
    if (contentHref !== undefined) {
      post['contentHref'] = contentHref;
    }

    const media = readDomMedia(postElement, postType, domain, pageUrl);
    if (media !== undefined) {
      post['media'] = media;
    }

    const comments: JsonRecord[] = [];
    for (const [index, element] of [...document.querySelectorAll('shreddit-comment')].entries()) {
      const comment = readDomComment(element, index, pageUrl);
      if (comment !== undefined) {
        comments.push(comment);
      }
    }

    return { post, comments };
  } catch {
    // A detached or hostile document is not a capture failure; it has no data.
    return undefined;
  }
}
/** Creates the Reddit adapter backed by the captured HTML partial fixture. */
export function createRedditAdapter(): SocialPlatformAdapter {
  return {
    platform: 'reddit',
    version: ADAPTER_VERSION,
    capabilities: { search: true, detail: true, comments: true },

    matchesPage(url: URL): SocialPageKind {
      if (!isRedditHost(url.hostname)) {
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
      return `${REDDIT_WEB_ORIGIN}/search/?q=${encodeURIComponent(trimmed)}&type=posts`;
    },

    matchesResponse(url: URL): boolean {
      return (
        url.protocol === 'https:' &&
        isRedditHost(url.hostname) &&
        SEARCH_RESPONSE_PATH.test(url.pathname)
      );
    },

    extractDomSnapshot(document: Document): unknown {
      try {
        return extractRedditDomSnapshot(document, new URL(document.location.href));
      } catch {
        return undefined;
      }
    },

    normalize(input: SocialNormalizeInput): SocialNormalizationResult {
      const snapshot = readDetailSnapshot(input.body);
      if (snapshot !== undefined) {
        return normalizeDetailSnapshot(snapshot, input);
      }

      const html = readHtml(input.body);
      if (html === undefined || html.trim().length === 0) {
        return unknownShape('body is not an HTML string or a { body: string } payload');
      }
      if (typeof DOMParser === 'undefined') {
        return unknownShape('DOMParser is unavailable');
      }

      let document: Document;
      try {
        document = new DOMParser().parseFromString(html, 'text/html');
      } catch {
        return unknownShape('the HTML partial could not be parsed');
      }

      const cards = [
        ...document.querySelectorAll('div[data-testid="search-post-with-content-preview"]'),
      ];

      if (cards.length > 0) {
        const posts: SocialCaptureRecord[] = [];
        const warnings: string[] = [];
        for (const [index, card] of cards.entries()) {
          const record = toPost(card, index, input, 'card', warnings);
          if (record !== undefined) {
            posts.push(record);
          }
        }
        return { posts, comments: [], warnings };
      }

      const feedPosts = [...document.querySelectorAll('shreddit-post')];
      if (feedPosts.length === 0) {
        return unknownShape('no search cards or shreddit-post elements were found');
      }

      const posts: SocialCaptureRecord[] = [];
      const warnings: string[] = [];
      for (const [index, element] of feedPosts.entries()) {
        const record = toPost(element, index, input, 'shreddit-post', warnings);
        if (record !== undefined) {
          posts.push(record);
        }
      }
      return { posts, comments: [], warnings };
    },
  };
}
