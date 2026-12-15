import { z } from 'zod';

import { IdSchema } from '../schemas/primitives.ts';

export const AnalysisScopeSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('market'),
    marketId: IdSchema,
    platform: z.string().min(1).optional(),
  }),
  z.object({
    kind: z.literal('product'),
    productId: IdSchema,
    marketId: IdSchema,
  }),
  z.object({
    kind: z.literal('niche'),
    nicheId: IdSchema,
    marketId: IdSchema.optional(),
  }),
]);
export type AnalysisScope = z.infer<typeof AnalysisScopeSchema>;

export const MetricDefinitionSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  unit: z.string().min(1).optional(),
  basis: z.string().min(1),
  description: z.string().min(1),
});
export type MetricDefinition = z.infer<typeof MetricDefinitionSchema>;

export const MetricDefinitionsSchema = z.record(z.string(), MetricDefinitionSchema);
export type MetricDefinitions = z.infer<typeof MetricDefinitionsSchema>;
