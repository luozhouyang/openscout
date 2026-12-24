import { z } from 'zod';

import {
  ConfidenceSchema,
  IdSchema,
  IsoDateSchema,
  JsonObjectSchema,
  NonNegativeIntSchema,
  ScoreSchema,
  UrlSchema,
} from '../schemas/primitives.ts';
import { AuthStateSchema } from './auth.ts';

/** Source platform that produced a social post, comment or trend point. */
export const SocialPlatformSchema = z.enum([
  'tiktok',
  'pinterest',
  'reddit',
  'instagram',
  'youtube',
  'x',
]);

export type SocialPlatform = z.infer<typeof SocialPlatformSchema>;

/** Shape of the captured content, independent of the platform. */
export const SocialContentKindSchema = z.enum(['video', 'short', 'image', 'pin', 'post', 'thread']);

export type SocialContentKind = z.infer<typeof SocialContentKindSchema>;

/** How the data left the platform: official API, authorized provider or user-assisted capture. */
export const SocialAccessMethodSchema = z.enum([
  'official-api',
  'authorized-provider',
  'user-assisted',
]);

export type SocialAccessMethod = z.infer<typeof SocialAccessMethodSchema>;

export const SocialAuthorSchema = z.object({
  platformId: SocialPlatformSchema,
  externalId: z.string().min(1),
  handle: z.string().max(200).optional(),
  displayName: z.string().max(200).optional(),
  avatarUrl: UrlSchema.optional(),
  bio: z.string().max(2_000).optional(),
  profileUrl: UrlSchema.optional(),
  followerCount: NonNegativeIntSchema.optional(),
  followingCount: NonNegativeIntSchema.optional(),
  postCount: NonNegativeIntSchema.optional(),
  isVerified: z.boolean().optional(),
  joinedAt: IsoDateSchema.optional(),
});

export type SocialAuthor = z.infer<typeof SocialAuthorSchema>;

/** Platform-native interaction counters. Never normalized across platforms. */
export const SocialEngagementSchema = z.object({
  viewCount: z.number().int().nonnegative().optional(),
  likeCount: z.number().int().nonnegative().optional(),
  commentCount: z.number().int().nonnegative().optional(),
  shareCount: z.number().int().nonnegative().optional(),
  saveCount: z.number().int().nonnegative().optional(),
  repostCount: z.number().int().nonnegative().optional(),
  quoteCount: z.number().int().nonnegative().optional(),
  /** Reddit score. */
  score: z.number().int().optional(),
  /** Reddit upvote ratio, 0–1. */
  upvoteRatio: z.number().min(0).max(1).optional(),
});

export type SocialEngagement = z.infer<typeof SocialEngagementSchema>;

export const SocialMediaSchema = z.object({
  type: z.enum(['image', 'video', 'thumbnail']),
  url: UrlSchema,
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  altText: z.string().max(500).optional(),
});

export type SocialMedia = z.infer<typeof SocialMediaSchema>;

/** Where a record came from. Never contains tokens, cookies or internal API URLs. */
export const SocialProvenanceSchema = z.object({
  accessMethod: SocialAccessMethodSchema,
  providerId: z.string().min(1).optional(),
  sourceUrl: UrlSchema.optional(),
  apiEndpoint: UrlSchema.optional(),
  authState: AuthStateSchema.optional(),
  collectedAt: IsoDateSchema,
});

export type SocialProvenance = z.infer<typeof SocialProvenanceSchema>;

export const SocialPostSchema = z.object({
  id: IdSchema,
  platformId: SocialPlatformSchema,
  externalId: z.string().min(1),
  kind: SocialContentKindSchema,
  url: UrlSchema,
  title: z.string().max(500).optional(),
  text: z.string().max(20_000).optional(),
  language: z.string().max(16).optional(),
  author: SocialAuthorSchema.optional(),
  hashtags: z.array(z.string().max(100)).max(100),
  mentions: z.array(z.string().max(100)).max(100),
  media: z.array(SocialMediaSchema).max(20),
  productLinks: z.array(UrlSchema).max(20),
  engagement: SocialEngagementSchema,
  publishedAt: IsoDateSchema.optional(),
  provenance: SocialProvenanceSchema,
  /** Duplicate, bot-like, low-quality or otherwise filtered content markers. */
  qualityFlags: z.array(z.string().max(50)).max(20),
  /** Platform-specific fields; the methodology must document their meaning. */
  attributes: JsonObjectSchema,
});

export type SocialPost = z.infer<typeof SocialPostSchema>;

export const SocialCommentSchema = z.object({
  id: IdSchema,
  postId: IdSchema,
  platformId: SocialPlatformSchema,
  externalId: z.string().min(1),
  parentId: IdSchema.optional(),
  text: z.string(),
  author: SocialAuthorSchema.optional(),
  engagement: SocialEngagementSchema,
  publishedAt: IsoDateSchema.optional(),
  provenance: SocialProvenanceSchema,
});

export type SocialComment = z.infer<typeof SocialCommentSchema>;

export const SocialTrendKindSchema = z.enum(['hashtag', 'keyword', 'topic', 'sound']);

export type SocialTrendKind = z.infer<typeof SocialTrendKindSchema>;

export const SocialTrendGranularitySchema = z.enum(['day', 'week', 'month']);

export type SocialTrendGranularity = z.infer<typeof SocialTrendGranularitySchema>;

export const SocialTrendPointSchema = z.object({
  platformId: SocialPlatformSchema,
  provider: z.string().min(1).optional(),
  term: z.string().min(1).max(200),
  kind: SocialTrendKindSchema,
  region: z.string().max(16).optional(),
  granularity: SocialTrendGranularitySchema.optional(),
  observedAt: IsoDateSchema,
  rank: z.number().int().positive().optional(),
  /** Relative index or heat value, not an absolute search volume. */
  value: z.number().nonnegative().optional(),
  changePct: z.number().optional(),
  provenance: SocialProvenanceSchema,
});

export type SocialTrendPoint = z.infer<typeof SocialTrendPointSchema>;

export const SocialSignalSubjectTypeSchema = z.enum([
  'listing',
  'product',
  'niche',
  'keyword',
  'opportunity',
  'category',
]);

export type SocialSignalSubjectType = z.infer<typeof SocialSignalSubjectTypeSchema>;

export const SocialSignalTypeSchema = z.enum([
  'demand',
  'pain_point',
  'visual_trend',
  'product_review',
  'sentiment',
  'viral_momentum',
  'creator_attention',
]);

export type SocialSignalType = z.infer<typeof SocialSignalTypeSchema>;

/** A signal can be platform-specific or a cross-platform aggregate ('*'). */
export const SocialSignalPlatformSchema = z.union([SocialPlatformSchema, z.literal('*')]);

export type SocialSignalPlatform = z.infer<typeof SocialSignalPlatformSchema>;

/** Derived conclusion about a subject. Missing scores stay absent; 0 is a real score. */
export const SocialSignalSchema = z.object({
  id: IdSchema,
  subjectType: SocialSignalSubjectTypeSchema,
  subjectId: IdSchema,
  platformId: SocialSignalPlatformSchema,
  signalType: SocialSignalTypeSchema,
  score: ScoreSchema.optional(),
  confidence: ConfidenceSchema,
  sampleSize: z.number().int().nonnegative(),
  window: z.object({
    from: IsoDateSchema,
    to: IsoDateSchema,
  }),
  evidenceIds: z.array(IdSchema),
  methodology: z.string().min(1),
  version: z.string().min(1),
  computedAt: IsoDateSchema,
});

export type SocialSignal = z.infer<typeof SocialSignalSchema>;
