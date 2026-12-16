// @vitest-environment node

import { SocialCaptureCommentSchema, SocialCaptureRecordSchema } from '@product-scout/contracts';
import { describe, expect, it } from 'vitest';

import { loadSocialFixture } from '../../../../tests/setup/social-fixtures.ts';
import type { SocialNormalizeInput } from '@product-scout/platform-contract';
import { createXAdapter } from './page.ts';

const RESPONSE_URL = new URL('https://x.com/i/api/graphql/WcMk5GS1l9BTv_pVWxqS8A/SearchTimeline');
const DETAIL_RESPONSE_URL = new URL(
  'https://x.com/i/api/graphql/U8lc5aomF5krJzZ9vJ9wxg/TweetResultByRestId',
);
const COMMENTS_RESPONSE_URL = new URL(
  'https://x.com/i/api/graphql/JSFuBgYJEe9FMyB4P9XwwA/TweetDetail',
);
const PAGE_URL = new URL('https://x.com/search?q=ceramic%20mug');
const CAPTURED_AT = '2026-12-12T05:34:38.327Z';

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireRecord(value: unknown): JsonRecord {
  if (!isRecord(value)) {
    throw new Error('expected a record');
  }
  return value;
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

function instructionEntries(body: unknown): unknown[] {
  const instructions = readPath(body, [
    'data',
    'search_by_raw_query',
    'search_timeline',
    'timeline',
    'instructions',
  ]);
  if (!Array.isArray(instructions)) {
    return [];
  }

  return instructions.flatMap((instruction) => {
    const entries = readPath(instruction, ['entries']);
    return Array.isArray(entries) ? entries : [];
  });
}

/** Raw tweet results exactly as the committed fixture stores them. */
function tweetResults(body: unknown): JsonRecord[] {
  return instructionEntries(body)
    .map((entry) => readPath(entry, ['content', 'itemContent', 'tweet_results', 'result']))
    .filter(isRecord);
}

function normalize(
  body: unknown,
  responseUrl: URL = RESPONSE_URL,
  pageUrl: URL = PAGE_URL,
): ReturnType<ReturnType<typeof createXAdapter>['normalize']> {
  const input: SocialNormalizeInput = {
    url: responseUrl,
    body,
    pageUrl,
    capturedAt: CAPTURED_AT,
  };
  return createXAdapter().normalize(input);
}

function absoluteHttpUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length === 0) {
    return undefined;
  }

  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** Entity links as the adapter must choose them: expanded, else short. */
function expectedProductLinks(tweet: JsonRecord): string[] {
  const urls = readPath(tweet, ['legacy', 'entities', 'urls']);
  if (!Array.isArray(urls)) {
    return [];
  }

  const links: string[] = [];
  const seen = new Set<string>();

  for (const item of urls) {
    if (!isRecord(item)) {
      continue;
    }

    const preferred = absoluteHttpUrl(item['expanded_url']) ?? absoluteHttpUrl(item['url']);
    if (preferred === undefined || seen.has(preferred)) {
      continue;
    }

    seen.add(preferred);
    links.push(preferred);
    if (links.length >= 20) {
      break;
    }
  }

  return links;
}

/** Photo URLs the adapter should map, in fixture order. */
function expectedMedia(tweet: JsonRecord): string[] {
  const rawMedia = readPath(tweet, ['legacy', 'extended_entities', 'media']);
  if (!Array.isArray(rawMedia)) {
    return [];
  }

  const urls: string[] = [];
  const seen = new Set<string>();

  for (const item of rawMedia) {
    if (!isRecord(item)) {
      continue;
    }

    const url = absoluteHttpUrl(item['media_url_https']) ?? absoluteHttpUrl(item['media_url']);
    if (url === undefined || seen.has(url)) {
      continue;
    }

    seen.add(url);
    urls.push(url);
    if (urls.length >= 20) {
      break;
    }
  }

  return urls;
}

/** The MP4 variant the adapter should prefer: playable kind, highest bitrate. */
function expectedVideoUrl(media: JsonRecord): string | undefined {
  const variants = readPath(media, ['video_info', 'variants']);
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

    const contentType = variant['content_type'];
    const playable =
      typeof contentType !== 'string' ||
      contentType === 'video/mp4' ||
      contentType === 'video/webm';
    const bitrate =
      typeof variant['bitrate'] === 'number' && Number.isInteger(variant['bitrate'])
        ? variant['bitrate']
        : 0;
    const score = (playable ? 1_000_000_000 : 0) + bitrate;
    if (best === undefined || score > best.score) {
      best = { url, score };
    }
  }

  return best?.url;
}

