import { createHash } from 'node:crypto';

import {
  SocialCaptureRecordSchema,
  type JsonObject,
  type JsonValue,
  type SocialCaptureAuthor,
  type SocialCaptureMedia,
  type SocialCaptureRecord,
  type SocialContentKind,
  type SocialEngagement,
  type SocialPlatform,
} from '@product-scout/contracts';
import { canonicalizeUrl } from '@product-scout/shared';

import {
  boundSocialText,
  extractHashtags,
  extractMentions,
  normalizeSocialText,
  parseEpochSeconds,
  parseSocialTimestamp,
  SOCIAL_TERM_MAX_CHARS,
  SOCIAL_TERMS_MAX_ENTRIES,
  SOCIAL_TEXT_MAX_CHARS,
  SOCIAL_TITLE_MAX_CHARS,
} from './normalize.ts';

/** Provenance provider written for every Zeeschuimer-derived record. */
export const ZEESCHUIMER_PROVIDER = 'zeeschuimer';

/** Serialized `raw` payload cap from the capture contract. */
export const ZEESCHUIMER_MAX_RAW_CHARS = 20_000;

/** Platforms this importer knows how to map. Anything else fails explicitly. */
export const ZEESCHUIMER_SUPPORTED_PLATFORMS = ['tiktok', 'instagram', 'x', 'pinterest'] as const;

export type ZeeschuimerSupportedPlatform = (typeof ZEESCHUIMER_SUPPORTED_PLATFORMS)[number];

/**
 * Explicit, exact alias table. `twitter` is the only accepted alias and it
 * emits a `PLATFORM_ALIAS` warning. Platform names are never fuzzy-matched.
 */
const PLATFORM_ALIASES: Readonly<Record<string, ZeeschuimerSupportedPlatform>> = {
  twitter: 'x',
};

const CANONICAL_PLATFORMS: ReadonlySet<string> = new Set(ZEESCHUIMER_SUPPORTED_PLATFORMS);

/** TikTok anchor types treated as explicit product links. */
const TIKTOK_PRODUCT_ANCHOR_TYPES: ReadonlySet<string> = new Set([
  'product_link',
  'product',
  'shop',
  'commerce',
]);

export type ZeeschuimerErrorCode =
  | 'INVALID_JSON'
  | 'MISSING_IMPORT_META'
  | 'INVALID_META'
  | 'UNKNOWN_PLATFORM'
  | 'UNSUPPORTED_PAYLOAD_SHAPE'
  | 'MISSING_EXTERNAL_ID'
  | 'MISSING_URL'
  | 'ITEM_ID_MISMATCH'
  | 'MISSING_MEDIA_KIND'
  | 'INVALID_VALUE'
  | 'LINE_TOO_LONG';

export type ZeeschuimerWarningCode =
  | 'PLATFORM_ALIAS'
  | 'MISSING_PUBLISHED_AT'
  | 'MISSING_AUTHOR'
  | 'MISSING_METRICS'
  | 'VALUE_TRUNCATED';

export interface ZeeschuimerWarning {
  code: ZeeschuimerWarningCode;
  message: string;
}

export interface ZeeschuimerMapOptions {
  /** Keep a bounded copy of the platform payload (never `__import_meta`). */
  includeRaw?: boolean;
  /** Override the serialized raw payload cap; defaults to 20,000 characters. */
  maxRawChars?: number;
}

export interface ZeeschuimerMapSuccess {
  ok: true;
  record: SocialCaptureRecord;
  warnings: ZeeschuimerWarning[];
}

export interface ZeeschuimerMapFailure {
  ok: false;
  code: ZeeschuimerErrorCode;
  message: string;
}

export type ZeeschuimerMapResult = ZeeschuimerMapSuccess | ZeeschuimerMapFailure;

interface PlatformMeta {
  platform: ZeeschuimerSupportedPlatform;
  itemId: string;
  timestampCollected: number;
  collectedAt: string;
  /** Canonical meta URL when `source_platform_url` is a valid http(s) URL. */
  metaUrl: string | undefined;
  warnings: ZeeschuimerWarning[];
}

interface MappedDraft {
  kind: SocialContentKind;
  url: string;
  title?: string;
  text?: string;
  language?: string;
  author?: SocialCaptureAuthor;
  publishedAt?: string;
  metrics?: SocialEngagement;
  hashtags?: string[];
  mentions?: string[];
  media?: SocialCaptureMedia[];
  productLinks?: string[];
  attributes?: Record<string, JsonValue>;
}

type DraftOutcome = { ok: true; draft: MappedDraft } | ZeeschuimerMapFailure;

type JsonishObject = Record<string, unknown>;

