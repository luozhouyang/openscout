import { z } from 'zod';
import {
  IdSchema,
  ResearchPlanInputSchema,
  ResearchRetryInputSchema,
  ResearchRerunStepInputSchema,
  ResearchTaskInputSchema,
  ResearchUpdateInputSchema,
  TaskStatusSchema,
} from '@openscout/contracts';

export const ResearchListQuerySchema = z.object({
  status: TaskStatusSchema.optional(),
  collectionOnly: z.stringbool().optional(),
  limit: z.coerce.number().int().positive().optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
});
export const IdParamsSchema = z.object({ id: IdSchema });
export const IdBodySchema = z.object({ productId: IdSchema, listingId: IdSchema });
export const RetryBodySchema = ResearchRetryInputSchema.omit({ id: true });
export const UpdateBodySchema = ResearchUpdateInputSchema.omit({ id: true });
export const RerunParamsSchema = z.object({ taskId: IdSchema, stepId: IdSchema });
export const SessionParamsSchema = z.object({ sessionId: IdSchema });
export const ObjectiveBodySchema = z.object({ objective: z.string().min(1) });
