import { z } from 'zod';

import {
  IdSchema,
  IsoDateSchema,
  NonNegativeIntSchema,
  ScoreSchema,
} from '../schemas/primitives.ts';

export const TrackingCadenceSchema = z.enum(['manual', 'daily', 'weekly']);
export type TrackingCadence = z.infer<typeof TrackingCadenceSchema>;

export const TrackingRefreshStatusSchema = z.enum([
  'idle',
  'waiting_for_browser',
  'running',
  'completed',
  'failed',
]);
export type TrackingRefreshStatus = z.infer<typeof TrackingRefreshStatusSchema>;

export const TrackingObservationSchema = z.object({
  observedAt: IsoDateSchema,
  price: z.number().nonnegative().optional(),
  currency: z.string().min(1).optional(),
  rating: z.number().min(0).max(5).optional(),
  reviewCount: NonNegativeIntSchema.optional(),
  stockStatus: z.string().optional(),
});
export type TrackingObservation = z.infer<typeof TrackingObservationSchema>;

export const TrackingDeltaSchema = z.object({
  price: z
    .object({
      previous: z.number(),
      current: z.number(),
      delta: z.number(),
      currency: z.string().min(1),
    })
    .optional(),
  rating: z
    .object({
      previous: z.number(),
      current: z.number(),
      delta: z.number(),
    })
    .optional(),
  reviewCount: z
    .object({
      previous: NonNegativeIntSchema,
      current: NonNegativeIntSchema,
      delta: z.number().int(),
    })
    .optional(),
});
export type TrackingDelta = z.infer<typeof TrackingDeltaSchema>;

export const TrackingNextActionCodeSchema = z.enum([
  'add_keywords',
  'link_opportunity',
  'calculate_profit',
  'confirm_competitors',
  'refresh_listing',
  'open_entry_strategy',
  'open_report',
]);
export type TrackingNextActionCode = z.infer<typeof TrackingNextActionCodeSchema>;

export const TrackingNextActionSchema = z.object({ code: TrackingNextActionCodeSchema });
export type TrackingNextAction = z.infer<typeof TrackingNextActionSchema>;

export const TrackedProductSchema = z.object({
  productId: IdSchema,
  name: z.string().min(1),
  decision: z.enum(['watch', 'pursue']),
  platforms: z.array(z.string().min(1)),
  listingCount: NonNegativeIntSchema,
  thumbnailUrl: z.string().min(1).optional(),
  opportunityScore: ScoreSchema.optional(),
  profitMargin: z.number().optional(),
  primaryListing: z
    .object({
      id: IdSchema,
      title: z.string().min(1),
      platformId: z.string().min(1),
      url: z.string().min(1),
    })
    .optional(),
  tracking: z.object({
    cadence: TrackingCadenceSchema,
    primaryListingId: IdSchema.optional(),
    startedAt: IsoDateSchema.optional(),
    lastRefreshAt: IsoDateSchema.optional(),
    nextRefreshAt: IsoDateSchema.optional(),
    lastRefreshStatus: TrackingRefreshStatusSchema.optional(),
    lastRefreshError: z.string().optional(),
    lastRefreshTaskId: IdSchema.optional(),
  }),
  latestObservation: TrackingObservationSchema.optional(),
  observationCount: NonNegativeIntSchema.default(0),
  delta: TrackingDeltaSchema.optional(),
  nextActions: z.array(TrackingNextActionSchema).default([]),
});
export type TrackedProduct = z.infer<typeof TrackedProductSchema>;

export const TrackingListResultSchema = z.object({
  items: z.array(TrackedProductSchema),
  total: NonNegativeIntSchema,
  counts: z.object({ watch: NonNegativeIntSchema, pursue: NonNegativeIntSchema }),
  warnings: z.array(z.string()),
});
export type TrackingListResult = z.infer<typeof TrackingListResultSchema>;

export const TrackingErrorCodeSchema = z.enum([
  'tracking_extension_disconnected',
  'tracking_refresh_task_interrupted',
  'tracking_refresh_task_missing',
  'tracking_refresh_start_failed',
]);
export type TrackingErrorCode = z.infer<typeof TrackingErrorCodeSchema>;

export const TrackingRefreshResultSchema = z.object({
  status: z.enum(['started', 'waiting_for_browser', 'failed']),
  taskId: IdSchema.optional(),
  /** Stable code from TrackingErrorCode (unknown values may be raw legacy messages). */
  message: z.string().optional(),
});
export type TrackingRefreshResult = z.infer<typeof TrackingRefreshResultSchema>;

export const TrackingListInputSchema = z.object({
  stage: z.enum(['watch', 'pursue']).optional(),
  limit: z.number().int().min(1).max(200).optional(),
  offset: z.number().int().nonnegative().optional(),
});
export type TrackingListInput = z.infer<typeof TrackingListInputSchema>;

export const TrackingUpdateSettingsInputSchema = z.object({
  productId: IdSchema,
  cadence: TrackingCadenceSchema,
});
export type TrackingUpdateSettingsInput = z.infer<typeof TrackingUpdateSettingsInputSchema>;

export const TrackingRefreshInputSchema = z.object({ productId: IdSchema });
export type TrackingRefreshInput = z.infer<typeof TrackingRefreshInputSchema>;