function failure(code: ZeeschuimerErrorCode, message: string): ZeeschuimerMapFailure {
  return { ok: false, code, message };
}

function isPlainObject(value: unknown): value is JsonishObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asObject(value: unknown): JsonishObject | undefined {
  return isPlainObject(value) ? value : undefined;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function readId(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) {
    return String(value);
  }
  return undefined;
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string'
    ? normalizeSocialText(value, { maxChars: Number.MAX_SAFE_INTEGER })
    : undefined;
}

function readScalarString(value: unknown): string | undefined {
  return typeof value === 'string'
    ? normalizeSocialText(value, {
        maxChars: Number.MAX_SAFE_INTEGER,
        collapseWhitespace: true,
      })
    : undefined;
}

function readNonNegativeInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

function readPositiveInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}

/** Parses a value into a canonical absolute http(s) URL, or `undefined`. */
function toHttpUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    return undefined;
  }
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return undefined;
    }
    return canonicalizeUrl(trimmed);
  } catch {
    return undefined;
  }
}

type MetricKey = keyof SocialEngagement;

function pickMetrics(
  source: JsonishObject | undefined,
  mapping: ReadonlyArray<readonly [field: string, target: MetricKey]>,
): SocialEngagement | undefined {
  if (source === undefined) {
    return undefined;
  }

  const picked: Partial<Record<MetricKey, number>> = {};
  for (const [field, target] of mapping) {
    const value = readNonNegativeInt(source[field]);
    if (value !== undefined) {
      picked[target] = value;
    }
  }

  return Object.keys(picked).length > 0 ? (picked as SocialEngagement) : undefined;
}

function buildAuthor(input: {
  externalId: string | undefined;
  handle?: unknown;
  displayName?: unknown;
  followerCount?: unknown;
}): SocialCaptureAuthor | undefined {
  if (input.externalId === undefined) {
    return undefined;
  }

  const handle = readScalarString(input.handle);
  const displayName = readScalarString(input.displayName);
  const followerCount = readNonNegativeInt(input.followerCount);

  return {
    externalId: input.externalId,
    ...(handle === undefined ? {} : { handle: handle.slice(0, 200) }),
    ...(displayName === undefined ? {} : { displayName: displayName.slice(0, 200) }),
    ...(followerCount === undefined ? {} : { followerCount }),
  };
}

function buildMedia(
  type: SocialCaptureMedia['type'],
  urlValue: unknown,
  widthValue?: unknown,
  heightValue?: unknown,
): SocialCaptureMedia | undefined {
  const url = toHttpUrl(urlValue);
  if (url === undefined) {
    return undefined;
  }
  const width = readPositiveInt(widthValue);
  const height = readPositiveInt(heightValue);
  return {
    type,
    url,
    ...(width === undefined ? {} : { width }),
    ...(height === undefined ? {} : { height }),
  };
}

function parseMeta(raw: unknown): { ok: true; meta: PlatformMeta } | ZeeschuimerMapFailure {
  if (!isPlainObject(raw)) {
    return failure('MISSING_IMPORT_META', 'The line is not a JSON object');
  }

  const metaValue = raw.__import_meta;
  if (!isPlainObject(metaValue)) {
    return failure('MISSING_IMPORT_META', '__import_meta is missing or not an object');
  }

  const warnings: ZeeschuimerWarning[] = [];

  const rawPlatform = metaValue.source_platform;
  if (typeof rawPlatform !== 'string' || rawPlatform.trim().length === 0) {
    return failure('INVALID_META', '__import_meta.source_platform is missing or empty');
  }
  const platformToken = rawPlatform.trim().toLowerCase();
  let platform: ZeeschuimerSupportedPlatform;
  if (CANONICAL_PLATFORMS.has(platformToken)) {
    platform = platformToken as ZeeschuimerSupportedPlatform;
  } else {
    const alias = PLATFORM_ALIASES[platformToken];
    if (alias === undefined) {
      return failure('UNKNOWN_PLATFORM', `Unsupported source_platform: ${platformToken}`);
    }
    platform = alias;
    warnings.push({
      code: 'PLATFORM_ALIAS',
      message: `source_platform "${platformToken}" normalized to "${alias}"`,
    });
  }

  const rawItemId = metaValue.item_id;
  if (rawItemId === undefined || rawItemId === null || rawItemId === '') {
    return failure('MISSING_EXTERNAL_ID', '__import_meta.item_id is missing or empty');
  }
  if (typeof rawItemId !== 'string') {
    return failure('INVALID_META', '__import_meta.item_id must be a string');
  }
  const itemId = rawItemId.trim();
  if (itemId.length === 0) {
    return failure('MISSING_EXTERNAL_ID', '__import_meta.item_id is missing or empty');
  }

  const timestampCollected = metaValue.timestamp_collected;
  const collectedAt = parseEpochSeconds(timestampCollected);
  if (collectedAt === undefined || typeof timestampCollected !== 'number') {
    return failure(
      'INVALID_META',
      '__import_meta.timestamp_collected must be a positive Unix epoch-second integer',
    );
  }

  if (typeof metaValue.source_platform_url !== 'string') {
    return failure('INVALID_META', '__import_meta.source_platform_url is missing or not a string');
  }
  const metaUrl = toHttpUrl(metaValue.source_platform_url);

  return {
    ok: true,
    meta: {
      platform,
      itemId,
      timestampCollected,
      collectedAt,
      metaUrl,
      warnings,
    },
  };
}

