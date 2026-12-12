import {
  SocialCaptureRecordSchema,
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
 * X (Twitter) adapter backed by a real, sanitized `SearchTimeline` response.
 *
 * Only the fields present in the committed fixture are mapped. Cursors and
 * modules without a tweet result are skipped, and a response that does not
 * carry the SearchTimeline envelope produces a warning instead of records.
 */

/** Version of the mapping rules; bumped when a field path changes. */
const ADAPTER_VERSION = '1';

/** Canonical web origin used for derived post URLs. */
const X_WEB_ORIGIN = 'https://x.com';

/** GraphQL SearchTimeline path with its rotating operation id segment. */
const SEARCH_TIMELINE_PATH = /^\/i\/api\/graphql\/[A-Za-z0-9_-]+\/SearchTimeline\/?$/;

/** Product-link cap from `SocialCaptureRecordSchema`. */
const MAX_PRODUCT_LINKS = 20;

/** Media cap from `SocialCaptureRecordSchema`. */
const MAX_MEDIA = 20;

/** Trailing punctuation that a link's surrounding text might add. */
const TRAILING_URL_PUNCTUATION = /[),.;!?\]}]+$/u;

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

function metricsFor(tweet: JsonRecord): SocialEngagement | undefined {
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

  return {
    externalId,
    ...(handle === undefined ? {} : { handle }),
    ...(displayName === undefined ? {} : { displayName }),
  };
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

function mediaFor(tweet: JsonRecord): SocialCaptureMedia[] | undefined {
  const rawMedia = readPath(tweet, ['legacy', 'extended_entities', 'media']);
  if (!Array.isArray(rawMedia)) {
    return undefined;
  }

  const media: SocialCaptureMedia[] = [];
  const seen = new Set<string>();

  for (const item of rawMedia) {
    if (!isRecord(item)) {
      continue;
    }

    // The sanitizer masks `type`, so the absolute media URL is the stable
    // signal. Photos expose `media_url_https`; `media_url` is the fallback.
    const url = absoluteHttpUrl(item['media_url_https']) ?? absoluteHttpUrl(item['media_url']);
    if (url === undefined || seen.has(url)) {
      continue;
    }

    seen.add(url);
    media.push({ type: 'image', url });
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

function unknownShape(reason: string): SocialNormalizationResult {
  return {
    posts: [],
    comments: [],
    warnings: [`Unrecognized X SearchTimeline response: ${reason}.`],
  };
}

function toRecord(tweet: JsonRecord, input: SocialNormalizeInput): SocialCaptureRecord | undefined {
  const legacy = readPath(tweet, ['legacy']);
  const externalId =
    nonEmptyString(readPath(tweet, ['rest_id'])) ?? nonEmptyString(readPath(legacy, ['id_str']));

  if (externalId === undefined) {
    return undefined;
  }

  const screenName = screenNameFor(tweet);
  const url =
    screenName === undefined
      ? `${X_WEB_ORIGIN}/i/status/${externalId}`
      : `${X_WEB_ORIGIN}/${screenName}/status/${externalId}`;

  const text =
    nonEmptyString(readPath(legacy, ['full_text'])) ??
    nonEmptyString(readPath(tweet, ['note_tweet', 'note_tweet_results', 'result', 'text']));
  const language = nonEmptyString(readPath(legacy, ['lang']));
  const createdAt = publishedAt(readPath(legacy, ['created_at']));
  const author = authorFor(tweet);
  const metrics = metricsFor(tweet);
  const productLinks = productLinksFor(tweet);
  const media = mediaFor(tweet);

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
    provenance: {
      accessMethod: 'user-assisted',
      provider: 'chrome-extension',
      sourceUrl: input.pageUrl.href,
      capturedAt: input.capturedAt,
      ...(input.authState === undefined ? {} : { authState: input.authState }),
    },
  };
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

export function createXAdapter(): SocialPlatformAdapter {
  return {
    platform: 'x',
    version: ADAPTER_VERSION,
    capabilities: {
      search: true,
      detail: false,
      comments: false,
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
      return matchesXHost(url.hostname) && SEARCH_TIMELINE_PATH.test(url.pathname);
    },

    normalize(input: SocialNormalizeInput): SocialNormalizationResult {
      const instructions = readPath(input.body, [
        'data',
        'search_by_raw_query',
        'search_timeline',
        'timeline',
        'instructions',
      ]);

      if (!Array.isArray(instructions)) {
        return unknownShape(
          'missing data.search_by_raw_query.search_timeline.timeline.instructions',
        );
      }

      const posts: SocialCaptureRecord[] = [];
      const warnings: string[] = [];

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

          const candidate = toRecord(tweet, input);
          if (candidate === undefined) {
            continue;
          }

          const parsed = SocialCaptureRecordSchema.safeParse(candidate);
          if (!parsed.success) {
            warnings.push(
              `Dropped an invalid X post "${candidate.externalId}": ${issueSummary(parsed.error.issues)}.`,
            );
            continue;
          }

          posts.push(parsed.data);
        }
      }

      return { posts, comments: [], warnings };
    },
  };
}
