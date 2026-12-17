import { z } from 'zod';
import { IdSchema } from '@openscout/contracts';

export const MarketParamsSchema = z.object({ marketId: IdSchema });
export const MarketQuerySchema = z.object({ nicheId: IdSchema.optional() });
export const KeywordIdsSchema = z.string().transform((value) =>
  value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean),
);
export const MarketTrendsQuerySchema = z.object({
  keywordIds: KeywordIdsSchema.optional(),
  limit: z.coerce.number().int().positive().optional(),
});
