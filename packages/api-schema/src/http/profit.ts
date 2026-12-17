import { z } from 'zod';
import {
  IdSchema,
  ProfitCalculationInputSchema,
  ProfitPaybackInputSchema,
  ProfitSaveScenarioInputSchema,
  ProfitSimulationInputSchema,
} from '@openscout/contracts';

export const ScenarioListQuerySchema = z.object({
  productId: IdSchema.optional(),
  limit: z.coerce.number().int().positive().optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
});
export const IdParamsSchema = z.object({ id: IdSchema });
