import {
  failed,
  rateLimited,
  success,
  unavailable,
  type HttpDriver,
  type HttpDriverContext,
  type PlatformOperation,
  type PlatformRequest,
  type PlatformResult,
} from '@product-scout/platform-contract';
import type { JsonValue } from '@product-scout/contracts';
import {
  asArray,
  asRecord,
  compareCodeUnits,
  fetchJson,
  readFiniteNumber,
  readNonEmptyString,
  readNonNegativeInteger,
  readString,
  type FetchJsonOutcome,
} from '@product-scout/platform-kit/http';

import { REDDIT_MANIFEST } from './manifest.ts';

const CONNECTOR_ID = 'reddit';
const DEFAULT_ENDPOINT = 'https://oauth.reddit.com/search';
const DEFAULT_USER_AGENT = 'open-product-scout/0.1 (connector: reddit)';
const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;
const REDDIT_ORIGIN = 'https://www.reddit.com';

export interface RedditHttpDriverOptions {
  endpoint?: string;
  userAgent?: string;
  accessToken?: string;
}

interface Discussion {
  id: string;
  source: string;
  title: string;
  url: string;
  content?: string;
  author?: string;
  community?: string;
  score?: number;
  commentCount?: number;
  createdAt?: string;
  collectedAt: string;
  evidenceId?: string;
}

function normalizeLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(1, Math.trunc(limit)));
}

