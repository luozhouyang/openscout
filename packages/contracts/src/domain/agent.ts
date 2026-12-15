import { z } from 'zod';

import { IdSchema, IsoDateSchema, JsonObjectSchema } from '../schemas/primitives.ts';

export const AgentSessionStatusSchema = z.enum(['active', 'completed', 'cancelled', 'failed']);

export type AgentSessionStatus = z.infer<typeof AgentSessionStatusSchema>;

export const AgentSessionSchema = z.object({
  id: IdSchema,
  goal: z.string().min(1),
  status: AgentSessionStatusSchema,
  planId: IdSchema.optional(),
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema.optional(),
  metadata: JsonObjectSchema,
});

export type AgentSession = z.infer<typeof AgentSessionSchema>;

export const AgentMessageRoleSchema = z.enum(['user', 'assistant', 'system', 'tool']);

export type AgentMessageRole = z.infer<typeof AgentMessageRoleSchema>;

export const AgentMessageSchema = z.object({
  id: IdSchema,
  sessionId: IdSchema,
  role: AgentMessageRoleSchema,
  content: z.string(),
  toolCallId: IdSchema.optional(),
  /** AI SDK UIMessage parts; persisted as JSON. */
  parts: z.array(z.unknown()).optional(),
  createdAt: IsoDateSchema,
});

export type AgentMessage = z.infer<typeof AgentMessageSchema>;

export const AgentToolCallStatusSchema = z.enum([
  'pending',
  'running',
  'succeeded',
  'failed',
  'cancelled',
]);

export type AgentToolCallStatus = z.infer<typeof AgentToolCallStatusSchema>;

export const AgentToolCallSchema = z.object({
  id: IdSchema,
  sessionId: IdSchema,
  /** Namespaced tool name, e.g. `mcp__sellersprite__get_listing`. */
  tool: z.string().min(1),
  /** Set for external MCP tools: the owning server. */
  serverId: IdSchema.optional(),
  /** Set for external MCP tools: the name the server itself used. */
  originalTool: z.string().min(1).optional(),
  input: z.unknown(),
  output: z.unknown().optional(),
  status: AgentToolCallStatusSchema,
  startedAt: IsoDateSchema.optional(),
  completedAt: IsoDateSchema.optional(),
  error: z.string().optional(),
  evidenceIds: z.array(IdSchema),
});

export type AgentToolCall = z.infer<typeof AgentToolCallSchema>;

export const SkillExecutionStatusSchema = z.enum(['pending', 'running', 'completed', 'failed']);

export type SkillExecutionStatus = z.infer<typeof SkillExecutionStatusSchema>;

export const SkillExecutionSchema = z.object({
  id: IdSchema,
  sessionId: IdSchema.optional(),
  skillId: IdSchema,
  input: z.unknown(),
  output: z.unknown().optional(),
  status: SkillExecutionStatusSchema,
  startedAt: IsoDateSchema.optional(),
  completedAt: IsoDateSchema.optional(),
  error: z.string().optional(),
});

export type SkillExecution = z.infer<typeof SkillExecutionSchema>;

export const AgentPlanStepSchema = z.object({
  id: IdSchema,
  name: z.string().min(1),
  tool: z.string().min(1),
  input: z.unknown(),
  dependsOn: z.array(IdSchema),
  inputFrom: z.record(z.string().min(1), z.string().min(1)).optional(),
  estimatedStage: z.string().optional(),
});

export type AgentPlanStep = z.infer<typeof AgentPlanStepSchema>;

export const AgentPlanSchema = z.object({
  id: IdSchema,
  sessionId: IdSchema.optional(),
  goal: z.string().min(1),
  steps: z.array(AgentPlanStepSchema),
  createdAt: IsoDateSchema.optional(),
});

export type AgentPlan = z.infer<typeof AgentPlanSchema>;

export const AgentEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('plan.created'),
    sessionId: IdSchema,
    plan: AgentPlanSchema,
  }),
  z.object({
    type: z.literal('tool.called'),
    sessionId: IdSchema,
    toolCallId: IdSchema,
    tool: z.string().min(1),
    input: z.unknown(),
  }),
  z.object({
    type: z.literal('tool.result'),
    sessionId: IdSchema,
    toolCallId: IdSchema,
    output: z.unknown().optional(),
    error: z.string().optional(),
  }),
  z.object({
    type: z.literal('message.delta'),
    sessionId: IdSchema,
    messageId: IdSchema,
    delta: z.string(),
  }),
  z.object({
    type: z.literal('completed'),
    sessionId: IdSchema,
  }),
  z.object({
    type: z.literal('failed'),
    sessionId: IdSchema,
    error: z.string().min(1),
  }),
  z.object({
    type: z.literal('cancelled'),
    sessionId: IdSchema,
  }),
]);

export type AgentEvent = z.infer<typeof AgentEventSchema>;
