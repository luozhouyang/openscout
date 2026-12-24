import { z } from 'zod';

import { IdSchema, IsoDateSchema, NonNegativeIntSchema } from '../schemas/primitives.ts';

export const WatchTargetTypeSchema = z.enum(['product', 'listing', 'keyword', 'niche', 'seller']);
export type WatchTargetType = z.infer<typeof WatchTargetTypeSchema>;

export const WatchCadenceSchema = z.enum(['manual', 'daily', 'weekly']);
export type WatchCadence = z.infer<typeof WatchCadenceSchema>;

export const WatchTargetStatusSchema = z.enum(['active', 'paused']);
export type WatchTargetStatus = z.infer<typeof WatchTargetStatusSchema>;

export const WatchCheckStatusSchema = z.enum(['ok', 'changed', 'error']);
export type WatchCheckStatus = z.infer<typeof WatchCheckStatusSchema>;

export const WatchTargetSchema = z.object({
  id: IdSchema,
  targetType: WatchTargetTypeSchema,
  targetId: IdSchema,
  label: z.string().min(1),
  cadence: WatchCadenceSchema,
  status: WatchTargetStatusSchema,
  lastCheckedAt: IsoDateSchema.optional(),
  nextCheckAt: IsoDateSchema.optional(),
  lastCheckStatus: WatchCheckStatusSchema.optional(),
  lastError: z.string().optional(),
  eventCount: NonNegativeIntSchema,
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
});
export type WatchTarget = z.infer<typeof WatchTargetSchema>;

export const WatchEventSchema = z.object({
  id: IdSchema,
  targetId: IdSchema,
  eventType: z.string().min(1),
  field: z.string().min(1).optional(),
  previousValue: z.string().optional(),
  currentValue: z.string().optional(),
  summary: z.string().min(1),
  createdAt: IsoDateSchema,
});
export type WatchEvent = z.infer<typeof WatchEventSchema>;

export const WatchListInputSchema = z.object({
  targetType: WatchTargetTypeSchema.optional(),
  status: WatchTargetStatusSchema.optional(),
  limit: z.number().int().positive().max(200).optional(),
  offset: NonNegativeIntSchema.optional(),
});
export type WatchListInput = z.infer<typeof WatchListInputSchema>;

export const WatchListResultSchema = z.object({
  items: z.array(WatchTargetSchema),
  total: NonNegativeIntSchema,
});
export type WatchListResult = z.infer<typeof WatchListResultSchema>;

export const WatchCreateInputSchema = z.object({
  targetType: WatchTargetTypeSchema,
  targetId: IdSchema,
  cadence: WatchCadenceSchema.optional(),
});
export type WatchCreateInput = z.infer<typeof WatchCreateInputSchema>;

export const WatchUpdateInputSchema = z.object({
  id: IdSchema,
  cadence: WatchCadenceSchema.optional(),
  status: WatchTargetStatusSchema.optional(),
});
export type WatchUpdateInput = z.infer<typeof WatchUpdateInputSchema>;

export const WatchIdInputSchema = z.object({ id: IdSchema });
export type WatchIdInput = z.infer<typeof WatchIdInputSchema>;

export const WatchEventsInputSchema = z.object({
  targetId: IdSchema.optional(),
  limit: z.number().int().positive().max(200).optional(),
});
export type WatchEventsInput = z.infer<typeof WatchEventsInputSchema>;

export const WatchDeleteResultSchema = z.object({ deleted: z.boolean() });
export type WatchDeleteResult = z.infer<typeof WatchDeleteResultSchema>;

export const WatchCheckResultSchema = z.object({
  target: WatchTargetSchema,
  changed: z.boolean(),
  events: z.array(WatchEventSchema),
});
export type WatchCheckResult = z.infer<typeof WatchCheckResultSchema>;

export const WatchCheckAllResultSchema = z.object({
  checked: NonNegativeIntSchema,
  changed: NonNegativeIntSchema,
  eventsCreated: NonNegativeIntSchema,
});
export type WatchCheckAllResult = z.infer<typeof WatchCheckAllResultSchema>;
