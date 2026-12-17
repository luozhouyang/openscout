import type { MessageEnvelope } from '@openscout/contracts';

import type { ExtensionMessageContext } from '../message-router.ts';

export async function handleQuickCollect(
  context: ExtensionMessageContext,
  envelope: MessageEnvelope,
): Promise<void> {
  await context.quickHandler.handleLegacy(envelope.payload);
}

export async function handleQuickCaptureRequest(
  context: ExtensionMessageContext,
  envelope: MessageEnvelope,
): Promise<void> {
  await context.quickHandler.handleRequest(envelope.payload);
}
