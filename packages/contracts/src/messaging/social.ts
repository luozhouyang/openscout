import { z } from 'zod';

import {
  IdSchema,
  IsoDateSchema,
  JsonObjectSchema,
  JsonValueSchema,
  NonNegativeIntSchema,
  UrlSchema,
} from '../schemas/primitives.ts';
import { AuthStateSchema } from '../domain/auth.ts';
import {
  SocialAccessMethodSchema,
  SocialContentKindSchema,
  SocialEngagementSchema,
  SocialPlatformSchema,
  SocialSignalSubjectTypeSchema,
} from '../domain/social.ts';

/** Maximum serialized size of the optional audit payload on a capture record. */
export const SOCIAL_CAPTURE_RAW_MAX_CHARS = 20_000;

/** Maximum number of records a single capture batch may carry. */
export const SOCIAL_CAPTURE_BATCH_MAX_RECORDS = 100;

/** Maximum number of warnings a capture batch may carry. */
export const SOCIAL_CAPTURE_BATCH_MAX_WARNINGS = 50;

/** Maximum number of comments a single capture batch payload may carry. */
export const SOCIAL_CAPTURE_BATCH_MAX_COMMENTS = 500;

/** Daemon → extension capture task envelope type. */
export const SOCIAL_CAPTURE_TASK_ENVELOPE_TYPE = 'social.capture.task';

/** Extension → daemon capture batch envelope type. */
export const SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE = 'social.capture.batch';

/** Daemon → extension batch acknowledgement envelope type. */
export const SOCIAL_CAPTURE_ACK_ENVELOPE_TYPE = 'social.capture.ack';

/** Extension → daemon task status envelope type. */
export const SOCIAL_CAPTURE_STATUS_ENVELOPE_TYPE = 'social.capture.status';

/** Daemon → extension task cancellation envelope type. */
export const SOCIAL_CAPTURE_CANCEL_ENVELOPE_TYPE = 'social.capture.cancel';

/** Daemon → extension user-assisted session start request envelope type. */
export const SOCIAL_CAPTURE_SESSION_REQUEST_ENVELOPE_TYPE = 'social.capture.session.request';

/**
 * One desktop request to start a user-assisted session.
 *
 * The desktop resolves the keyword subject first (the extension cannot create
 * one), then asks the extension to request host access from a user gesture and
 * arm the active social tab. The extension generates the session id.
 */
export const SocialCaptureSessionRequestSchema = z.object({
  requestId: IdSchema,
  platform: SocialPlatformSchema,
  query: z.string().trim().min(1).max(200),
  subject: z.object({ type: SocialSignalSubjectTypeSchema, id: IdSchema }),
  caps: z
    .object({
      maxItems: z.number().int().min(1).max(100).optional(),
      maxPages: z.number().int().min(1).max(20).optional(),
      maxCommentsPerPost: z.number().int().min(1).max(100).optional(),
      maxComments: z.number().int().min(1).max(500).optional(),
    })
    .optional(),
});

export type SocialCaptureSessionRequest = z.infer<typeof SocialCaptureSessionRequestSchema>;

