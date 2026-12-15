import { z } from 'zod';

import { CollectionFailureSchema } from '../domain/collection-failure.ts';
import { IdSchema, IsoDateSchema, NonNegativeIntSchema } from '../schemas/primitives.ts';

export const CollectionTaskHeartbeatPhaseSchema = z.enum([
  'opening_tab',
  'navigating',
  'extracting',
  'persisting',
  'waiting_pacing',
]);

export type CollectionTaskHeartbeatPhase = z.infer<typeof CollectionTaskHeartbeatPhaseSchema>;

export const CollectionEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('task.accepted'),
    taskId: IdSchema,
    attemptId: IdSchema.optional(),
    acceptedAt: IsoDateSchema.optional(),
    resumePage: NonNegativeIntSchema.optional(),
    checkpoint: z.string().optional(),
  }),
  z.object({
    type: z.literal('task.heartbeat'),
    taskId: IdSchema,
    attemptId: IdSchema,
    at: IsoDateSchema,
    phase: CollectionTaskHeartbeatPhaseSchema,
    pageIndex: NonNegativeIntSchema,
    recordsCollected: NonNegativeIntSchema,
  }),
  z.object({
    type: z.literal('task.progress'),
    taskId: IdSchema,
    progress: z.number().min(0).max(1),
  }),
  z.object({
    type: z.literal('task.result'),
    taskId: IdSchema,
    resultId: IdSchema,
  }),
  z.object({
    type: z.literal('task.completed'),
    taskId: IdSchema,
  }),
  z.object({
    type: z.literal('task.failed'),
    taskId: IdSchema,
    error: z.string().min(1),
    /** Stable extension error classification (e.g. RATE_LIMITED, FORBIDDEN). */
    errorCode: z.string().min(1).optional(),
    failure: CollectionFailureSchema.optional(),
    attemptId: IdSchema.optional(),
    checkpoint: z.string().optional(),
    retryAfterMs: NonNegativeIntSchema.optional(),
  }),
]);

export type CollectionEvent = z.infer<typeof CollectionEventSchema>;

export const CollectionEventTypeSchema = z.enum([
  'task.accepted',
  'task.heartbeat',
  'task.progress',
  'task.result',
  'task.completed',
  'task.failed',
]);

export type CollectionEventType = z.infer<typeof CollectionEventTypeSchema>;
