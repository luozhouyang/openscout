import { z } from 'zod';
import {
  AgentChatStartInputSchema,
  AgentSessionUpdateInputSchema,
  IdSchema,
} from '@openscout/contracts';

export const SessionParamsSchema = z.object({ sessionId: IdSchema });
export const StartBodySchema = AgentChatStartInputSchema.omit({ sessionId: true });
export const UpdateBodySchema = AgentSessionUpdateInputSchema.omit({ sessionId: true });
export const RunParamsSchema = z.object({ sessionId: IdSchema, runId: IdSchema });
