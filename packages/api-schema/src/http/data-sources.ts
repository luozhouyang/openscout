import { z } from 'zod';
import { DataSourceUpsertSchema, IdSchema } from '@openscout/contracts';

export const IdParamsSchema = z.object({ id: IdSchema });
export const DataSourceBodySchema = DataSourceUpsertSchema.omit({ id: true });
