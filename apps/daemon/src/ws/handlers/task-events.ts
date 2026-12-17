import type { MessageEnvelope } from '@openscout/contracts';

import type { ExtensionMessageContext } from '../message-router.ts';

function handleTaskEvent(context: ExtensionMessageContext, envelope: MessageEnvelope): void {
  context.gateway.handleEnvelope(envelope);
}

export const taskEventHandlers = {
  'task.accepted': handleTaskEvent,
  'task.heartbeat': handleTaskEvent,
  'task.progress': handleTaskEvent,
  'task.result': handleTaskEvent,
  'task.completed': handleTaskEvent,
  'task.failed': handleTaskEvent,
} as const;