function screenName(tweet: JsonRecord): string | undefined {
  const user = readPath(tweet, ['core', 'user_results', 'result']);
  const legacy = readPath(user, ['legacy', 'screen_name']);
  if (typeof legacy === 'string' && legacy.length > 0) {
    return legacy;
  }
  const core = readPath(user, ['core', 'screen_name']);
  return typeof core === 'string' && core.length > 0 ? core : undefined;
}

function legacyOf(tweet: JsonRecord): JsonRecord {
  const legacy = readPath(tweet, ['legacy']);
  if (!isRecord(legacy)) {
    throw new Error('expected a tweet legacy object');
  }
  return legacy;
}

function conversationInstructions(body: unknown): unknown[] {
  const instructions = readPath(body, [
    'data',
    'threaded_conversation_with_injections_v2',
    'instructions',
  ]);
  return Array.isArray(instructions) ? instructions : [];
}

function conversationEntries(body: unknown): JsonRecord[] {
  return conversationInstructions(body).flatMap((instruction) => {
    const entries = readPath(instruction, ['entries']);
    return Array.isArray(entries) ? entries.filter(isRecord) : [];
  });
}

/** The first/main instruction's live entries array, for mutation in tests. */
function mainEntryList(body: unknown): unknown[] {
  for (const instruction of conversationInstructions(body)) {
    const entries = readPath(instruction, ['entries']);
    if (Array.isArray(entries)) {
      return entries;
    }
  }
  throw new Error('fixture has no conversation entries');
}

function tweetFromEntry(entry: JsonRecord): JsonRecord | undefined {
  const direct = readPath(entry, ['content', 'itemContent', 'tweet_results', 'result']);
  if (isRecord(direct)) {
    return direct;
  }

  const items = readPath(entry, ['content', 'items']);
  if (!Array.isArray(items)) {
    return undefined;
  }

  for (const item of items) {
    const tweet = readPath(item, ['item', 'itemContent', 'tweet_results', 'result']);
    if (isRecord(tweet)) {
      return tweet;
    }
  }

  return undefined;
}

function conversationTweets(body: unknown): JsonRecord[] {
  return conversationEntries(body).map(tweetFromEntry).filter(isRecord);
}

function requireTweet(tweet: JsonRecord | undefined): JsonRecord {
  if (tweet === undefined) {
    throw new Error('expected a tweet');
  }
  return tweet;
}

function statusPageUrl(tweet: JsonRecord): URL {
  return new URL(`https://x.com/i/status/${String(tweet['rest_id'])}`);
}

