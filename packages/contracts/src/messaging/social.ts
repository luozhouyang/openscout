import { z } from 'zod';

import {
  IdSchema,
  IsoDateSchema,
  JsonObjectSchema,
  JsonValueSchema,
  UrlSchema,
} from '../schemas/primitives.ts';
import { AuthStateSchema } from '../domain/auth.ts';
import {
  SocialAccessMethodSchema,
  SocialContentKindSchema,
  SocialEngagementSchema,
  SocialPlatformSchema,
} from '../domain/social.ts';

/** Maximum serialized size of the optional audit payload on a capture record. */
export const SOCIAL_CAPTURE_RAW_MAX_CHARS = 20_000;

/** Maximum number of records a single capture batch may carry. */
export const SOCIAL_CAPTURE_BATCH_MAX_RECORDS = 100;

/** Maximum number of warnings a capture batch may carry. */
export const SOCIAL_CAPTURE_BATCH_MAX_WARNINGS = 50;

export const SocialCaptureAuthorSchema = z.object({
  externalId: z.string().min(1),
  handle: z.string().max(200).optional(),
  displayName: z.string().max(200).optional(),
  followerCount: z.number().int().nonnegative().optional(),
});

export type SocialCaptureAuthor = z.infer<typeof SocialCaptureAuthorSchema>;

export const SocialCaptureMediaSchema = z.object({
  type: z.enum(['image', 'video', 'thumbnail']),
  url: UrlSchema,
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
});

export type SocialCaptureMedia = z.infer<typeof SocialCaptureMediaSchema>;

/**
 * Provenance carried by the extension and by exported NDJSON imports.
 *
 * The provider stays a free identifier because a record may originate from the
 * Chrome extension or from a Zeeschuimer export; both are user-assisted.
 */
export const SocialCaptureProvenanceSchema = z.object({
  accessMethod: SocialAccessMethodSchema,
  provider: z.string().min(1),
  sourceUrl: UrlSchema,
  authState: AuthStateSchema.optional(),
  capturedAt: IsoDateSchema,
});

export type SocialCaptureProvenance = z.infer<typeof SocialCaptureProvenanceSchema>;

const boundedRawSchema = JsonValueSchema.refine(
  (value) => {
    try {
      return JSON.stringify(value).length <= SOCIAL_CAPTURE_RAW_MAX_CHARS;
    } catch {
      return false;
    }
  },
  { message: `raw payload must serialize to at most ${SOCIAL_CAPTURE_RAW_MAX_CHARS} characters` },
);

/** Source-level normalized record shared by the extension and daemon importers. */
export const SocialCaptureRecordSchema = z.object({
  schemaVersion: z.literal(1),
  captureId: IdSchema,
  platform: SocialPlatformSchema,
  externalId: z.string().min(1),
  kind: SocialContentKindSchema,
  url: UrlSchema,
  title: z.string().max(500).optional(),
  text: z.string().max(20_000).optional(),
  language: z.string().max(16).optional(),
  author: SocialCaptureAuthorSchema.optional(),
  publishedAt: IsoDateSchema.optional(),
  metrics: SocialEngagementSchema.optional(),
  hashtags: z.array(z.string().max(100)).max(100).optional(),
  mentions: z.array(z.string().max(100)).max(100).optional(),
  media: z.array(SocialCaptureMediaSchema).max(20).optional(),
  productLinks: z.array(UrlSchema).max(20).optional(),
  attributes: JsonObjectSchema.optional(),
  provenance: SocialCaptureProvenanceSchema,
  /** Bounded raw payload kept for audit/replay; never the default full response. */
  raw: boundedRawSchema.optional(),
});

export type SocialCaptureRecord = z.infer<typeof SocialCaptureRecordSchema>;

export const SocialCaptureBatchSchema = z.object({
  batchId: IdSchema,
  records: z.array(SocialCaptureRecordSchema).min(1).max(SOCIAL_CAPTURE_BATCH_MAX_RECORDS),
  done: z.boolean(),
  warnings: z.array(z.string().max(500)).max(SOCIAL_CAPTURE_BATCH_MAX_WARNINGS),
  capturedAt: IsoDateSchema,
});

export type SocialCaptureBatch = z.infer<typeof SocialCaptureBatchSchema>;
