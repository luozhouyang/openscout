import { z } from 'zod';
import {
  IdSchema,
  ReportFormatSchema,
  ReportsExportInputSchema,
  ReportsGenerateForProductInputSchema,
} from '@openscout/contracts';

export const ReportListQuerySchema = z.object({
  taskId: IdSchema.optional(),
  opportunityId: IdSchema.optional(),
  productId: IdSchema.optional(),
  format: ReportFormatSchema.optional(),
  limit: z.coerce.number().int().positive().optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
});
export const ReportIdParamsSchema = z.object({ reportId: IdSchema });