describe('createXAdapter fixture replay', () => {
  it('normalizes every tweet entry in the committed SearchTimeline fixture', async () => {
    const fixture = await loadSocialFixture<unknown>('x', 'search');
    const tweets = tweetResults(fixture.body);
    expect(tweets.length).toBeGreaterThan(0);

    const result = normalize(fixture.body);

    expect(result.posts).toHaveLength(tweets.length);
    expect(result.comments).toEqual([]);
    expect(result.warnings).toEqual([]);

    for (const post of result.posts) {
      expect(SocialCaptureRecordSchema.safeParse(post).success).toBe(true);
      expect(post.platform).toBe('x');
      expect(post.kind).toBe('post');
      expect(post.provenance).toEqual({
        accessMethod: 'user-assisted',
        provider: 'chrome-extension',
        sourceUrl: PAGE_URL.href,
        capturedAt: CAPTURED_AT,
      });
    }

    expect(new Set(result.posts.map((post) => post.externalId)).size).toBe(result.posts.length);

    const rawFirst = tweets[0];
    const first = result.posts[0];
    expect(rawFirst).toBeDefined();
    expect(first).toBeDefined();
    if (rawFirst === undefined || first === undefined) {
      return;
    }

    const legacy = readPath(rawFirst, ['legacy']);
    const externalId = readPath(rawFirst, ['rest_id']);
    const screen = screenName(rawFirst);
    const fullText = readPath(legacy, ['full_text']);
    const createdAt = readPath(legacy, ['created_at']);
    const expectedPublishedAt =
      typeof createdAt === 'string' && !Number.isNaN(Date.parse(createdAt))
        ? new Date(Date.parse(createdAt)).toISOString()
        : undefined;

    expect(first.externalId).toBe(externalId);
    expect(first.url).toBe(
      screen === undefined
        ? `https://x.com/i/status/${String(externalId)}`
        : `https://x.com/${screen}/status/${String(externalId)}`,
    );
    expect(first.text).toBe(fullText);
    expect(first.publishedAt).toBe(expectedPublishedAt);
    expect(first.author?.externalId).toBe(
      readPath(rawFirst, ['core', 'user_results', 'result', 'rest_id']),
    );
    expect(first.author?.handle).toBe(screen);
    expect(first.author?.displayName).toBe(
      readPath(rawFirst, ['core', 'user_results', 'result', 'core', 'name']),
    );

    expect(first.metrics?.repostCount).toBe(readPath(legacy, ['retweet_count']));
    expect(first.metrics?.commentCount).toBe(readPath(legacy, ['reply_count']));
    expect(first.metrics?.quoteCount).toBe(readPath(legacy, ['quote_count']));
    // The sanitizer preserves public counters as numbers for replay.
    expect(first.metrics?.viewCount).toBe(readPath(rawFirst, ['views', 'count']));

    const likeIndex = tweets.findIndex(
      (tweet) => typeof readPath(tweet, ['legacy', 'favorite_count']) === 'number',
    );
    expect(likeIndex).toBeGreaterThan(-1);
    expect(result.posts[likeIndex]?.metrics?.likeCount).toBe(
      readPath(tweets[likeIndex], ['legacy', 'favorite_count']),
    );

    let linkedTweets = 0;
    for (const [index, rawTweet] of tweets.entries()) {
      const expected = expectedProductLinks(rawTweet);
      if (expected.length === 0) {
        continue;
      }

      linkedTweets += 1;
      expect(result.posts[index]?.productLinks).toEqual(expected);
    }
    expect(linkedTweets).toBeGreaterThan(0);

    let mediaTweets = 0;
    let mediaCount = 0;
    for (const [index, rawTweet] of tweets.entries()) {
      const expected = expectedMedia(rawTweet);
      if (expected.length === 0) {
        continue;
      }

      mediaTweets += 1;
      mediaCount += expected.length;
      expect(result.posts[index]?.media).toEqual(expected.map((url) => ({ type: 'image', url })));
    }
    expect(mediaTweets).toBeGreaterThan(0);
    expect(mediaCount).toBeGreaterThan(mediaTweets);
  });

  it('does not scrape product links out of tweet text', async () => {
    const fixture = await loadSocialFixture<unknown>('x', 'search');
    const body = structuredClone(fixture.body);
    const first = tweetResults(body)[0];
    expect(first).toBeDefined();
    if (first === undefined) {
      return;
    }

    const legacy = readPath(first, ['legacy']);
    if (!isRecord(legacy)) {
      throw new Error('fixture tweet has no legacy object');
    }

    legacy['full_text'] = 'A ceramic mug from https://example.com/not-an-entity';

    const post = normalize(body).posts[0];
    expect(post?.text).toBe('A ceramic mug from https://example.com/not-an-entity');
    expect(post?.productLinks).toBeUndefined();
  });

  it('omits metrics and publishedAt when the fields are missing, without inventing zeros', async () => {
    const fixture = await loadSocialFixture<unknown>('x', 'search');
    const body = structuredClone(fixture.body);
    const first = tweetResults(body)[0];
    expect(first).toBeDefined();
    if (first === undefined) {
      return;
    }

    const legacy = readPath(first, ['legacy']);
    if (!isRecord(legacy)) {
      throw new Error('fixture tweet has no legacy object');
    }

    delete first['views'];
    delete legacy['favorite_count'];
    delete legacy['retweet_count'];
    delete legacy['reply_count'];
    delete legacy['quote_count'];
    delete legacy['created_at'];

    const result = normalize(body);
    const post = result.posts[0];
    expect(post).toBeDefined();
    expect(result.warnings).toEqual([]);
    expect(post?.metrics).toBeUndefined();
    expect(post?.publishedAt).toBeUndefined();
  });

  it('maps numeric-string views, numeric likes and a parseable created_at', async () => {
    const fixture = await loadSocialFixture<unknown>('x', 'search');
    const body = structuredClone(fixture.body);
    const first = tweetResults(body)[0];
    expect(first).toBeDefined();
    if (first === undefined) {
      return;
    }

    const legacy = readPath(first, ['legacy']);
    if (!isRecord(legacy)) {
      throw new Error('fixture tweet has no legacy object');
    }

    first['views'] = { count: '34567' };
    legacy['favorite_count'] = 12;
    legacy['created_at'] = '2026-12-10T12:34:56.000Z';

    const post = normalize(body).posts[0];
    expect(post?.metrics).toEqual({
      likeCount: 12,
      repostCount: 0,
      commentCount: 0,
      quoteCount: 0,
      viewCount: 34567,
    });
    expect(post?.publishedAt).toBe('2026-12-10T12:34:56.000Z');
  });

  it('warns and returns no records for an unknown response shape', () => {
    const result = normalize({ data: { search_by_raw_query: {} } });

    expect(result.posts).toEqual([]);
    expect(result.comments).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('Unrecognized X SearchTimeline response');
  });
});

