import { z } from 'zod';
import { IdSchema, TrackingUpdateSettingsInputSchema } from '@openscout/contracts';

export const TrackingListQuerySchema = z.object({
  stage: z.enum(['watch', 'pursue']).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
});
export const ProductParamsSchema = z.object({ productId: IdSchema });
export const UpdateBodySchema = TrackingUpdateSettingsInputSchema.omit({ productId: true });
