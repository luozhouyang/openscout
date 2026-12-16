import type {
  AgentChatCancelInput,
  AgentChatReconnectInput,
  AgentChatReconnectOutput,
  AgentChatStartInput,
  AgentGetSessionOutput,
  AgentSession,
  AgentSessionIdInput,
  AgentSessionUpdateInput,
} from '@openscout/contracts';
import { AppError } from '@openscout/shared';

import type { IpcEventSender } from '../router';

/**
 * `agent.chat.*` / `agent.listSessions` / `agent.getSession` IPC handlers.
 *
 * The desktop `AgentService` is injected structurally (it is the only caller
 * that needs Electron's `WebContents`), so this module stays free of Electron
 * and of a runtime dependency on the router. Registration is intentionally not
 * performed here (Task 7 owns the router):
 *
 *   agentChat: createAgentChatIpcHandlers(agentService)
 */

/** The callable surface Task 7 registers for the agent chat channels. */
export interface AgentChatIpcHandlerService {
  startChat(input: AgentChatStartInput, sender: IpcEventSender): Promise<{ runId: string }>;
  cancel(input: AgentChatCancelInput): Promise<{ cancelled: boolean }>;
  reconnect(input: AgentChatReconnectInput): AgentChatReconnectOutput;
  getSession(input: AgentSessionIdInput): AgentGetSessionOutput | undefined;
  listSessions(): AgentSession[];
  updateSession(input: AgentSessionUpdateInput): AgentSession;
  deleteSession(input: AgentSessionIdInput): { deleted: boolean };
}

/**
 * Handler map consumed by the router. `start` accepts an optional sender
 * because the router's event type makes it optional: the start handler is the
 * only channel that needs to push `agent.stream` events back to the renderer,
 * and a missing sender must fail closed instead of silently dropping chunks.
 */
export interface AgentChatIpcHandlers {
  start(input: AgentChatStartInput, sender: IpcEventSender | undefined): Promise<{ runId: string }>;
  cancel(input: AgentChatCancelInput): Promise<{ cancelled: boolean }>;
  reconnect(input: AgentChatReconnectInput): AgentChatReconnectOutput;
  getSession(input: AgentSessionIdInput): AgentGetSessionOutput | undefined;
  listSessions(): AgentSession[];
  updateSession(input: AgentSessionUpdateInput): AgentSession;
  deleteSession(input: AgentSessionIdInput): { deleted: boolean };
}

function requireSender(sender: IpcEventSender | undefined): IpcEventSender {
  if (sender === undefined) {
    // Mirrors the router guard so a direct caller (test, future transport)
    // cannot start a run whose stream has nowhere to go.
    throw new AppError('INTERNAL_ERROR', 'IPC sender is unavailable');
  }
  return sender;
}

export function createAgentChatIpcHandlers(
  service: AgentChatIpcHandlerService,
): AgentChatIpcHandlers {
  return {
    start(input, sender) {
      // Async so a missing sender rejects (rather than throwing before the
      // returned promise exists), matching every other IPC handler.
      return Promise.resolve().then(() => service.startChat(input, requireSender(sender)));
    },
    cancel(input) {
      return service.cancel(input);
    },
    reconnect(input) {
      return service.reconnect(input);
    },
    getSession(input) {
      return service.getSession(input);
    },
    listSessions() {
      return service.listSessions();
    },
    updateSession(input) {
      return service.updateSession(input);
    },
    deleteSession(input) {
      return service.deleteSession(input);
    },
  };
}
