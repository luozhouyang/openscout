import type { AgentMessage } from '@openscout/contracts';

import type { AgentUIMessage } from './types';

/**
 * Converts persisted agent rows into the AI SDK's UI message shape.
 *
 * Persisted parts are the source of truth; a row without parts falls back to
 * its text content. Tool rows are skipped because their result is already part
 * of the owning assistant message's tool part.
 */
export function toAgentUiMessages(messages: readonly AgentMessage[]): AgentUIMessage[] {
  const result: AgentUIMessage[] = [];

  for (const message of messages) {
    if (message.role === 'tool') continue;

    const parts =
      message.parts !== undefined && message.parts.length > 0
        ? (message.parts as unknown as AgentUIMessage['parts'])
        : ([{ type: 'text', text: message.content }] satisfies AgentUIMessage['parts']);

    result.push({ id: message.id, role: message.role, parts });
  }

  return result;
}
