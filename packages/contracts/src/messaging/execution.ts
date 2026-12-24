import { z } from 'zod';

import {
  CommandAckSchema,
  ExecutionCommandPayloadSchema,
  ExecutionCommandSchema,
  ExecutionDispatchPayloadSchema,
  ExecutionEventSchema,
  ResultBatchAckPayloadSchema,
  ResultBatchRejectPayloadSchema,
  ResultBatchSchema,
} from '../domain/task-execution.ts';
import { IdSchema, IsoDateSchema, JsonObjectSchema } from '../schemas/primitives.ts';

// ---------------------------------------------------------------------------
// Capability negotiation (§13, §38)
// ---------------------------------------------------------------------------

export const TASK_EXECUTION_V2_FEATURE = 'task-execution-v2';
export const RESULT_BATCH_V2_FEATURE = 'result-batch-v2';
export const CHECKPOINT_SYNC_V1_FEATURE = 'checkpoint-sync-v1';

export const PROTOCOL_FEATURE_TASK_EXECUTION_V2 = TASK_EXECUTION_V2_FEATURE;
export const PROTOCOL_FEATURE_RESULT_BATCH_V2 = RESULT_BATCH_V2_FEATURE;
export const PROTOCOL_FEATURE_CHECKPOINT_SYNC_V1 = CHECKPOINT_SYNC_V1_FEATURE;

/** Features that must be negotiated before sending v2 business messages. */
export const EXECUTION_V2_FEATURES = [
  TASK_EXECUTION_V2_FEATURE,
  RESULT_BATCH_V2_FEATURE,
  CHECKPOINT_SYNC_V1_FEATURE,
] as const;

export const ExecutionV2FeatureSchema = z.enum(EXECUTION_V2_FEATURES);

export type ExecutionV2Feature = z.infer<typeof ExecutionV2FeatureSchema>;

export function hasProtocolFeature(
  features: readonly string[] | undefined,
  feature: string,
): boolean {
  return features?.includes(feature) ?? false;
}

export function supportsTaskExecutionV2(features: readonly string[] | undefined): boolean {
  return hasProtocolFeature(features, TASK_EXECUTION_V2_FEATURE);
}

export function supportsResultBatchV2(features: readonly string[] | undefined): boolean {
  return hasProtocolFeature(features, RESULT_BATCH_V2_FEATURE);
}

export function supportsCheckpointSyncV1(features: readonly string[] | undefined): boolean {
  return hasProtocolFeature(features, CHECKPOINT_SYNC_V1_FEATURE);
}

/** True only when every v2 execution capability was negotiated. */
export function supportsExecutionProtocolV2(features: readonly string[] | undefined): boolean {
  return EXECUTION_V2_FEATURES.every((feature) => hasProtocolFeature(features, feature));
}

// ---------------------------------------------------------------------------
// Message types (§13, §38)
// ---------------------------------------------------------------------------

export const TASK_DISPATCH_MESSAGE_TYPE = 'task.dispatch';
export const EXECUTION_DISPATCH_MESSAGE_TYPE = 'execution.dispatch';
export const TASK_CANCEL_MESSAGE_TYPE = 'task.cancel';
export const TASK_CANCEL_ACK_MESSAGE_TYPE = 'task.cancel.ack';
export const TASK_PAUSE_MESSAGE_TYPE = 'task.pause';
export const TASK_PAUSE_ACK_MESSAGE_TYPE = 'task.pause.ack';
export const TASK_RESUME_MESSAGE_TYPE = 'task.resume';
export const TASK_RESUME_ACK_MESSAGE_TYPE = 'task.resume.ack';
export const EXECUTION_COMMAND_MESSAGE_TYPE = 'execution.command';
export const EXECUTION_COMMAND_ACK_MESSAGE_TYPE = 'execution.command.ack';
export const EXECUTION_EVENT_MESSAGE_TYPE = 'execution.event';
export const RESULT_BATCH_MESSAGE_TYPE = 'result.batch';
export const RESULT_BATCH_ACK_MESSAGE_TYPE = 'result.batch.ack';
export const RESULT_BATCH_REJECT_MESSAGE_TYPE = 'result.batch.reject';
export const PROTOCOL_ERROR_MESSAGE_TYPE = 'protocol.error';
export const EXECUTION_ERROR_MESSAGE_TYPE = 'execution.error';