function mapTikTok(
  data: JsonishObject,
  meta: PlatformMeta,
  warnings: ZeeschuimerWarning[],
): DraftOutcome {
  const id = readId(data.id);
  if (id === undefined) {
    return failure('UNSUPPORTED_PAYLOAD_SHAPE', 'TikTok payload has no item id');
  }
  if (id !== meta.itemId) {
    return failure('ITEM_ID_MISMATCH', 'TikTok payload id contradicts __import_meta.item_id');
  }

  const authorObject = asObject(data.author);
  const author = buildAuthor({
    externalId: authorObject === undefined ? undefined : readId(authorObject.id),
    handle: authorObject?.uniqueId,
    displayName: authorObject?.nickname,
    followerCount: authorObject?.followerCount,
  });
  if (author === undefined) {
    warnings.push({ code: 'MISSING_AUTHOR', message: 'TikTok item has no author id' });
  }

  const text = readString(data.desc);
  const publishedAt = parseSocialTimestamp(data.createTime, { unit: 'seconds' });
  if (publishedAt === undefined) {
    warnings.push({
      code: 'MISSING_PUBLISHED_AT',
      message: 'TikTok item has no usable createTime',
    });
  }

  const stats = asObject(data.stats);
  const metrics = pickMetrics(stats, [
    ['playCount', 'viewCount'],
    ['diggCount', 'likeCount'],
    ['commentCount', 'commentCount'],
    ['shareCount', 'shareCount'],
    ['collectCount', 'saveCount'],
  ]);
  if (metrics === undefined) {
    warnings.push({ code: 'MISSING_METRICS', message: 'TikTok item has no observed counters' });
  }

  const video = asObject(data.video);
  const media: SocialCaptureMedia[] = [];
  const cover = buildMedia('thumbnail', video?.cover);
  if (cover !== undefined) {
    media.push(cover);
  }
  const dynamicCover = buildMedia('thumbnail', video?.dynamicCover);
  if (dynamicCover !== undefined) {
    media.push(dynamicCover);
  }

  const challengeTerms: string[] = [];
  for (const challenge of asArray(data.challenges)) {
    const title = asObject(challenge)?.title;
    if (typeof title === 'string') {
      challengeTerms.push(title);
    }
  }
  const hashtags = challengeTerms.length > 0 ? challengeTerms : extractHashtags(text);
  const mentions = extractMentions(text);

  const productLinks: string[] = [];
  for (const anchor of asArray(data.anchors)) {
    const object = asObject(anchor);
    if (object === undefined) {
      continue;
    }
    const type = readScalarString(object.type);
    if (type === undefined || !TIKTOK_PRODUCT_ANCHOR_TYPES.has(type)) {
      continue;
    }
    const url = toHttpUrl(object.url);
    if (url !== undefined) {
      productLinks.push(url);
    }
  }

  const attributes: Record<string, JsonValue> = {};
  const duration = readNonNegativeInt(video?.duration);
  if (duration !== undefined) {
    attributes.durationSeconds = duration;
  }
  const music = asObject(data.music);
  const musicTitle = readScalarString(music?.title);
  if (musicTitle !== undefined) {
    attributes.musicTitle = musicTitle;
  }
  const musicAuthor = readScalarString(music?.authorName);
  if (musicAuthor !== undefined) {
    attributes.musicAuthor = musicAuthor;
  }

  const url =
    meta.metaUrl ??
    (author?.handle === undefined
      ? undefined
      : `https://www.tiktok.com/@${author.handle}/video/${id}`);
  if (url === undefined) {
    return failure('MISSING_URL', 'TikTok item has no valid URL or documented permalink fields');
  }

  return {
    ok: true,
    draft: {
      kind: 'short',
      url,
      ...(text === undefined ? {} : { text }),
      ...(author === undefined ? {} : { author }),
      ...(publishedAt === undefined ? {} : { publishedAt }),
      ...(metrics === undefined ? {} : { metrics }),
      ...(hashtags.length === 0 ? {} : { hashtags }),
      ...(mentions.length === 0 ? {} : { mentions }),
      ...(media.length === 0 ? {} : { media }),
      ...(productLinks.length === 0 ? {} : { productLinks }),
      ...(Object.keys(attributes).length === 0 ? {} : { attributes }),
    },
  };
}

