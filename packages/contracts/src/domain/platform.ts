import { z } from 'zod';

import { IdSchema, JsonObjectSchema } from '../schemas/primitives.ts';

export const PlatformSchema = z.object({
  id: IdSchema,
  name: z.string().min(1),
  displayName: z.string().min(1),
  enabled: z.boolean(),
});

export type Platform = z.infer<typeof PlatformSchema>;

export const ConnectorConfigSchema = z.object({
  id: IdSchema,
  connectorId: IdSchema,
  platform: z.string().min(1),
  config: JsonObjectSchema,
  enabled: z.boolean(),
});

export type ConnectorConfig = z.infer<typeof ConnectorConfigSchema>;
