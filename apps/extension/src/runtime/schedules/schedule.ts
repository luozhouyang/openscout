import { z } from 'zod';

import {
  AuthStateSchema,
  CollectActionSchema,
  CollectPlatformSchema,
} from '@product-scout/contracts';

/**
 * When a schedule becomes due.
 *
 * `daily`/`weekly` are interpreted in the user's local time zone by
 * `ScheduleService`; the string is a wall-clock time, not a UTC instant.
 */
export const ScheduleCadenceSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('daily'),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/u),
  }),
  z.object({
    type: z.literal('weekly'),
    weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/u),
  }),
  z.object({
    type: z.literal('interval'),
    minutes: z.number().int().min(15).max(10_080),
  }),
]);

export const CollectionScheduleSchema = z.object({
  id: z.string().regex(/^schedule:[0-9a-f-]{36}$/u),
  name: z.string().min(1).max(120),
  platform: CollectPlatformSchema,
  action: CollectActionSchema,
  query: z.string().max(500).optional(),
  url: z.string().url(),
  maxItems: z.number().int().positive().max(5_000).optional(),
  maxPages: z.number().int().positive().max(50).optional(),
  mode: z.enum(['auto', 'remind']),
  sync: z.enum(['desktop', 'local']).default('local'),
  /** sync=desktop 时必填；扩展本地任务为空。 */
  researchTaskId: z.string().optional(),
  /** auto 必须由用户显式确认风险；remind 不需要。 */
  autoConfirmedAt: z.string().datetime({ offset: true }).optional(),
  cadence: ScheduleCadenceSchema,
  jitterMinutes: z.number().int().min(0).max(180),
  expectedAuthState: AuthStateSchema.optional(),
  enabled: z.boolean(),
  lastRunAt: z.string().datetime({ offset: true }).optional(),
  nextRunAt: z.string().datetime({ offset: true }),
  /** running/reminded 让 UI 和重启恢复能区分“已派发未结束”和“只提醒”。 */
  lastStatus: z.enum(['running', 'reminded', 'completed', 'failed', 'skipped']).optional(),
  lastTaskId: z.string().optional(),
  lastError: z.string().max(500).optional(),
  createdAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true }),
});

export type CollectionSchedule = z.infer<typeof CollectionScheduleSchema>;

export type ScheduleCadence = z.infer<typeof ScheduleCadenceSchema>;

export type ScheduleStatus = NonNullable<CollectionSchedule['lastStatus']>;
