import { z } from 'zod';
import { IdSchema, KeywordMetricImportRequestSchema } from '@openscout/contracts';

export const KeywordListQuerySchema = z.object({
  query: z.string().trim().min(1).max(200).optional(),
  marketId: IdSchema.optional(),
  platformId: z.string().min(1).optional(),
  limit: z.coerce.number().int().positive().max(100).optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
});
export const IdParamsSchema = z.object({ id: IdSchema });
export const ProductIdParamsSchema = z.object({ productId: IdSchema });
