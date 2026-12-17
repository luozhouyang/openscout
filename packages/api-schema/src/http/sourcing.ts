import { z } from 'zod';
import { IdSchema, SupplierQuoteUpsertSchema, SupplierUpsertSchema } from '@openscout/contracts';

export const SupplierListQuerySchema = z.object({
  query: z.string().optional(),
  platform: z.string().optional(),
  limit: z.coerce.number().int().positive().max(200).optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
});
export const QuoteListQuerySchema = z.object({
  supplierId: IdSchema.optional(),
  productId: IdSchema.optional(),
});
export const IdParamsSchema = z.object({ id: IdSchema });
export const SupplierBodySchema = SupplierUpsertSchema.omit({ id: true });
export const QuoteBodySchema = SupplierQuoteUpsertSchema.omit({ id: true });