describe('createXAdapter detail fixture replay', () => {
  it('normalizes the committed TweetResultByRestId fixture as one enriched post', async () => {
    const fixture = await loadSocialFixture<unknown>('x', 'detail');
    const raw = requireRecord(readPath(fixture.body, ['data', 'tweetResult', 'result']));
    const legacy = legacyOf(raw);
    const user = requireRecord(readPath(raw, ['core', 'user_results', 'result']));
    const media = readPath(raw, ['legacy', 'extended_entities', 'media']);
    const rawMedia = Array.isArray(media) && isRecord(media[0]) ? media[0] : undefined;
    expect(rawMedia).toBeDefined();
    if (rawMedia === undefined) {
      return;
    }

    const pageUrl = statusPageUrl(raw);
    const result = normalize(fixture.body, DETAIL_RESPONSE_URL, pageUrl);

    expect(result.posts).toHaveLength(1);
    expect(result.comments).toEqual([]);
    expect(result.warnings).toEqual([]);

    const post = result.posts[0];
    expect(post).toBeDefined();
    if (post === undefined) {
      return;
    }

    expect(SocialCaptureRecordSchema.safeParse(post).success).toBe(true);
    expect(post.externalId).toBe(raw['rest_id']);
    expect(post.text).toBe(legacy['full_text']);
    expect(post.publishedAt).toBe(new Date(String(legacy['created_at'])).toISOString());
    expect(post.url).toBe(
      `https://x.com/${String(readPath(user, ['core', 'screen_name']))}/status/${String(
        raw['rest_id'],
      )}`,
    );
    expect(post.author).toEqual({
      externalId: user['rest_id'],
      handle: readPath(user, ['core', 'screen_name']),
      displayName: readPath(user, ['core', 'name']),
      avatarUrl: readPath(user, ['avatar', 'image_url']),
      ...(typeof readPath(user, ['profile_bio', 'description']) === 'string' &&
      String(readPath(user, ['profile_bio', 'description'])).trim().length > 0
        ? { bio: readPath(user, ['profile_bio', 'description']) }
        : {}),
      followerCount: readPath(user, ['relationship_counts', 'followers']),
      followingCount: readPath(user, ['relationship_counts', 'following']),
      postCount: readPath(user, ['tweet_counts', 'tweets']),
      isVerified: readPath(user, ['verification', 'verified']),
      joinedAt: new Date(String(readPath(user, ['core', 'created_at']))).toISOString(),
    });
    expect(post.metrics).toEqual({
      likeCount: legacy['favorite_count'],
      repostCount: legacy['retweet_count'],
      commentCount: legacy['reply_count'],
      quoteCount: legacy['quote_count'],
      saveCount: legacy['bookmark_count'],
      ...(typeof readPath(raw, ['views', 'count']) === 'number'
        ? { viewCount: readPath(raw, ['views', 'count']) }
        : {}),
    });
    expect(post.media).toEqual([{ type: 'video', url: expectedVideoUrl(rawMedia) }]);
    expect(post.provenance).toEqual({
      accessMethod: 'user-assisted',
      provider: 'chrome-extension',
      sourceUrl: pageUrl.href,
      capturedAt: CAPTURED_AT,
    });
  });

  it('unwraps TweetWithVisibilityResults and prefers long-form note text', async () => {
    const fixture = await loadSocialFixture<unknown>('x', 'detail');
    const body = structuredClone(fixture.body);
    const data = requireRecord(readPath(body, ['data']));
    const tweetResult = requireRecord(readPath(data, ['tweetResult']));
    const raw = requireRecord(readPath(tweetResult, ['result']));
    const legacy = legacyOf(raw);

    legacy['full_text'] = 'legacy truncated text';
    raw['note_tweet'] = {
      note_tweet_results: { result: { text: 'full long-form note text' } },
    };
    tweetResult['result'] = { tweet: raw };

    const post = normalize(body, DETAIL_RESPONSE_URL, statusPageUrl(raw)).posts[0];
    expect(post?.externalId).toBe(raw['rest_id']);
    expect(post?.text).toBe('full long-form note text');
  });

  it('maps a numeric-string views.count and keeps zero-valued counters', async () => {
    const fixture = await loadSocialFixture<unknown>('x', 'detail');
    const body = structuredClone(fixture.body);
    const raw = requireRecord(readPath(body, ['data', 'tweetResult', 'result']));
    const legacy = legacyOf(raw);

    raw['views'] = { count: '45678' };
    legacy['favorite_count'] = 0;
    legacy['reply_count'] = 0;

    const post = normalize(body, DETAIL_RESPONSE_URL, statusPageUrl(raw)).posts[0];
    expect(post?.metrics).toMatchObject({
      likeCount: 0,
      commentCount: 0,
      viewCount: 45678,
    });
  });

  it('rejects a TweetResultByRestId result for a different status on the page', async () => {
    const fixture = await loadSocialFixture<unknown>('x', 'detail');
    const body = structuredClone(fixture.body);
    const raw = requireRecord(readPath(body, ['data', 'tweetResult', 'result']));
    const requestedStatus = String(raw['rest_id']);
    const legacy = legacyOf(raw);

    // A quoted/embedded tweet fetched on the status page has another id.
    raw['rest_id'] = 'id:quoted-or-embedded';
    legacy['id_str'] = 'id:quoted-or-embedded';

    const result = normalize(
      body,
      DETAIL_RESPONSE_URL,
      new URL(`https://x.com/i/status/${requestedStatus}`),
    );

    expect(result.posts).toEqual([]);
    expect(result.comments).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('TweetResultByRestId');
    expect(result.warnings[0]).toContain('does not match');
  });

  it('drops an over-long text row with a bounded warning instead of throwing', async () => {
    const fixture = await loadSocialFixture<unknown>('x', 'detail');
    const body = structuredClone(fixture.body);
    const raw = requireRecord(readPath(body, ['data', 'tweetResult', 'result']));
    legacyOf(raw)['full_text'] = 'x'.repeat(20_001);

    const result = normalize(body, DETAIL_RESPONSE_URL, statusPageUrl(raw));

    expect(result.posts).toEqual([]);
    expect(result.comments).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('Dropped an invalid X post');
  });

  it('warns and returns no records for an unknown detail shape', () => {
    const result = normalize(
      { data: { tweetResult: { result: { __typename: 'TweetUnavailable' } } } },
      DETAIL_RESPONSE_URL,
    );

    expect(result.posts).toEqual([]);
    expect(result.comments).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('Unrecognized X TweetResultByRestId response');
  });
});

