import {
  SocialCaptureRecordSchema,
  type JsonObject,
  type SocialCaptureAuthor,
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
 * Detail and comment endpoints have not been recorded, so only search is a
 * proven capability.
 */

const ADAPTER_VERSION = '1';
const REDDIT_DOMAIN = 'reddit.com';
const REDDIT_WEB_ORIGIN = 'https://www.reddit.com';
const SEARCH_RESPONSE_PATH = /^\/svc\/shreddit\/search\/?$/;
const SEARCH_PAGE_PATH = /^\/search\/?$/;
const DETAIL_PAGE_PATH = /^\/r\/[^/]+\/comments\/[^/]+(?:\/.*)?$/;
const TRACKING_ATTRIBUTE = 'data-faceplate-tracking-context';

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

function postUrlFor(externalId: string): string {
  const plain = externalId.startsWith('t3_') ? externalId.slice(3) : externalId;
  return `${REDDIT_WEB_ORIGIN}/comments/${encodeURIComponent(plain)}/`;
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

/** Creates the Reddit adapter backed by the captured HTML partial fixture. */
export function createRedditAdapter(): SocialPlatformAdapter {
  return {
    platform: 'reddit',
    version: ADAPTER_VERSION,
    capabilities: { search: true, detail: false, comments: false },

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

    normalize(input: SocialNormalizeInput): SocialNormalizationResult {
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