export const SocialCaptureAuthorSchema = z.object({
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

export type SocialCaptureAuthor = z.infer<typeof SocialCaptureAuthorSchema>;

export const SocialCaptureMediaSchema = z.object({
  type: z.enum(['image', 'video', 'thumbnail']),
  url: UrlSchema,
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
});

export type SocialCaptureMedia = z.infer<typeof SocialCaptureMediaSchema>;

/**
 * Provenance carried by the capture batch.
 *
 * The provider stays a free identifier so a future capture channel can be
 * added without changing the contract; today every record comes from the
 * Chrome extension and is user-assisted.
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

/** Source-level normalized record carried through the extension capture pipeline. */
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

/**
 * Wire-level comment captured alongside a post. Unlike the domain
 * `SocialCommentSchema`, this shape identifies its post by external id because
 * the extension does not know internal daemon ids.
 */
export const SocialCaptureCommentSchema = z.object({
  schemaVersion: z.literal(1),
  captureId: IdSchema,
  platform: SocialPlatformSchema,
  postExternalId: z.string().min(1),
  externalId: z.string().min(1),
  parentExternalId: z.string().min(1).optional(),
  text: z.string().min(1).max(20_000),
  language: z.string().max(16).optional(),
  author: SocialCaptureAuthorSchema.optional(),
  metrics: SocialEngagementSchema.optional(),
  publishedAt: IsoDateSchema.optional(),
  provenance: SocialCaptureProvenanceSchema,
});

export type SocialCaptureComment = z.infer<typeof SocialCaptureCommentSchema>;

export const SocialCaptureTaskTargetSchema = z.union([
  z.object({ kind: z.literal('search'), query: z.string().trim().min(1).max(200) }),
  z.object({ kind: z.literal('url'), url: UrlSchema }),
]);

export type SocialCaptureTaskTarget = z.infer<typeof SocialCaptureTaskTargetSchema>;

/** Capture task requested by the daemon and executed by the extension. */
export const SocialCaptureTaskSchema = z.object({
  taskId: IdSchema,
  platform: SocialPlatformSchema,
  target: SocialCaptureTaskTargetSchema,
  depth: z.enum(['posts', 'posts_metrics', 'posts_metrics_comments']),
  maxItems: z.number().int().min(1).max(100).optional(),
  maxPages: z.number().int().min(1).max(5).optional(),
  maxDetailPosts: z.number().int().min(1).max(30).optional(),
  maxCommentsPerPost: z.number().int().min(1).max(100).optional(),
  maxComments: z.number().int().min(1).max(500).optional(),
  subject: z.object({ type: SocialSignalSubjectTypeSchema, id: IdSchema }).optional(),
  window: z.object({ from: IsoDateSchema, to: IsoDateSchema }).optional(),
});

export type SocialCaptureTask = z.infer<typeof SocialCaptureTaskSchema>;

/**
 * Wire-level capture batch. Unlike the queue-only `SocialCaptureBatchSchema`,
 * this shape may carry comments and may be empty when it is a done marker.
 */
export const SocialCaptureBatchPayloadSchema = z
  .object({
    batchId: IdSchema,
    taskId: IdSchema.optional(),
    sessionId: IdSchema.optional(),
    platform: SocialPlatformSchema,
    mode: z.enum(['task', 'session']),
    batchIndex: z.number().int().nonnegative(),
    records: z.array(SocialCaptureRecordSchema).max(SOCIAL_CAPTURE_BATCH_MAX_RECORDS),
    comments: z.array(SocialCaptureCommentSchema).max(SOCIAL_CAPTURE_BATCH_MAX_COMMENTS).optional(),
    done: z.boolean(),
    warnings: z.array(z.string().max(500)).max(SOCIAL_CAPTURE_BATCH_MAX_WARNINGS),
    capturedAt: IsoDateSchema,
    pageUrl: UrlSchema.optional(),
    progress: z
      .object({
        posts: z.number().int().nonnegative(),
        comments: z.number().int().nonnegative(),
        pages: z.number().int().nonnegative(),
      })
      .optional(),
    session: z
      .object({
        query: z.string().trim().min(1).max(200).optional(),
        subject: z.object({ type: SocialSignalSubjectTypeSchema, id: IdSchema }),
      })
      .optional(),
  })
  .superRefine((value, ctx) => {
    if ((value.taskId === undefined) === (value.sessionId === undefined)) {
      ctx.addIssue({
        code: 'custom',
        path: ['taskId'],
        message: 'exactly one of taskId or sessionId is required',
      });
    }
    if (value.records.length === 0 && (value.comments?.length ?? 0) === 0 && !value.done) {
      ctx.addIssue({
        code: 'custom',
        path: ['records'],
        message: 'an empty batch is valid only as a done marker',
      });
    }
    for (const [index, record] of value.records.entries()) {
      if (record.platform !== value.platform) {
        ctx.addIssue({
          code: 'custom',
          path: ['records', index, 'platform'],
          message: `record platform must match the batch platform (${value.platform})`,
        });
      }
    }
    for (const [index, comment] of (value.comments ?? []).entries()) {
      if (comment.platform !== value.platform) {
        ctx.addIssue({
          code: 'custom',
          path: ['comments', index, 'platform'],
          message: `comment platform must match the batch platform (${value.platform})`,
        });
      }
    }
  });

export type SocialCaptureBatchPayload = z.infer<typeof SocialCaptureBatchPayloadSchema>;

export const SocialCaptureStatusSchema = z.object({
  taskId: IdSchema,
  status: z.enum(['accepted', 'running', 'completed', 'failed', 'cancelled']),
  progress: z
    .object({
      posts: z.number().int().nonnegative(),
      comments: z.number().int().nonnegative(),
      pages: z.number().int().nonnegative(),
    })
    .optional(),
  errorCode: z.string().max(64).optional(),
  message: z.string().max(500).optional(),
});

export type SocialCaptureStatus = z.infer<typeof SocialCaptureStatusSchema>;

export const SocialCaptureAckSchema = z.object({
  batchId: IdSchema,
  status: z.enum(['accepted', 'rejected']),
  retryable: z.boolean(),
  errorCode: z.string().max(64).optional(),
  message: z.string().max(500).optional(),
});

export type SocialCaptureAck = z.infer<typeof SocialCaptureAckSchema>;
