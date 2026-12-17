import { z } from 'zod';
import type { ListingSellerSummary, PlatformListing } from '@openscout/contracts';

export const ListingsQuerySchema = z.object({
  platform: z.string().min(1).optional(),
  query: z.string().trim().min(1).max(200).optional(),
  limit: z.coerce.number().int().positive().optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
});