function mapInstagram(
  data: JsonishObject,
  meta: PlatformMeta,
  warnings: ZeeschuimerWarning[],
): DraftOutcome {
  const idValue = readId(data.id);
  const pkValue = readId(data.pk);
  if (idValue !== undefined && pkValue !== undefined && idValue !== pkValue) {
    return failure('ITEM_ID_MISMATCH', 'Instagram payload id and pk disagree');
  }
  const id = idValue ?? pkValue;
  if (id === undefined) {
    return failure('UNSUPPORTED_PAYLOAD_SHAPE', 'Instagram payload has no id or pk');
  }
  if (id !== meta.itemId) {
    return failure('ITEM_ID_MISMATCH', 'Instagram payload id contradicts __import_meta.item_id');
  }

  const owner = asObject(data.owner);
  const author = buildAuthor({
    externalId: owner === undefined ? undefined : readId(owner.id),
    handle: owner?.username,
    displayName: owner?.full_name,
  });
  if (author === undefined) {
    warnings.push({ code: 'MISSING_AUTHOR', message: 'Instagram item has no owner id' });
  }

  const caption = asObject(data.caption);
  const text = readString(caption?.text);
  const publishedAt = parseSocialTimestamp(data.taken_at, { unit: 'seconds' });
  if (publishedAt === undefined) {
    warnings.push({
      code: 'MISSING_PUBLISHED_AT',
      message: 'Instagram item has no usable taken_at',
    });
  }

  const metrics = pickMetrics(data, [
    ['like_count', 'likeCount'],
    ['comment_count', 'commentCount'],
  ]);
  if (metrics === undefined) {
    warnings.push({ code: 'MISSING_METRICS', message: 'Instagram item has no observed counters' });
  }

  const media: SocialCaptureMedia[] = [];

  const imageVersions = asObject(data.image_versions2);
  let bestImage: { url: string; width?: number; height?: number; area: number } | undefined;
  for (const candidate of asArray(imageVersions?.candidates)) {
    const object = asObject(candidate);
    if (object === undefined) {
      continue;
    }
    const url = toHttpUrl(object.url);
    if (url === undefined) {
      continue;
    }
    const width = readPositiveInt(object.width);
    const height = readPositiveInt(object.height);
    const area = (width ?? 0) * (height ?? 0);
    if (bestImage === undefined || area > bestImage.area) {
      bestImage = {
        url,
        ...(width === undefined ? {} : { width }),
        ...(height === undefined ? {} : { height }),
        area,
      };
    }
  }
  if (bestImage !== undefined) {
    media.push({
      type: 'image',
      url: bestImage.url,
      ...(bestImage.width === undefined ? {} : { width: bestImage.width }),
      ...(bestImage.height === undefined ? {} : { height: bestImage.height }),
    });
  }

  const videoVersions = asArray(data.video_versions);
  for (const version of videoVersions) {
    const object = asObject(version);
    if (object === undefined) {
      continue;
    }
    const entry = buildMedia('video', object.url, object.width, object.height);
    if (entry !== undefined) {
      media.push(entry);
    }
  }

  const mediaType = data.media_type;
  let kind: SocialContentKind;
  if (mediaType === 1) {
    kind = 'image';
  } else if (mediaType === 2) {
    kind = 'video';
  } else if (videoVersions.length > 0) {
    kind = 'video';
  } else if (bestImage !== undefined) {
    kind = 'image';
  } else {
    return failure(
      'MISSING_MEDIA_KIND',
      'Instagram item has no recognized media_type and no media evidence',
    );
  }

  const hashtags = extractHashtags(text);
  const mentions = extractMentions(text);
  const code = readScalarString(data.code);
  const productType = readScalarString(data.product_type);

  const attributes: Record<string, JsonValue> = {};
  if (typeof mediaType === 'number' && Number.isInteger(mediaType)) {
    attributes.mediaType = mediaType;
  }
  if (productType !== undefined) {
    attributes.productType = productType;
  }
  if (code !== undefined) {
    attributes.shortcode = code;
  }

  const url =
    meta.metaUrl ??
    (code === undefined
      ? undefined
      : productType === 'reel'
        ? `https://www.instagram.com/reel/${code}/`
        : `https://www.instagram.com/p/${code}/`);
  if (url === undefined) {
    return failure('MISSING_URL', 'Instagram item has no valid URL or shortcode');
  }

  return {
    ok: true,
    draft: {
      kind,
      url,
      ...(text === undefined ? {} : { text }),
      ...(author === undefined ? {} : { author }),
      ...(publishedAt === undefined ? {} : { publishedAt }),
      ...(metrics === undefined ? {} : { metrics }),
      ...(hashtags.length === 0 ? {} : { hashtags }),
      ...(mentions.length === 0 ? {} : { mentions }),
      ...(media.length === 0 ? {} : { media }),
      ...(Object.keys(attributes).length === 0 ? {} : { attributes }),
    },
  };
}

