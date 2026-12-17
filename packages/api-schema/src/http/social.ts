import { z } from 'zod';
import {
  IdSchema,
  SocialCaptureRunStatusSchema,
  SocialPlatformSchema,
  SocialStartCaptureInputSchema,
  SocialStartCaptureSessionInputSchema,
} from '@openscout/contracts';

export const PostsQuerySchema = z.object({
  platform: SocialPlatformSchema.optional(),
  query: z.string().trim().min(1).max(200).optional(),
  productId: IdSchema.optional(),
  limit: z.coerce.number().int().positive().optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
});
export const CapturesQuerySchema = z.object({
  limit: z.coerce.number().int().positive().optional(),
  status: SocialCaptureRunStatusSchema.optional(),
});
export const RunIdParamsSchema = z.object({ runId: IdSchema });
export const CaptureQuerySchema = z.object({
  postLimit: z.coerce.number().int().positive().optional(),
  commentLimit: z.coerce.number().int().positive().optional(),
});
export const PostIdParamsSchema = z.object({ postId: IdSchema });
export const CommentsQuerySchema = z.object({
  limit: z.coerce.number().int().positive().optional(),
});
