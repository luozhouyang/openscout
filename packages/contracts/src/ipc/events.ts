import { z } from 'zod';

import { TaskStatusSchema } from '../domain/task-execution.ts';
import { IdSchema, IsoDateSchema } from '../schemas/primitives.ts';

export const ResearchTaskProgressEventSchema = z.object({
  taskId: IdSchema,
  status: TaskStatusSchema,
  progress: z.number().min(0).max(1),
  stepId: IdSchema.optional(),
  message: z.string().optional(),
});

export type ResearchTaskProgressEvent = z.infer<typeof ResearchTaskProgressEventSchema>;

export const ExtensionPairingRequestSchema = z.object({
  requestId: z.string().min(1),
  extensionId: z.string().regex(/^[a-p]{32}$/u),
  extensionVersion: z.string().min(1),
  requestedAt: IsoDateSchema,
});

export type ExtensionPairingRequest = z.infer<typeof ExtensionPairingRequestSchema>;