function resolveXUser(data: JsonishObject): JsonishObject | undefined {
  if (isPlainObject(data.user)) {
    return data.user;
  }

  const core = asObject(data.core);
  const userResults = core === undefined ? undefined : asObject(core.user_results);
  const result = userResults === undefined ? undefined : asObject(userResults.result);
  if (result === undefined) {
    return undefined;
  }

  const legacy = asObject(result.legacy);
  const restId = readId(result.rest_id);
  if (legacy === undefined) {
    return restId === undefined ? undefined : { id_str: restId };
  }
  return restId === undefined ? legacy : { ...legacy, id_str: readId(legacy.id_str) ?? restId };
}

function xMediaType(value: unknown): SocialCaptureMedia['type'] | undefined {
  const type = readScalarString(value);
  if (type === 'photo') {
    return 'image';
  }
  if (type === 'video' || type === 'animated_gif') {
    return 'video';
  }
  return undefined;
}

function mapX(
  data: JsonishObject,
  meta: PlatformMeta,
  warnings: ZeeschuimerWarning[],
): DraftOutcome {
  const legacy = asObject(data.legacy);

  const restId = readId(data.rest_id);
  const idStr = readId(data.id_str) ?? readId(legacy?.id_str);
  if (restId !== undefined && idStr !== undefined && restId !== idStr) {
    return failure('ITEM_ID_MISMATCH', 'X payload rest_id and id_str disagree');
  }
  const id = restId ?? idStr;
  if (id === undefined) {
    return failure('UNSUPPORTED_PAYLOAD_SHAPE', 'X payload has no rest_id or id_str');
  }
  if (id !== meta.itemId) {
    return failure('ITEM_ID_MISMATCH', 'X payload id contradicts __import_meta.item_id');
  }

  const user = resolveXUser(data);
  const author = buildAuthor({
    externalId: user === undefined ? undefined : readId(user.id_str),
    handle: user?.screen_name,
    displayName: user?.name,
    followerCount: user?.followers_count,
  });
  if (author === undefined) {
    warnings.push({ code: 'MISSING_AUTHOR', message: 'X item has no author id' });
  }

  const text = readString(data.full_text) ?? readString(legacy?.full_text);
  const publishedAt = parseSocialTimestamp(data.created_at ?? legacy?.created_at);
  if (publishedAt === undefined) {
    warnings.push({ code: 'MISSING_PUBLISHED_AT', message: 'X item has no usable created_at' });
  }
  const language = readScalarString(data.lang) ?? readScalarString(legacy?.lang);

  const metrics = pickMetrics(
    {
      favorite_count: data.favorite_count ?? legacy?.favorite_count,
      retweet_count: data.retweet_count ?? legacy?.retweet_count,
      reply_count: data.reply_count ?? legacy?.reply_count,
      quote_count: data.quote_count ?? legacy?.quote_count,
    },
    [
      ['favorite_count', 'likeCount'],
      ['retweet_count', 'repostCount'],
      ['reply_count', 'commentCount'],
      ['quote_count', 'quoteCount'],
    ],
  );
  if (metrics === undefined) {
    warnings.push({ code: 'MISSING_METRICS', message: 'X item has no observed counters' });
  }

  const entities = asObject(data.entities) ?? asObject(legacy?.entities);
  const hashtagTerms: string[] = [];
  for (const entry of asArray(entities?.hashtags)) {
    const term = asObject(entry)?.text;
    if (typeof term === 'string') {
      hashtagTerms.push(term);
    }
  }
  const mentionTerms: string[] = [];
  for (const entry of asArray(entities?.user_mentions)) {
    const term = asObject(entry)?.screen_name;
    if (typeof term === 'string') {
      mentionTerms.push(term);
    }
  }
  const hashtags = hashtagTerms.length > 0 ? hashtagTerms : extractHashtags(text);
  const mentions = mentionTerms.length > 0 ? mentionTerms : extractMentions(text);

  const media: SocialCaptureMedia[] = [];
  const extended = asObject(data.extended_entities) ?? asObject(legacy?.extended_entities);
  for (const entry of asArray(extended?.media)) {
    const object = asObject(entry);
    if (object === undefined) {
      continue;
    }
    const type = xMediaType(object.type);
    if (type === undefined) {
      continue;
    }
    const sizes = asObject(object.sizes);
    const large = asObject(sizes?.large);
    const mediaEntry = buildMedia(
      type,
      object.media_url_https ?? object.media_url,
      large?.w,
      large?.h,
    );
    if (mediaEntry !== undefined) {
      media.push(mediaEntry);
    }
  }

  const url =
    meta.metaUrl ??
    (author?.handle === undefined ? undefined : `https://x.com/${author.handle}/status/${id}`);
  if (url === undefined) {
    return failure('MISSING_URL', 'X item has no valid URL or screen_name');
  }

  return {
    ok: true,
    draft: {
      kind: 'post',
      url,
      ...(text === undefined ? {} : { text }),
      ...(language === undefined ? {} : { language }),
      ...(author === undefined ? {} : { author }),
      ...(publishedAt === undefined ? {} : { publishedAt }),
      ...(metrics === undefined ? {} : { metrics }),
      ...(hashtags.length === 0 ? {} : { hashtags }),
      ...(mentions.length === 0 ? {} : { mentions }),
      ...(media.length === 0 ? {} : { media }),
    },
  };
}

