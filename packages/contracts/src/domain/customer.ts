import { z } from 'zod';

import { ConfidenceSchema, IdSchema } from '../schemas/primitives.ts';

export const CustomerPriceSensitivitySchema = z.enum(['low', 'medium', 'high', 'unknown']);

export type CustomerPriceSensitivity = z.infer<typeof CustomerPriceSensitivitySchema>;

/**
 * §11.2 customer segment.
 *
 * Deliberately has no age, income or gender fields: the spec forbids inferring
 * demographics from attention or scenario evidence. `evidenceIds` is non-empty
 * so a segment can never be persisted without a source.
 */
export const CustomerSegmentSchema = z.object({
  id: IdSchema,
  name: z.string().min(1),
  targetCountries: z.array(z.string().min(1)),
  interests: z.array(z.string().min(1)),
  purchaseScenarios: z.array(z.string().min(1)),
  purchaseMotivations: z.array(z.string().min(1)),
  painPoints: z.array(z.string().min(1)),
  priceSensitivity: CustomerPriceSensitivitySchema,
  evidenceIds: z.array(IdSchema).min(1),
  confidence: ConfidenceSchema,
});

export type CustomerSegment = z.infer<typeof CustomerSegmentSchema>;

/** Country attribution of review rows; count is the number of rows. */
export const CountryDistributionEntrySchema = z.object({
  country: z.string().min(1),
  count: z.number().int().nonnegative(),
  evidenceIds: z.array(IdSchema),
});
export type CountryDistributionEntry = z.infer<typeof CountryDistributionEntrySchema>;

export const SocialThemeEntrySchema = z.object({
  theme: z.string().min(1),
  count: z.number().int().nonnegative(),
  evidenceIds: z.array(IdSchema),
});
export type SocialThemeEntry = z.infer<typeof SocialThemeEntrySchema>;
