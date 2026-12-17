import type { MessageEnvelope } from '@openscout/contracts';

import type { ExtensionMessageContext } from '../message-router.ts';

export async function handleSocialCaptureBatch(
  context: ExtensionMessageContext,
  envelope: MessageEnvelope,
): Promise<void> {
  await context.socialCapture.handleEnvelope(envelope);
}

export async function handleSocialCaptureStatus(
  context: ExtensionMessageContext,
  envelope: MessageEnvelope,
): Promise<void> {
  await context.socialCapture.handleEnvelope(envelope);
}
