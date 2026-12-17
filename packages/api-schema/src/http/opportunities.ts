import { z } from 'zod';
import { IdSchema } from '@openscout/contracts';

export const OpportunityListQuerySchema = z.object({
  nicheId: IdSchema.optional(),
  status: z.string().optional(),
  minScore: z.coerce.number().optional(),
  limit: z.coerce.number().int().positive().optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
});
export const IdParamsSchema = z.object({ id: IdSchema });