function normalizeCommunity(value: string): string | undefined {
  const trimmed = value.trim().replace(/^\/?r\//i, '');
  return trimmed === '' ? undefined : trimmed;
}

function bareCommunityName(community: string): string {
  return community
    .trim()
    .replace(/^\/?r\//i, '')
    .toLowerCase();
}

function compareDiscussions(left: Discussion, right: Discussion): number {
  const scoreDelta = (right.score ?? 0) - (left.score ?? 0);
  if (scoreDelta !== 0) return scoreDelta;
  const createdDelta = compareCodeUnits(right.createdAt ?? '', left.createdAt ?? '');
  if (createdDelta !== 0) return createdDelta;
  return compareCodeUnits(left.id, right.id);
}

function isRedditHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === 'redd.it' || host === 'reddit.com' || host.endsWith('.reddit.com');
}

type ParsedChild =
  | { kind: 'discussion'; discussion: Discussion }
  | { kind: 'skip' }
  | { kind: 'invalid' };

function parseChild(child: JsonValue, collectedAt: string): ParsedChild {
  const record = asRecord(child);
  if (record === undefined) return { kind: 'invalid' };
  if (readString(record, 'kind') !== 't3') return { kind: 'skip' };
  const data = asRecord(record['data']);
  if (data === undefined) return { kind: 'invalid' };
  const idText = readNonEmptyString(data, 'id');
  const name = readNonEmptyString(data, 'name');
  const id = name ?? (idText === undefined ? undefined : 't3_' + idText);
  const title = readNonEmptyString(data, 'title');
  const permalink = readNonEmptyString(data, 'permalink');
  if (id === undefined || title === undefined || permalink === undefined)
    return { kind: 'invalid' };
  if (title === '[deleted]' || title === '[removed]') return { kind: 'skip' };
  let url: string;
  try {
    const parsed = new URL(permalink, REDDIT_ORIGIN);
    if (
      (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
      !isRedditHost(parsed.hostname)
    ) {
      return { kind: 'invalid' };
    }
    url = parsed.toString();
  } catch {
    return { kind: 'invalid' };
  }
  const subreddit = readNonEmptyString(data, 'subreddit');
  const author = readNonEmptyString(data, 'author');
  const selftext = readNonEmptyString(data, 'selftext');
  const score = readFiniteNumber(data, 'score');
  const commentCount = readNonNegativeInteger(data, 'num_comments');
  if (Object.hasOwn(data, 'num_comments') && commentCount === undefined) return { kind: 'invalid' };
  let createdAt: string | undefined;
  if (Object.hasOwn(data, 'created_utc')) {
    const createdUtc = readFiniteNumber(data, 'created_utc');
    if (createdUtc === undefined || createdUtc < 0) return { kind: 'invalid' };
    const date = new Date(createdUtc * 1000);
    if (Number.isNaN(date.getTime())) return { kind: 'invalid' };
    createdAt = date.toISOString();
  }
  return {
    kind: 'discussion',
    discussion: {
      id,
      source: CONNECTOR_ID,
      title,
      url,
      collectedAt,
      ...(selftext === undefined ? {} : { content: selftext }),
      ...(author === undefined ? {} : { author }),
      ...(subreddit === undefined ? {} : { community: 'r/' + subreddit }),
      ...(score === undefined ? {} : { score }),
      ...(commentCount === undefined ? {} : { commentCount }),
      ...(createdAt === undefined ? {} : { createdAt }),
    },
  };
}

function parseListing(
  payload: JsonValue,
  collectedAt: string,
): { discussions: Discussion[]; nextCursor?: string } | undefined {
  const root = asRecord(payload);
  if (root === undefined) return undefined;
  const kind = readString(root, 'kind');
  if (kind !== undefined && kind !== 'Listing') return undefined;
  const data = asRecord(root['data']);
  if (data === undefined) return undefined;
  const children = asArray(data['children']);
  if (children === undefined) return undefined;
  const byId = new Map<string, Discussion>();
  for (const child of children) {
    const parsed = parseChild(child, collectedAt);
    if (parsed.kind === 'invalid') return undefined;
    if (parsed.kind === 'discussion') byId.set(parsed.discussion.id, parsed.discussion);
  }
  const nextCursor = readNonEmptyString(data, 'after');
  return {
    discussions: [...byId.values()],
    ...(nextCursor === undefined ? {} : { nextCursor }),
  };
}

export class RedditHttpDriver implements HttpDriver {
  readonly operations = [
    'social.searchDiscussions',
  ] as const satisfies readonly PlatformOperation[];
  private readonly endpoint: string;
  private readonly userAgent: string;
  private readonly accessToken: string | undefined;

  constructor(options: RedditHttpDriverOptions = {}) {
    this.endpoint = options.endpoint ?? DEFAULT_ENDPOINT;
    this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
    this.accessToken = options.accessToken?.trim();
  }

  async execute<Op extends PlatformOperation>(
    request: PlatformRequest<Op>,
    ctx: HttpDriverContext,
  ): Promise<PlatformResult<Op>> {
    const capturedAt = ctx.now().toISOString();
    const provenance = (sourceUrl?: string) => ({
      ...(sourceUrl === undefined ? {} : { sourceUrl }),
      capturedAt,
      extractorVersion: REDDIT_MANIFEST.extractorVersion,
      accessMethod: 'official-api' as const,
    });
    if (request.operation !== 'social.searchDiscussions') {
      return failed({
        platform: CONNECTOR_ID,
        operation: request.operation,
        transport: 'http',
        provenance: provenance(),
        error: { code: 'UNSUPPORTED', message: 'Unsupported Reddit operation', retryable: false },
      }) as PlatformResult<Op>;
    }
    const input = request.input as {
      query: string;
      communities?: string[];
      limit?: number;
      cursor?: string;
    };
    const query = input.query.trim();
    if (query === '') {
      return failed({
        platform: CONNECTOR_ID,
        operation: request.operation,
        transport: 'http',
        provenance: provenance(),
        error: {
          code: 'INVALID_INPUT',
          message: 'A non-empty search query is required.',
          retryable: false,
        },
      }) as PlatformResult<Op>;
    }
    const token = (ctx.credentials?.['accessToken'] ?? this.accessToken)?.trim();
    if (token === undefined || token === '') {
      return unavailable(
        {
          platform: CONNECTOR_ID,
          operation: request.operation,
          transport: 'http',
          provenance: provenance(),
        },
        'Reddit requires an OAuth2 access token; configure Reddit credentials.',
      ) as PlatformResult<Op>;
    }
    const communities = [
      ...new Set(
        (input.communities ?? [])
          .map(normalizeCommunity)
          .filter((value): value is string => value !== undefined),
      ),
    ];
    const searchQuery =
      communities.length === 0
        ? query
        : query + ' (' + communities.map((c) => 'subreddit:' + c).join(' OR ') + ')';
    const limit = normalizeLimit(request.options?.limit ?? input.limit);
    let url: URL;
    try {
      url = new URL(this.endpoint);
    } catch {
      return failed({
        platform: CONNECTOR_ID,
        operation: request.operation,
        transport: 'http',
        provenance: provenance(),
        error: {
          code: 'INVALID_CONFIGURATION',
          message: 'The configured Reddit endpoint is not a valid URL.',
          retryable: false,
        },
      }) as PlatformResult<Op>;
    }
    url.searchParams.set('q', searchQuery);
    url.searchParams.set('limit', String(limit));
    url.searchParams.set('sort', 'relevance');
    url.searchParams.set('type', 'link');
    url.searchParams.set('raw_json', '1');
    const cursor = (request.options?.cursor ?? input.cursor)?.trim();
    if (cursor !== undefined && cursor !== '') url.searchParams.set('after', cursor);
    const requestUrl = url.toString();
    const outcome: FetchJsonOutcome = await fetchJson(
      ctx.fetch,
      requestUrl,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer ' + token,
          'User-Agent': this.userAgent,
        },
      },
      15_000,
      ctx.now,
    );
    if (outcome.kind !== 'ok') {
      const error =
        outcome.kind === 'rate_limited'
          ? {
              code: 'RATE_LIMITED',
              message: 'Rate limited by Reddit',
              retryable: true,
              ...(outcome.retryAfterMs === undefined
                ? {}
                : { details: { retryAfterMs: outcome.retryAfterMs } }),
            }
          : outcome.kind === 'unavailable'
            ? {
                code: 'CONNECTOR_UNAVAILABLE',
                message: outcome.message,
                retryable: outcome.retryable,
              }
            : { code: outcome.code, message: outcome.message, retryable: outcome.retryable };
      if (outcome.kind === 'rate_limited') {
        return rateLimited({
          platform: CONNECTOR_ID,
          operation: request.operation,
          transport: 'http',
          provenance: provenance(requestUrl),
          error,
        }) as PlatformResult<Op>;
      }
      if (outcome.kind === 'unavailable') {
        return unavailable(
          {
            platform: CONNECTOR_ID,
            operation: request.operation,
            transport: 'http',
            provenance: provenance(requestUrl),
          },
          outcome.message,
        ) as PlatformResult<Op>;
      }
      return failed({
        platform: CONNECTOR_ID,
        operation: request.operation,
        transport: 'http',
        provenance: provenance(requestUrl),
        error,
      }) as PlatformResult<Op>;
    }
    const listing = parseListing(outcome.value, capturedAt);
    if (listing === undefined) {
      return failed({
        platform: CONNECTOR_ID,
        operation: request.operation,
        transport: 'http',
        provenance: provenance(requestUrl),
        error: {
          code: 'INVALID_RESPONSE',
          message: 'The Reddit response did not match the expected Listing schema.',
          retryable: false,
        },
      }) as PlatformResult<Op>;
    }
    const communityFilter = new Set(communities.map((c) => c.toLowerCase()));
    const filtered =
      communities.length === 0
        ? listing.discussions
        : listing.discussions.filter(
            (d) => d.community !== undefined && communityFilter.has(bareCommunityName(d.community)),
          );
    const data = filtered.sort(compareDiscussions).slice(0, limit);
    return success({
      platform: CONNECTOR_ID,
      operation: request.operation,
      transport: 'http',
      data: data as never,
      provenance: provenance(requestUrl),
      warnings: data.length === 0 ? ['The source returned no discussions for this query.'] : [],
      completeness: data.length === 0 ? 0 : 1,
      ...(listing.nextCursor === undefined
        ? {}
        : { pagination: { nextCursor: listing.nextCursor, done: false } }),
    }) as PlatformResult<Op>;
  }
}

export const redditHttpDriver = new RedditHttpDriver();