function mapPinterest(
  data: JsonishObject,
  meta: PlatformMeta,
  warnings: ZeeschuimerWarning[],
): DraftOutcome {
  const id = readId(data.id);
  if (id === undefined) {
    return failure('UNSUPPORTED_PAYLOAD_SHAPE', 'Pinterest payload has no id');
  }
  if (id !== meta.itemId) {
    return failure('ITEM_ID_MISMATCH', 'Pinterest payload id contradicts __import_meta.item_id');
  }

  const pinner = asObject(data.pinner);
  const author = buildAuthor({
    externalId: pinner === undefined ? undefined : readId(pinner.id),
    handle: pinner?.username,
    displayName: pinner?.full_name,
  });
  if (author === undefined) {
    warnings.push({ code: 'MISSING_AUTHOR', message: 'Pinterest item has no pinner id' });
  }

  const title = readString(data.title);
  const text = readString(data.description);
  const publishedAt = parseSocialTimestamp(data.created_at);
  if (publishedAt === undefined) {
    warnings.push({
      code: 'MISSING_PUBLISHED_AT',
      message: 'Pinterest item has no usable created_at',
    });
  }

  const reactionCount = readNonNegativeInt(data.reaction_count);
  const metrics = pickMetrics(
    {
      save_count: data.save_count,
      reaction_count: data.reaction_count,
      comment_count: data.comment_count,
    },
    [
      ['save_count', 'saveCount'],
      ['reaction_count', 'likeCount'],
      ['comment_count', 'commentCount'],
    ],
  );
  if (metrics === undefined) {
    warnings.push({ code: 'MISSING_METRICS', message: 'Pinterest item has no observed counters' });
  }

  const images = asObject(data.images);
  const orig = asObject(images?.orig);
  const fallback = asObject(images?.['236x']);
  const media: SocialCaptureMedia[] = [];
  const imageEntry =
    buildMedia('image', orig?.url, orig?.width, orig?.height) ??
    buildMedia('thumbnail', fallback?.url, fallback?.width, fallback?.height);
  if (imageEntry !== undefined) {
    media.push(imageEntry);
  }

  const productLinks: string[] = [];
  const link = toHttpUrl(data.link);
  if (link !== undefined) {
    productLinks.push(link);
  }

  const hashtags = extractHashtags(text ?? title);
  const mentions = extractMentions(text ?? title);

  const attributes: Record<string, JsonValue> = {};
  const board = asObject(data.board);
  const boardId = readScalarString(board?.id);
  const boardName = readScalarString(board?.name);
  if (boardId !== undefined) {
    attributes.boardId = boardId;
  }
  if (boardName !== undefined) {
    attributes.boardName = boardName;
  }
  if (reactionCount !== undefined) {
    attributes.reactionCount = reactionCount;
  }

  const url = meta.metaUrl ?? `https://www.pinterest.com/pin/${id}/`;

  return {
    ok: true,
    draft: {
      kind: 'pin',
      url,
      ...(title === undefined ? {} : { title }),
      ...(text === undefined ? {} : { text }),
      ...(author === undefined ? {} : { author }),
      ...(publishedAt === undefined ? {} : { publishedAt }),
      ...(metrics === undefined ? {} : { metrics }),
      ...(hashtags.length === 0 ? {} : { hashtags }),
      ...(mentions.length === 0 ? {} : { mentions }),
      ...(media.length === 0 ? {} : { media }),
      ...(productLinks.length === 0 ? {} : { productLinks }),
      ...(Object.keys(attributes).length === 0 ? {} : { attributes }),
    },
  };
}

