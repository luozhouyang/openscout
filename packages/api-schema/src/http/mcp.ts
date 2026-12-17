import { z } from 'zod';
import { IdSchema, McpServerUpsertSchema } from '@openscout/contracts';

export const IdParamsSchema = z.object({ id: IdSchema });
export const ServerBodySchema = McpServerUpsertSchema.omit({ id: true });
export const ImportBodySchema = z.object({ document: z.unknown() });
export const ToolParamsSchema = z.object({ serverId: IdSchema, toolName: z.string().min(1) });
export const ToolExposedBodySchema = z.object({ exposed: z.boolean() });