describe('createXAdapter comments fixture replay', () => {
  it('normalizes the focal TweetDetail post and its ten replies', async () => {
    const fixture = await loadSocialFixture<unknown>('x', 'comments');
    const tweets = conversationTweets(fixture.body);
    expect(tweets).toHaveLength(11);

    const focal = tweets[0];
    expect(focal).toBeDefined();
    if (focal === undefined) {
      return;
    }

    const focalLegacy = legacyOf(focal);
    const pageUrl = statusPageUrl(focal);
    const result = normalize(fixture.body, COMMENTS_RESPONSE_URL, pageUrl);

    expect(result.posts).toHaveLength(1);
    expect(result.comments).toHaveLength(10);
    expect(result.warnings).toEqual([]);

    const post = result.posts[0];
    expect(post?.externalId).toBe(focal['rest_id']);
    expect(post?.text).toBe(focalLegacy['full_text']);
    expect(post?.publishedAt).toBe(new Date(String(focalLegacy['created_at'])).toISOString());
    expect(post?.metrics).toEqual({
      likeCount: focalLegacy['favorite_count'],
      repostCount: focalLegacy['retweet_count'],
      commentCount: focalLegacy['reply_count'],
      quoteCount: focalLegacy['quote_count'],
      saveCount: focalLegacy['bookmark_count'],
      ...(typeof readPath(focal, ['views', 'count']) === 'number'
        ? { viewCount: readPath(focal, ['views', 'count']) }
        : {}),
    });

    const allIds = [
      ...result.posts.map((record) => record.externalId),
      ...result.comments.map((comment) => comment.externalId),
    ];
    expect(new Set(allIds).size).toBe(11);

    const repliesById = new Map(
      tweets.slice(1).map((tweet) => [String(tweet['rest_id']), tweet] as const),
    );

    for (const comment of result.comments) {
      expect(SocialCaptureCommentSchema.safeParse(comment).success).toBe(true);
      expect(comment.platform).toBe('x');
      expect(comment.postExternalId).toBe(focal['rest_id']);

      const reply = repliesById.get(comment.externalId);
      expect(reply).toBeDefined();
      if (reply === undefined) {
        continue;
      }

      const replyLegacy = legacyOf(reply);
      const replyUser = requireRecord(readPath(reply, ['core', 'user_results', 'result']));
      expect(comment.text).toBe(replyLegacy['full_text']);
      expect(comment.text).not.toBe(focalLegacy['full_text']);
      expect(comment.publishedAt).toBe(new Date(String(replyLegacy['created_at'])).toISOString());
      expect(comment.author).toEqual({
        externalId: replyUser['rest_id'],
        handle: readPath(replyUser, ['core', 'screen_name']),
        displayName: readPath(replyUser, ['core', 'name']),
        avatarUrl: readPath(replyUser, ['avatar', 'image_url']),
        ...(typeof readPath(replyUser, ['profile_bio', 'description']) === 'string' &&
        String(readPath(replyUser, ['profile_bio', 'description'])).trim().length > 0
          ? { bio: readPath(replyUser, ['profile_bio', 'description']) }
          : {}),
        followerCount: readPath(replyUser, ['relationship_counts', 'followers']),
        followingCount: readPath(replyUser, ['relationship_counts', 'following']),
        postCount: readPath(replyUser, ['tweet_counts', 'tweets']),
        isVerified: readPath(replyUser, ['verification', 'verified']),
        joinedAt: new Date(String(readPath(replyUser, ['core', 'created_at']))).toISOString(),
      });
      expect(comment.metrics).toEqual({
        likeCount: replyLegacy['favorite_count'],
        repostCount: replyLegacy['retweet_count'],
        commentCount: replyLegacy['reply_count'],
        quoteCount: replyLegacy['quote_count'],
        saveCount: replyLegacy['bookmark_count'],
        ...(typeof readPath(reply, ['views', 'count']) === 'number'
          ? { viewCount: readPath(reply, ['views', 'count']) }
          : {}),
      });
      // Every committed reply answers the focal tweet directly, so the thread
      // root is not repeated as a synthetic parent comment.
      expect(replyLegacy['in_reply_to_status_id_str']).toBe(focal['rest_id']);
      expect(comment.parentExternalId).toBeUndefined();
    }
  });

  it('attaches replies to a reply focal tweet and excludes the root and promoted tweets', async () => {
    const fixture = await loadSocialFixture<unknown>('x', 'comments');
    const body = structuredClone(fixture.body);
    const tweets = conversationTweets(body);
    const root = requireTweet(tweets[0]);
    const focal = requireTweet(tweets[1]);
    const direct = requireTweet(tweets[2]);
    const nested = requireTweet(tweets[3]);
    const restOfReplies = tweets.slice(4);
    const focalId = String(focal['rest_id']);

    // The page's tweet is a reply: its conversation id is the root tweet.
    expect(legacyOf(focal)['conversation_id_str']).toBe(root['rest_id']);
    expect(legacyOf(focal)['conversation_id_str']).not.toBe(focalId);

    legacyOf(direct)['in_reply_to_status_id_str'] = focalId;
    legacyOf(nested)['in_reply_to_status_id_str'] = direct['rest_id'];
    for (const reply of restOfReplies) {
      legacyOf(reply)['in_reply_to_status_id_str'] = focalId;
    }

    const entries = mainEntryList(body);
    const promotedEntry = structuredClone(entries[1]);
    const promoted = requireRecord(tweetFromEntry(requireRecord(promotedEntry)));
    const promotedLegacy = legacyOf(promoted);
    promoted['rest_id'] = 'id:promoted-reply';
    promotedLegacy['conversation_id_str'] = 'id:unrelated-promoted';
    delete promotedLegacy['in_reply_to_status_id_str'];
    entries.push(promotedEntry);

    const result = normalize(
      body,
      COMMENTS_RESPONSE_URL,
      new URL(`https://x.com/i/status/${focalId}`),
    );

    expect(result.posts).toHaveLength(1);
    expect(result.posts[0]?.externalId).toBe(focalId);
    expect(result.comments).toHaveLength(9);
    expect(result.comments.every((comment) => comment.postExternalId === focalId)).toBe(true);

    const commentIds = new Set(result.comments.map((comment) => comment.externalId));
    expect(commentIds.has(String(root['rest_id']))).toBe(false);
    expect(commentIds.has('id:promoted-reply')).toBe(false);
    expect(commentIds.has(String(direct['rest_id']))).toBe(true);
    expect(commentIds.has(String(nested['rest_id']))).toBe(true);

    const directComment = result.comments.find(
      (comment) => comment.externalId === direct['rest_id'],
    );
    expect(directComment?.parentExternalId).toBeUndefined();

    const nestedComment = result.comments.find(
      (comment) => comment.externalId === nested['rest_id'],
    );
    expect(nestedComment?.parentExternalId).toBe(direct['rest_id']);
    expect(result.warnings).toEqual([]);
  });

  it('falls back to the focal id when conversation ids are absent', async () => {
    const fixture = await loadSocialFixture<unknown>('x', 'comments');
    const body = structuredClone(fixture.body);
    const tweets = conversationTweets(body);
    const focal = requireTweet(tweets[0]);

    delete legacyOf(focal)['conversation_id_str'];
    for (const reply of tweets.slice(1)) {
      delete legacyOf(reply)['conversation_id_str'];
    }

    const result = normalize(body, COMMENTS_RESPONSE_URL, PAGE_URL);

    expect(result.posts).toHaveLength(1);
    expect(result.comments).toHaveLength(10);
    expect(result.comments.every((comment) => comment.postExternalId === focal['rest_id'])).toBe(
      true,
    );
    expect(result.comments.every((comment) => comment.parentExternalId === undefined)).toBe(true);
  });

  it('links a nested reply to its parent comment and prefers its own note text', async () => {
    const fixture = await loadSocialFixture<unknown>('x', 'comments');
    const body = structuredClone(fixture.body);
    const tweets = conversationTweets(body);
    const parent = tweets[1];
    const reply = tweets[2];
    expect(parent).toBeDefined();
    expect(reply).toBeDefined();
    if (parent === undefined || reply === undefined) {
      return;
    }

    const replyLegacy = legacyOf(reply);
    replyLegacy['in_reply_to_status_id_str'] = parent['rest_id'];
    replyLegacy['full_text'] = 'legacy reply text';
    reply['note_tweet'] = { note_tweet_results: { result: { text: 'note reply text' } } };

    const result = normalize(body, COMMENTS_RESPONSE_URL, statusPageUrl(requireTweet(tweets[0])));
    const comment = result.comments.find((item) => item.externalId === reply['rest_id']);

    expect(comment?.parentExternalId).toBe(parent['rest_id']);
    expect(comment?.text).toBe('note reply text');
  });

  it('dedupes duplicate conversation entries by tweet id', async () => {
    const fixture = await loadSocialFixture<unknown>('x', 'comments');
    const body = structuredClone(fixture.body);
    const entries = mainEntryList(body);
    const duplicate = structuredClone(entries[1]);
    entries.push(duplicate);

    const result = normalize(
      body,
      COMMENTS_RESPONSE_URL,
      statusPageUrl(requireTweet(conversationTweets(body)[0])),
    );

    expect(result.posts).toHaveLength(1);
    expect(result.comments).toHaveLength(10);
    expect(new Set(result.comments.map((comment) => comment.externalId)).size).toBe(10);
    expect(result.warnings).toEqual([]);
  });

  it('omits a promoted tweet from another conversation', async () => {
    const fixture = await loadSocialFixture<unknown>('x', 'comments');
    const body = structuredClone(fixture.body);
    const entries = mainEntryList(body);
    const promotedEntry = structuredClone(entries[1]);
    const promoted = requireRecord(tweetFromEntry(requireRecord(promotedEntry)));
    const promotedLegacy = legacyOf(promoted);

    promoted['rest_id'] = 'id:promoted123';
    promotedLegacy['conversation_id_str'] = 'id:unrelated-conversation';
    delete promotedLegacy['in_reply_to_status_id_str'];
    entries.push(promotedEntry);

    const focal = requireTweet(conversationTweets(body)[0]);
    const result = normalize(body, COMMENTS_RESPONSE_URL, statusPageUrl(focal));

    expect(result.posts).toHaveLength(1);
    expect(result.comments).toHaveLength(10);
    expect(result.comments.some((comment) => comment.externalId === 'id:promoted123')).toBe(false);
  });

  it('skips a TweetDetail response for a different status page', async () => {
    const fixture = await loadSocialFixture<unknown>('x', 'comments');
    const focal = conversationTweets(fixture.body)[0];
    const result = normalize(
      fixture.body,
      COMMENTS_RESPONSE_URL,
      new URL('https://x.com/i/status/id:another-status'),
    );

    expect(focal).toBeDefined();
    expect(result.posts).toEqual([]);
    expect(result.comments).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('is not the conversation for status');
  });

  it('drops a reply without text with a warning and keeps the rest', async () => {
    const fixture = await loadSocialFixture<unknown>('x', 'comments');
    const body = structuredClone(fixture.body);
    const tweets = conversationTweets(body);
    const reply = requireTweet(tweets[1]);
    const legacy = legacyOf(reply);
    delete legacy['full_text'];
    delete reply['note_tweet'];

    const result = normalize(body, COMMENTS_RESPONSE_URL, statusPageUrl(requireTweet(tweets[0])));

    expect(result.posts).toHaveLength(1);
    expect(result.comments).toHaveLength(9);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('Skipped X reply');
  });

  it('warns and returns no records for an unknown comments shape', () => {
    const result = normalize({ data: {} }, COMMENTS_RESPONSE_URL);

    expect(result.posts).toEqual([]);
    expect(result.comments).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('Unrecognized X TweetDetail response');
  });
});