function finalizeTerms(
  values: string[] | undefined,
  prefix: '#' | '@',
  label: 'hashtags' | 'mentions',
  warnings: ZeeschuimerWarning[],
): string[] | undefined {
  if (values === undefined || values.length === 0) {
    return undefined;
  }

  const seen = new Set<string>();
  const terms: string[] = [];
  let truncated = false;

  for (const value of values) {
    let term = normalizeSocialText(value, {
      maxChars: SOCIAL_TERM_MAX_CHARS * 5,
      collapseWhitespace: true,
    });
    if (term === undefined) {
      continue;
    }
    while (term.startsWith(prefix)) {
      term = term.slice(1).trim();
    }
    if (term.length === 0) {
      continue;
    }
    if (term.length > SOCIAL_TERM_MAX_CHARS) {
      term = term.slice(0, SOCIAL_TERM_MAX_CHARS);
      truncated = true;
    }
    const key = term.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    terms.push(term);
    if (terms.length >= SOCIAL_TERMS_MAX_ENTRIES) {
      truncated = true;
      break;
    }
  }

  if (truncated) {
    warnings.push({
      code: 'VALUE_TRUNCATED',
      message: `${label} were truncated to the contract limits`,
    });
  }

  return terms.length === 0 ? undefined : terms;
}

function finalizeMedia(
  values: SocialCaptureMedia[] | undefined,
  warnings: ZeeschuimerWarning[],
): SocialCaptureMedia[] | undefined {
  if (values === undefined || values.length === 0) {
    return undefined;
  }

  const seen = new Set<string>();
  const media: SocialCaptureMedia[] = [];
  for (const value of values) {
    const url = toHttpUrl(value.url);
    if (url === undefined || seen.has(url)) {
      continue;
    }
    seen.add(url);
    media.push({ ...value, url });
    if (media.length >= 20) {
      break;
    }
  }

  if (values.length > media.length) {
    warnings.push({ code: 'VALUE_TRUNCATED', message: 'media were truncated or deduplicated' });
  }

  return media.length === 0 ? undefined : media;
}

function finalizeUrls(
  values: string[] | undefined,
  warnings: ZeeschuimerWarning[],
): string[] | undefined {
  if (values === undefined || values.length === 0) {
    return undefined;
  }

  const seen = new Set<string>();
  const urls: string[] = [];
  for (const value of values) {
    const url = toHttpUrl(value);
    if (url === undefined || seen.has(url)) {
      continue;
    }
    seen.add(url);
    urls.push(url);
    if (urls.length >= 20) {
      break;
    }
  }

  if (values.length > urls.length) {
    warnings.push({
      code: 'VALUE_TRUNCATED',
      message: 'product links were truncated or deduplicated',
    });
  }

  return urls.length === 0 ? undefined : urls;
}

function finalizeAttributes(value: Record<string, JsonValue> | undefined): JsonObject | undefined {
  if (value === undefined) {
    return undefined;
  }
  const entries = Object.entries(value).filter(([, entry]) => entry !== undefined);
  if (entries.length === 0) {
    return undefined;
  }
  return Object.fromEntries(entries) as JsonObject;
}

function boundedRaw(
  data: JsonishObject,
  maxChars: number,
  warnings: ZeeschuimerWarning[],
): JsonValue | undefined {
  try {
    const serialized = JSON.stringify(data);
    if (serialized === undefined) {
      return undefined;
    }
    if (serialized.length > maxChars) {
      warnings.push({
        code: 'VALUE_TRUNCATED',
        message: `raw payload exceeded ${maxChars} characters and was omitted`,
      });
      return undefined;
    }
    const parsed: unknown = JSON.parse(serialized);
    return typeof parsed === 'object' && parsed !== null ? (parsed as JsonValue) : undefined;
  } catch {
    warnings.push({
      code: 'VALUE_TRUNCATED',
      message: 'raw payload was not serializable and was omitted',
    });
    return undefined;
  }
}

/** Deterministic capture id: sha256 of platform + item id + collection time. */
export function buildZeeschuimerCaptureId(
  platform: SocialPlatform,
  itemId: string,
  timestampCollected: number,
): string {
  const digest = createHash('sha256')
    .update(`${platform}\u0000${itemId}\u0000${timestampCollected}`)
    .digest('hex');
  return `capture-${digest.slice(0, 32)}`;
}