export const EXECUTION_MESSAGE_TYPES = [
  TASK_DISPATCH_MESSAGE_TYPE,
  EXECUTION_DISPATCH_MESSAGE_TYPE,
  TASK_CANCEL_MESSAGE_TYPE,
  TASK_CANCEL_ACK_MESSAGE_TYPE,
  TASK_PAUSE_MESSAGE_TYPE,
  TASK_PAUSE_ACK_MESSAGE_TYPE,
  TASK_RESUME_MESSAGE_TYPE,
  TASK_RESUME_ACK_MESSAGE_TYPE,
  EXECUTION_COMMAND_MESSAGE_TYPE,
  EXECUTION_COMMAND_ACK_MESSAGE_TYPE,
  EXECUTION_EVENT_MESSAGE_TYPE,
  'execution.accepted',
  'execution.started',
  'execution.checkpoint',
  'execution.progress',
  'execution.heartbeat',
  'execution.completed',
  'execution.partial',
  'execution.failed',
  'execution.cancelled',
  RESULT_BATCH_MESSAGE_TYPE,
  RESULT_BATCH_ACK_MESSAGE_TYPE,
  RESULT_BATCH_REJECT_MESSAGE_TYPE,
  PROTOCOL_ERROR_MESSAGE_TYPE,
  EXECUTION_ERROR_MESSAGE_TYPE,
] as const;

export const ExecutionMessageTypeSchema = z.enum(EXECUTION_MESSAGE_TYPES);

export type ExecutionMessageType = z.infer<typeof ExecutionMessageTypeSchema>;

export const EXECUTION_MESSAGE_TYPE = {
  TASK_DISPATCH: TASK_DISPATCH_MESSAGE_TYPE,
  EXECUTION_DISPATCH: EXECUTION_DISPATCH_MESSAGE_TYPE,
  TASK_CANCEL: TASK_CANCEL_MESSAGE_TYPE,
  TASK_CANCEL_ACK: TASK_CANCEL_ACK_MESSAGE_TYPE,
  TASK_PAUSE: TASK_PAUSE_MESSAGE_TYPE,
  TASK_PAUSE_ACK: TASK_PAUSE_ACK_MESSAGE_TYPE,
  TASK_RESUME: TASK_RESUME_MESSAGE_TYPE,
  TASK_RESUME_ACK: TASK_RESUME_ACK_MESSAGE_TYPE,
  EXECUTION_COMMAND: EXECUTION_COMMAND_MESSAGE_TYPE,
  EXECUTION_COMMAND_ACK: EXECUTION_COMMAND_ACK_MESSAGE_TYPE,
  EXECUTION_EVENT: EXECUTION_EVENT_MESSAGE_TYPE,
  RESULT_BATCH: RESULT_BATCH_MESSAGE_TYPE,
  RESULT_BATCH_ACK: RESULT_BATCH_ACK_MESSAGE_TYPE,
  RESULT_BATCH_REJECT: RESULT_BATCH_REJECT_MESSAGE_TYPE,
  PROTOCOL_ERROR: PROTOCOL_ERROR_MESSAGE_TYPE,
  EXECUTION_ERROR: EXECUTION_ERROR_MESSAGE_TYPE,
} as const;

// ---------------------------------------------------------------------------
// Error payload (§38.5)
// ---------------------------------------------------------------------------

export const ProtocolErrorPayloadSchema = z.object({
  code: z.string().min(1),
  message: z.string().min(1),
  retryable: z.boolean().optional(),
  /** Original message id that could not be processed, when available. */
  messageId: IdSchema.optional(),
  details: JsonObjectSchema.optional(),
});

export type ProtocolErrorPayload = z.infer<typeof ProtocolErrorPayloadSchema>;

// ---------------------------------------------------------------------------
// v2 Business Envelope (§13)
// ---------------------------------------------------------------------------

export const BusinessEnvelopeSchema = z.object({
  protocolVersion: z.literal(2),

  messageId: IdSchema,
  messageType: z.string().min(1),

  taskId: IdSchema,
  attemptId: IdSchema,
  executionId: IdSchema,

  timestamp: IsoDateSchema,
  payload: z.record(z.string(), z.unknown()),
});

export type BusinessEnvelope<T = unknown> = Omit<
  z.infer<typeof BusinessEnvelopeSchema>,
  'payload'
> & { payload: T };

/** v2 alias kept explicit so v1 `MessageEnvelopeSchema` stays untouched. */
export const MessageEnvelopeV2Schema = BusinessEnvelopeSchema;
export type MessageEnvelopeV2<T = unknown> = BusinessEnvelope<T>;