describe('createXAdapter URL rules', () => {
  it('reports search, detail and comments capabilities with adapter version 2', () => {
    const adapter = createXAdapter();

    expect(adapter.platform).toBe('x');
    expect(adapter.version).toBe('2');
    expect(adapter.capabilities).toEqual({
      search: true,
      detail: true,
      comments: true,
    });
  });

  it('recognizes x.com and twitter.com search/detail pages only', () => {
    const adapter = createXAdapter();

    expect(adapter.matchesPage(new URL('https://x.com/search?q=mug'))).toBe('search');
    expect(adapter.matchesPage(new URL('https://www.x.com/search/?q=mug'))).toBe('search');
    expect(adapter.matchesPage(new URL('https://twitter.com/search?q=mug'))).toBe('search');
    expect(adapter.matchesPage(new URL('https://x.com/alice/status/123'))).toBe('detail');
    expect(adapter.matchesPage(new URL('https://mobile.twitter.com/i/status/123'))).toBe('detail');
    expect(adapter.matchesPage(new URL('https://x.com/home'))).toBe('unknown');
    expect(adapter.matchesPage(new URL('https://example.test/search'))).toBe('unknown');
    expect(adapter.matchesPage(new URL('https://notx.com/search'))).toBe('unknown');
  });

  it('builds the live search URL with an encoded query', () => {
    const adapter = createXAdapter();

    expect(adapter.buildSearchUrl('ceramic mug')).toBe(
      'https://x.com/search?q=ceramic%20mug&f=live',
    );
    expect(adapter.buildSearchUrl('mug & cup')).toBe(
      'https://x.com/search?q=mug%20%26%20cup&f=live',
    );
    expect(adapter.buildSearchUrl('   ')).toBeUndefined();
  });

  it('matches exactly the three captured GraphQL operations on https', () => {
    const adapter = createXAdapter();

    expect(adapter.matchesResponse(RESPONSE_URL)).toBe(true);
    expect(adapter.matchesResponse(DETAIL_RESPONSE_URL)).toBe(true);
    expect(adapter.matchesResponse(COMMENTS_RESPONSE_URL)).toBe(true);
    expect(
      adapter.matchesResponse(
        new URL('https://x.com/i/api/graphql/another-id/SearchTimeline?variables=%7B%7D'),
      ),
    ).toBe(true);
    expect(
      adapter.matchesResponse(new URL('https://x.com/i/api/graphql/another-id/SearchTimeline/')),
    ).toBe(true);
    expect(
      adapter.matchesResponse(
        new URL('https://twitter.com/i/api/graphql/a_b-C9/TweetResultByRestId/'),
      ),
    ).toBe(true);
    expect(
      adapter.matchesResponse(new URL('https://mobile.twitter.com/i/api/graphql/JSFu/TweetDetail')),
    ).toBe(true);

    expect(
      adapter.matchesResponse(new URL('https://x.com/i/api/graphql/bad.operation/SearchTimeline')),
    ).toBe(false);
    expect(
      adapter.matchesResponse(
        new URL('https://x.com/i/api/graphql/another-id/SearchTimeline/extra'),
      ),
    ).toBe(false);
    expect(
      adapter.matchesResponse(new URL('https://x.com/i/api/graphql/another-id/UserTweets')),
    ).toBe(false);
    expect(adapter.matchesResponse(new URL('https://x.com/i/api/graphql/TweetDetail'))).toBe(false);
    expect(
      adapter.matchesResponse(new URL('http://x.com/i/api/graphql/another-id/SearchTimeline')),
    ).toBe(false);
    expect(
      adapter.matchesResponse(new URL('https://x.com/i/api/1.1/search/tweets.json?q=mug')),
    ).toBe(false);
    expect(adapter.matchesResponse(new URL('https://x.com/home'))).toBe(false);
    expect(
      adapter.matchesResponse(
        new URL('https://example.test/i/api/graphql/another-id/SearchTimeline'),
      ),
    ).toBe(false);
    expect(
      adapter.matchesResponse(new URL('https://notx.com/i/api/graphql/another-id/SearchTimeline')),
    ).toBe(false);
    expect(
      adapter.matchesResponse(
        new URL('https://x.com.evil.test/i/api/graphql/another-id/SearchTimeline'),
      ),
    ).toBe(false);
    expect(
      adapter.matchesResponse(
        new URL('https://twitter.com.evil.test/i/api/graphql/another-id/SearchTimeline'),
      ),
    ).toBe(false);
  });

  it('warns instead of throwing when a matching URL carries another operation body', async () => {
    const fixture = await loadSocialFixture<unknown>('x', 'detail');
    const result = normalize(fixture.body, RESPONSE_URL, PAGE_URL);

    expect(result.posts).toEqual([]);
    expect(result.comments).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('Unrecognized X SearchTimeline response');
  });
});
