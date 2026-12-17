import { z } from 'zod';

import {
  AgentStreamEventSchema,
  ExtensionPairingRequestSchema,
  ExtensionStatusSchema,
  MessageEnvelopeSchema,
  ProductReviewAnalysisUpdatedEventSchema,
  ResearchRunSchema,
  ResearchTaskProgressEventSchema,
  ResearchTaskSchema,
  SocialCaptureRunSummarySchema,
  UpdateStatusSchema,
  type MessageEnvelope,
} from '@openscout/contracts';

export const uiEventPayloadSchemas = {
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

export type UiEventChannel = keyof typeof uiEventPayloadSchemas;

export type UiEventPayload<K extends UiEventChannel> = z.output<(typeof uiEventPayloadSchemas)[K]>;

export const UiReadyMessageSchema = z.object({
  type: z.literal('ready'),
});

const uiEventMessageSchemas = Object.entries(uiEventPayloadSchemas).map(([event, payload]) =>
  z.object({
    type: z.literal('event'),
    event: z.literal(event),
    payload,
  }),
);

export const UiEventMessageSchema = z.discriminatedUnion(
  'event',
  uiEventMessageSchemas as [
    (typeof uiEventMessageSchemas)[number],
    ...(typeof uiEventMessageSchemas)[number][],
  ],
);

export const UiServerMessageSchema = z.union([UiReadyMessageSchema, UiEventMessageSchema]);

export type UiReadyMessage = z.infer<typeof UiReadyMessageSchema>;
export type UiEventMessage = z.infer<typeof UiEventMessageSchema>;
export type UiServerMessage = z.infer<typeof UiServerMessageSchema>;

/** The UI event socket is server-push only today; there are no client frames. */
export const UiClientMessageSchema = z.never();
export type UiClientMessage = z.infer<typeof UiClientMessageSchema>;

/** Extension WebSocket messages use the existing channel envelope contract. */
export const ExtensionWsMessageSchema = MessageEnvelopeSchema;
export type ExtensionWsMessage = MessageEnvelope;