function finalizeRecord(
  meta: PlatformMeta,
  data: JsonishObject,
  draft: MappedDraft,
  warnings: ZeeschuimerWarning[],
  options: ZeeschuimerMapOptions,
): ZeeschuimerMapResult {
  const text = boundSocialText(draft.text, { maxChars: SOCIAL_TEXT_MAX_CHARS });
  if (text.truncated) {
    warnings.push({ code: 'VALUE_TRUNCATED', message: 'text was truncated to the contract limit' });
  }

  const title = boundSocialText(draft.title, { maxChars: SOCIAL_TITLE_MAX_CHARS });
  if (title.truncated) {
    warnings.push({
      code: 'VALUE_TRUNCATED',
      message: 'title was truncated to the contract limit',
    });
  }

  const language = boundSocialText(draft.language, {
    maxChars: 16,
    collapseWhitespace: true,
  });
  if (language.truncated) {
    warnings.push({
      code: 'VALUE_TRUNCATED',
      message: 'language was truncated to the contract limit',
    });
  }

  const hashtags = finalizeTerms(draft.hashtags, '#', 'hashtags', warnings);
  const mentions = finalizeTerms(draft.mentions, '@', 'mentions', warnings);
  const media = finalizeMedia(draft.media, warnings);
  const productLinks = finalizeUrls(draft.productLinks, warnings);
  const attributes = finalizeAttributes(draft.attributes);
  const raw =
    options.includeRaw === true
      ? boundedRaw(data, options.maxRawChars ?? ZEESCHUIMER_MAX_RAW_CHARS, warnings)
      : undefined;

  const record: SocialCaptureRecord = {
    schemaVersion: 1,
    captureId: buildZeeschuimerCaptureId(meta.platform, meta.itemId, meta.timestampCollected),
    platform: meta.platform,
    externalId: meta.itemId,
    kind: draft.kind,
    url: draft.url,
    ...(title.text === undefined ? {} : { title: title.text }),
    ...(text.text === undefined ? {} : { text: text.text }),
    ...(language.text === undefined ? {} : { language: language.text }),
    ...(draft.author === undefined ? {} : { author: draft.author }),
    ...(draft.publishedAt === undefined ? {} : { publishedAt: draft.publishedAt }),
    ...(draft.metrics === undefined ? {} : { metrics: draft.metrics }),
    ...(hashtags === undefined ? {} : { hashtags }),
    ...(mentions === undefined ? {} : { mentions }),
    ...(media === undefined ? {} : { media }),
    ...(productLinks === undefined ? {} : { productLinks }),
    ...(attributes === undefined ? {} : { attributes }),
    provenance: {
      accessMethod: 'user-assisted',
      provider: ZEESCHUIMER_PROVIDER,
      sourceUrl: draft.url,
      authState: 'unknown',
      capturedAt: meta.collectedAt,
    },
    ...(raw === undefined ? {} : { raw }),
  };

  const parsed = SocialCaptureRecordSchema.safeParse(record);
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map((issue) => issue.path.join('.')))]
      .filter((field) => field.length > 0)
      .slice(0, 10)
      .join(', ');
    return failure(
      'INVALID_VALUE',
      fields.length > 0
        ? `Mapped record failed contract validation (${fields})`
        : 'Mapped record failed contract validation',
    );
  }

  return { ok: true, record: parsed.data, warnings };
}

/**
 * Maps one `{ data, __import_meta }` NDJSON line to a `SocialCaptureRecord`.
 *
 * Only the four documented platform shapes are recognized. Missing identity,
 * URLs or media kind fail explicitly; nothing is fabricated. Duplicate
 * observations are mapped deterministically here and deduplicated by the
 * ingest service.
 */
export function mapZeeschuimerRecord(
  raw: unknown,
  options: ZeeschuimerMapOptions = {},
): ZeeschuimerMapResult {
  const parsedMeta = parseMeta(raw);
  if (!parsedMeta.ok) {
    return parsedMeta;
  }
  const { meta } = parsedMeta;

  if (!isPlainObject(raw)) {
    return failure('MISSING_IMPORT_META', 'The line is not a JSON object');
  }

  const data = asObject(raw.data);
  if (data === undefined) {
    return failure('UNSUPPORTED_PAYLOAD_SHAPE', 'Line has no documented "data" payload object');
  }

  const warnings = [...meta.warnings];
  let outcome: DraftOutcome;
  switch (meta.platform) {
    case 'tiktok':
      outcome = mapTikTok(data, meta, warnings);
      break;
    case 'instagram':
      outcome = mapInstagram(data, meta, warnings);
      break;
    case 'x':
      outcome = mapX(data, meta, warnings);
      break;
    case 'pinterest':
      outcome = mapPinterest(data, meta, warnings);
      break;
  }

  if (!outcome.ok) {
    return outcome;
  }

  return finalizeRecord(meta, data, outcome.draft, warnings, options);
}
