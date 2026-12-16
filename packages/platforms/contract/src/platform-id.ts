import { z } from 'zod';

export const PlatformIdSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]*$/)
  .max(64);

export type PlatformId = z.infer<typeof PlatformIdSchema>;

export const PlatformKindSchema = z.enum(['marketplace', 'social', 'trend', 'sourcing']);
export type PlatformKind = z.infer<typeof PlatformKindSchema>;
