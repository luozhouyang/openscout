import { z } from 'zod';
import { AiChatInputSchema, AiProviderUpsertSchema, IdSchema } from '@openscout/contracts';

export const CreateProviderBodySchema = AiProviderUpsertSchema.omit({ id: true });
export const ProviderParamsSchema = z.object({ providerId: IdSchema });
