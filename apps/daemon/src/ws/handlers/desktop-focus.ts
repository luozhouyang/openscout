import type { MessageEnvelope } from '@openscout/contracts';

import type { ExtensionMessageContext } from '../message-router.ts';

export function handleDesktopFocus(
  context: ExtensionMessageContext,
  envelope: MessageEnvelope,
): void {
  context.gateway.handleEnvelope(envelope);
}
