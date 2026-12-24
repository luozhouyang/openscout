import { z } from 'zod';

import {
  SocialCaptureSessionRequestSchema,
  SocialCaptureTaskTargetSchema,
} from '../messaging/social.ts';
import { IdSchema, IsoDateSchema, NonNegativeIntSchema } from '../schemas/primitives.ts';
import { SocialPlatformSchema, SocialSignalSubjectTypeSchema } from './social.ts';

/** Lifecycle of a capture run, mirroring the persisted run status. */
export const SocialCaptureRunStatusSchema = z.enum([
  'pending',
  'running',
  'completed',
  'partial',
  'failed',
  'cancelled',
]);

export type SocialCaptureRunStatus = z.infer<typeof SocialCaptureRunStatusSchema>;

/** How far the extension follows each captured item. */
export const SocialCaptureTaskDepthSchema = z.enum([
  'posts',
  'posts_metrics',
  'posts_metrics_comments',
]);

export type SocialCaptureTaskDepth = z.infer<typeof SocialCaptureTaskDepthSchema>;

/** Subject a capture run should anchor its signals to. */
export const SocialCaptureSubjectSchema = z.object({
  type: SocialSignalSubjectTypeSchema,
  id: IdSchema,
});

export type SocialCaptureSubject = z.infer<typeof SocialCaptureSubjectSchema>;

/** Run summary shown in the run list and pushed on every progress event. */
export const SocialCaptureRunSummarySchema = z.object({
  id: IdSchema,
  platformId: SocialPlatformSchema,
  mode: z.enum(['task', 'session']),
  status: SocialCaptureRunStatusSchema,
  query: z.string().trim().min(1).max(200).optional(),
  subject: SocialCaptureSubjectSchema.optional(),
  postCount: NonNegativeIntSchema,
  commentCount: NonNegativeIntSchema,
  errorCount: NonNegativeIntSchema,
  warnings: z.array(z.string().max(500)),
  errors: z.array(
    z.object({
      code: z.string().min(1).max(64),
      message: z.string().min(1).max(500),
    }),
  ),
  startedAt: IsoDateSchema.optional(),
  completedAt: IsoDateSchema.optional(),
  createdAt: IsoDateSchema,
});

export type SocialCaptureRunSummary = z.infer<typeof SocialCaptureRunSummarySchema>;

/**
 * Renderer request to start one capture task.
 *
 * Every caller supplies a subject; the design only allows the renderer to
 * start a capture, so there is no background default. Caps may lower the
 * design §7.2 maxima but never raise them.
 */
export const SocialStartCaptureInputSchema = z.object({
  platform: SocialPlatformSchema,
  target: SocialCaptureTaskTargetSchema,
  depth: SocialCaptureTaskDepthSchema,
  subject: SocialCaptureSubjectSchema,
  query: z.string().trim().min(1).max(200).optional(),
  window: z.object({ from: IsoDateSchema, to: IsoDateSchema }).optional(),
  maxItems: z.number().int().min(1).max(100).optional(),
  maxPages: z.number().int().min(1).max(5).optional(),
  maxDetailPosts: z.number().int().min(1).max(30).optional(),
  maxCommentsPerPost: z.number().int().min(1).max(100).optional(),
  maxComments: z.number().int().min(1).max(500).optional(),
});

export type SocialStartCaptureInput = z.infer<typeof SocialStartCaptureInputSchema>;

/**
 * Renderer request to ask the extension to start a user-assisted session.
 *
 * The desktop resolves the subject first; the extension only arms the active
 * social tab and generates the session id, so no run exists until its first
 * batch arrives. Derived from the wire request so platform, query, subject and
 * caps can never drift from the envelope contract.
 */
export const SocialStartCaptureSessionInputSchema = SocialCaptureSessionRequestSchema.omit({
  requestId: true,
});

export type SocialStartCaptureSessionInput = z.infer<typeof SocialStartCaptureSessionInputSchema>;

/** Acknowledgement that one session-start request was sent to the extension. */
export const SocialStartCaptureSessionResultSchema = z.object({
  requestId: IdSchema,
});

export type SocialStartCaptureSessionResult = z.infer<typeof SocialStartCaptureSessionResultSchema>;

/** One stored comment as listed under its post in the capture workspace. */
export const SocialCommentSummarySchema = z.object({
  id: IdSchema,
  postId: IdSchema,
  platformId: SocialPlatformSchema,
  externalId: z.string().min(1),
  parentId: IdSchema.optional(),
  text: z.string().max(20_000).optional(),
  authorHandle: z.string().max(200).optional(),
  publishedAt: IsoDateSchema.optional(),
  collectedAt: IsoDateSchema,
  evidenceIds: z.array(IdSchema),
});

export type SocialCommentSummary = z.infer<typeof SocialCommentSummarySchema>;
