import { z } from 'zod';

import { IdSchema, IsoDateSchema, NonNegativeIntSchema, UrlSchema } from '../schemas/primitives.ts';
import { CollectionFailureSchema } from './collection-failure.ts';

export const TaskStatusSchema = z.enum([
  'pending',
  'running',
  'waiting_for_browser',
  'paused',
  'retry_scheduled',
  'blocked',
  'completed',
  'partial',
  'failed',
  'cancelled',
]);

export type TaskStatus = z.infer<typeof TaskStatusSchema>;

export const CompetitionPreferenceSchema = z.enum(['low', 'medium', 'high', 'any']);

export type CompetitionPreference = z.infer<typeof CompetitionPreferenceSchema>;

export const ResearchTimeRangeSchema = z.object({
  from: IsoDateSchema.optional(),
  to: IsoDateSchema.optional(),
});

export type ResearchTimeRange = z.infer<typeof ResearchTimeRangeSchema>;

export const ResearchCollectionModeSchema = z.enum(['search', 'link', 'reviews']);

export type ResearchCollectionMode = z.infer<typeof ResearchCollectionModeSchema>;

export const ResearchTaskInputSchema = z
  .object({
    goal: z.string().min(1),
    platforms: z.array(z.string().min(1)).min(1),
    targetProfitMargin: z.number().min(0).max(1).optional(),
    competitionPreference: CompetitionPreferenceSchema.optional(),
    timeRange: ResearchTimeRangeSchema.optional(),
    mode: ResearchCollectionModeSchema.optional(),
    url: UrlSchema.optional(),
    /** Target market for the search keyword; stored on derived keyword links. */
    marketId: z.string().trim().min(1).max(16).optional(),
  })
  .superRefine((input, ctx) => {
    // Link and reviews tasks both open exactly one page on one platform.
    if (input.mode === 'link' || input.mode === 'reviews') {
      if (input.url === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['url'],
          message: `mode "${input.mode}" requires a url`,
        });
      }
      if (input.platforms.length !== 1) {
        ctx.addIssue({
          code: 'custom',
          path: ['platforms'],
          message: `mode "${input.mode}" requires exactly one platform`,
        });
      }
    }
  });

export type ResearchTaskInput = z.infer<typeof ResearchTaskInputSchema>;

export const ResearchTaskSchema = z.object({
  id: IdSchema,
  name: z.string().min(1),
  status: TaskStatusSchema,
  input: ResearchTaskInputSchema,
  platforms: z.array(z.string().min(1)),
  progress: z.number().min(0).max(1),
  startedAt: IsoDateSchema.optional(),
  completedAt: IsoDateSchema.optional(),
  createdAt: IsoDateSchema,
  /** Latest structured task-level failure; additive for older callers. */
  lastFailure: CollectionFailureSchema.optional(),
  lastStage: z.string().min(1).optional(),
  lastProgressMessage: z.string().min(1).optional(),
  lastActivityAt: IsoDateSchema.optional(),
  nextAttemptAt: IsoDateSchema.optional(),
  attemptCount: NonNegativeIntSchema.optional(),
});

export type ResearchTask = z.infer<typeof ResearchTaskSchema>;

export const ResearchTaskStepSchema = z.object({
  id: IdSchema,
  taskId: IdSchema,
  name: z.string().min(1),
  status: TaskStatusSchema,
  input: z.unknown().optional(),
  output: z.unknown().optional(),
  startedAt: IsoDateSchema.optional(),
  completedAt: IsoDateSchema.optional(),
  error: z.string().optional(),
  errorCode: z.string().min(1).optional(),
  failure: CollectionFailureSchema.optional(),
  retryCount: z.number().int().nonnegative(),
});

export type ResearchTaskStep = z.infer<typeof ResearchTaskStepSchema>;
