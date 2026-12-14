import { z } from 'zod';

import { IdSchema, IsoDateSchema } from '../schemas/primitives.ts';

export const ReportFormatSchema = z.enum(['markdown', 'pdf', 'csv', 'xlsx']);

export type ReportFormat = z.infer<typeof ReportFormatSchema>;

export const ResearchReportSchema = z.object({
  id: IdSchema,
  taskId: IdSchema,
  opportunityIds: z.array(IdSchema),
  // Defaults to `[]` at parse time. Declared optional so report rows and
  // fixtures persisted before the product workspace existed keep type-checking.
  productIds: z.array(IdSchema).default([]) as unknown as z.ZodOptional<
    z.ZodArray<typeof IdSchema>
  >,
  format: ReportFormatSchema,
  filePath: z.string().min(1),
  generatedAt: IsoDateSchema,
  evidenceIds: z.array(IdSchema),
});

export type ResearchReport = z.infer<typeof ResearchReportSchema>;