const TaskCommandPayloadSchema = z.union([ExecutionCommandPayloadSchema, ExecutionCommandSchema]);

/**
 * Payload schema per v2 message type. `task.*` and `execution.*` aliases share
 * payloads so both documented spellings validate identically.
 */
export const EXECUTION_MESSAGE_PAYLOAD_SCHEMAS = {
  [TASK_DISPATCH_MESSAGE_TYPE]: ExecutionDispatchPayloadSchema,
  [EXECUTION_DISPATCH_MESSAGE_TYPE]: ExecutionDispatchPayloadSchema,
  [TASK_CANCEL_MESSAGE_TYPE]: TaskCommandPayloadSchema,
  [TASK_CANCEL_ACK_MESSAGE_TYPE]: CommandAckSchema,
  [TASK_PAUSE_MESSAGE_TYPE]: TaskCommandPayloadSchema,
  [TASK_PAUSE_ACK_MESSAGE_TYPE]: CommandAckSchema,
  [TASK_RESUME_MESSAGE_TYPE]: TaskCommandPayloadSchema,
  [TASK_RESUME_ACK_MESSAGE_TYPE]: CommandAckSchema,
  [EXECUTION_COMMAND_MESSAGE_TYPE]: TaskCommandPayloadSchema,
  [EXECUTION_COMMAND_ACK_MESSAGE_TYPE]: CommandAckSchema,
  [EXECUTION_EVENT_MESSAGE_TYPE]: ExecutionEventSchema,
  'execution.accepted': ExecutionEventSchema,
  'execution.started': ExecutionEventSchema,
  'execution.checkpoint': ExecutionEventSchema,
  'execution.progress': ExecutionEventSchema,
  'execution.heartbeat': ExecutionEventSchema,
  'execution.completed': ExecutionEventSchema,
  'execution.partial': ExecutionEventSchema,
  'execution.failed': ExecutionEventSchema,
  'execution.cancelled': ExecutionEventSchema,
  [RESULT_BATCH_MESSAGE_TYPE]: ResultBatchSchema,
  [RESULT_BATCH_ACK_MESSAGE_TYPE]: ResultBatchAckPayloadSchema,
  [RESULT_BATCH_REJECT_MESSAGE_TYPE]: ResultBatchRejectPayloadSchema,
  [PROTOCOL_ERROR_MESSAGE_TYPE]: ProtocolErrorPayloadSchema,
  [EXECUTION_ERROR_MESSAGE_TYPE]: ProtocolErrorPayloadSchema,
} as const satisfies Record<ExecutionMessageType, z.ZodType>;

export type ExecutionMessagePayload<T extends ExecutionMessageType> = z.infer<
  (typeof EXECUTION_MESSAGE_PAYLOAD_SCHEMAS)[T]
>;

export type ExecutionEnvelope<T = unknown> = Omit<
  z.infer<typeof BusinessEnvelopeSchema>,
  'messageType' | 'payload'
> & { messageType: ExecutionMessageType; payload: T };

export type ExecutionMessageFor<T extends ExecutionMessageType> = ExecutionEnvelope<
  ExecutionMessagePayload<T>
> & { messageType: T };

export type ExecutionMessage = {
  [T in ExecutionMessageType]: ExecutionMessageFor<T>;
}[ExecutionMessageType];

/** Validated v2 business envelope bound to a known message type. */
export const ExecutionEnvelopeSchema = BusinessEnvelopeSchema.extend({
  messageType: ExecutionMessageTypeSchema,
}).transform((envelope, ctx): ExecutionEnvelope<Record<string, unknown>> => {
  const payloadSchema = EXECUTION_MESSAGE_PAYLOAD_SCHEMAS[envelope.messageType];
  const result = payloadSchema.safeParse(envelope.payload);
  if (!result.success) {
    for (const issue of result.error.issues) {
      ctx.addIssue({
        code: 'custom',
        path: ['payload', ...issue.path],
        message: issue.message,
      });
    }
    return envelope as ExecutionEnvelope<Record<string, unknown>>;
  }
  return {
    ...envelope,
    payload: result.data as Record<string, unknown>,
  };
});

/** Same schema as `ExecutionEnvelopeSchema`; message types are exhaustive. */
export const ExecutionMessageSchema = ExecutionEnvelopeSchema;

/** Parses a complete v2 business message, validating envelope and payload. */
export function parseExecutionMessage(input: unknown): ExecutionMessage {
  const envelope = ExecutionMessageSchema.parse(input);
  return envelope as unknown as ExecutionMessage;
}
