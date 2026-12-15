import { z } from 'zod';

import { IsoDateSchema, JsonObjectSchema, NonNegativeIntSchema } from '../schemas/primitives.ts';

export const CollectionFailureKindSchema = z.enum([
  'transient',
  'rate_limited',
  'needs_user',
  'ingestion',
  'invalid_input',
  'permanent',
]);

export type CollectionFailureKind = z.infer<typeof CollectionFailureKindSchema>;

export const CollectionFailureSchema = z.object({
  code: z.string().min(1),
  kind: CollectionFailureKindSchema,
  message: z.string().min(1),
  stage: z.string().min(1),
  retryable: z.boolean(),
  retryAfterMs: NonNegativeIntSchema.optional(),
  attempt: NonNegativeIntSchema,
  pageIndex: NonNegativeIntSchema.optional(),
  platform: z.string().min(1).optional(),
  context: JsonObjectSchema.optional(),
});

export type CollectionFailure = z.infer<typeof CollectionFailureSchema>;

export const CollectionTaskEventTypeSchema = z.enum([
  'created',
  'accepted',
  'page_started',
  'page_committed',
  'progress',
  'retry_scheduled',
  'blocked',
  'resumed',
  'ingestion_failed',
  'completed',
  'failed',
  'cancelled',
]);

export type CollectionTaskEventType = z.infer<typeof CollectionTaskEventTypeSchema>;

export const CollectionTaskEventSchema = z.object({
  id: z.string().min(1),
  taskId: z.string().min(1),
  attemptId: z.string().min(1).optional(),
  at: IsoDateSchema,
  level: z.enum(['info', 'warning', 'error']),
  type: CollectionTaskEventTypeSchema,
  code: z.string().min(1).optional(),
  message: z.string().optional(),
  stage: z.string().min(1).optional(),
  pageIndex: NonNegativeIntSchema.optional(),
  url: z.string().optional(),
  data: JsonObjectSchema.optional(),
});

export type CollectionTaskEvent = z.infer<typeof CollectionTaskEventSchema>;
