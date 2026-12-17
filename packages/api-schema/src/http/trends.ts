import { z } from 'zod';
import { IdSchema, IsoDateSchema, TrendImportRequestSchema } from '@openscout/contracts';

export const KeywordIdsSchema = z.string().transform((value) =>
  value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean),
);
export const MarketViewQuerySchema = z.object({
  marketId: IdSchema,
  keywordIds: KeywordIdsSchema.optional(),
  from: IsoDateSchema.optional(),
  to: IsoDateSchema.optional(),
  limit: z.coerce.number().int().positive().max(2000).optional(),
});
export const ListingViewQuerySchema = z
  .object({
    listingId: IdSchema.optional(),
    productId: IdSchema.optional(),
    from: IsoDateSchema.optional(),
    to: IsoDateSchema.optional(),
  })
  .refine((value) => (value.listingId === undefined) !== (value.productId === undefined), {
    message: 'exactly one of listingId or productId is required',
  });
