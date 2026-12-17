import { z } from 'zod';
import { IdSchema, type SellerDetail } from '@openscout/contracts';

export const SellerParamsSchema = z.object({ sellerId: IdSchema });
