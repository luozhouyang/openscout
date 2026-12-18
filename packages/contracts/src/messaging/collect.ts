import { z } from 'zod';

import { AuthStateSchema } from '../domain/auth.ts';
import { COLLECT_PLATFORMS, type CollectPlatform } from '../domain/platforms.ts';
import { IdSchema, IsoDateSchema, NonNegativeIntSchema, UrlSchema } from '../schemas/primitives.ts';

export const CollectPlatformSchema = z.enum([...COLLECT_PLATFORMS]);

export type { CollectPlatform };

export const CollectActionSchema = z.enum(['search', 'listing_detail', 'seller_detail', 'reviews']);

export type CollectAction = z.infer<typeof CollectActionSchema>;

export const CollectTaskModeSchema = z.enum(['start', 'resume', 'rerun']);

export type CollectTaskMode = z.infer<typeof CollectTaskModeSchema>;

export const CollectTaskPayloadSchema = z.object({
  taskId: IdSchema,
  platform: CollectPlatformSchema,
  action: CollectActionSchema,
  query: z.string().optional(),
  url: UrlSchema,
  /** Selected market for strict storefront/currency verification. */
  marketId: z.string().trim().min(1).max(16).optional(),
  /** Currency expected for the selected market (e.g. USD for US). */
  expectedCurrency: z.string().trim().min(3).max(3).optional(),
  maxItems: z.number().int().positive().optional(),
  /** Per-task page cap; the extension rejects values above 50. */
  maxPages: z.number().int().positive().max(50).optional(),
  /** Expected page login state; a mismatch fails the task without retrying. */
  expectedAuthState: AuthStateSchema.optional(),
  checkpoint: z.string().optional(),
  /**
   * Set only by an explicit desktop retry after the user handled a captcha or
   * access block. The extension clears its persisted attention pause for this
   * platform before opening the first page.
   */
  clearAttention: z.boolean().optional(),
  /** Delivery semantic; defaults to the extension's legacy resume behavior. */
  mode: CollectTaskModeSchema.optional(),
  /** Stable per-delivery attempt id echoed on accepted/failed events. */
  attemptId: IdSchema.optional(),
  /** Desktop-side lease duration for heartbeat expiry. */
  leaseMs: z.number().int().positive().optional(),
});

export type CollectTaskPayload = z.infer<typeof CollectTaskPayloadSchema>;

export const CollectResultPayloadSchema = z.object({
  taskId: IdSchema,
  platform: z.string().min(1),
  /**
   * Action that produced the records. Optional for older extensions; when it
   * is `reviews`, records are mapped to the review pipeline instead of listings.
   */
  action: CollectActionSchema.optional(),
  pageUrl: UrlSchema,
  records: z.array(z.unknown()),
  extractedAt: IsoDateSchema,
  pageIndex: z.number().int().nonnegative().optional(),
  nextCheckpoint: z.string().optional(),
  warnings: z.array(z.string()),
  chunkIndex: z.number().int().nonnegative().optional(),
  totalChunks: z.number().int().positive().optional(),
  authState: AuthStateSchema.optional(),
});

export type CollectResultPayload = z.infer<typeof CollectResultPayloadSchema>;

export const CollectResultAckPayloadSchema = z.object({
  taskId: IdSchema,
  pageIndex: NonNegativeIntSchema,
  chunkIndex: NonNegativeIntSchema,
  processedAt: IsoDateSchema,
});

export type CollectResultAckPayload = z.infer<typeof CollectResultAckPayloadSchema>;

export const CollectMessageTypeSchema = z.enum([
  'collect.task',
  'collect.result',
  'collect.result.ack',
  'collect.pause',
  'collect.resume',
  'collect.cancel',
  'collect.quick',
  'collect.quick.ack',
]);

export type CollectMessageType = z.infer<typeof CollectMessageTypeSchema>;
