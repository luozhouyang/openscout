import { z } from 'zod';

import { ProductReviewAnalysisUpdatedEventSchema } from '../domain/product-workspace.ts';
import { ResearchTaskSchema, TaskStatusSchema } from '../domain/research.ts';
import { ResearchRunSchema } from '../domain/research-run.ts';
import { SocialCaptureRunSummarySchema } from '../domain/social-capture.ts';
import { IdSchema, IsoDateSchema } from '../schemas/primitives.ts';
import { AgentStreamEventSchema, ExtensionStatusSchema } from './api.ts';
import { UpdateStatusSchema } from './update.ts';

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

export const IpcEventMap = {
  'research.task.updated': ResearchTaskSchema,
  'products.reviewAnalysis.updated': ProductReviewAnalysisUpdatedEventSchema,
  'research.task.progress': ResearchTaskProgressEventSchema,
  'research.run.updated': ResearchRunSchema,
  'social.capture.updated': SocialCaptureRunSummarySchema,
  'agent.stream': AgentStreamEventSchema,
  'extension.pairingRequest': ExtensionPairingRequestSchema,
  'extension.statusChanged': ExtensionStatusSchema,
  'update.statusChanged': UpdateStatusSchema,
} as const;

export type IpcEventMap = typeof IpcEventMap;

export type IpcEventChannel = keyof IpcEventMap;

export type IpcEventPayload<K extends IpcEventChannel> = z.infer<IpcEventMap[K]>;
