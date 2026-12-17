import { z } from 'zod';
import { IdSchema, PlatformUpdateInputSchema } from '@openscout/contracts';

export const PlatformParamsSchema = z.object({ id: IdSchema });
export const PlatformPatchSchema = z.union([
  PlatformUpdateInputSchema.omit({ id: true }),
  z.object({ enabled: z.boolean() }),
]);
