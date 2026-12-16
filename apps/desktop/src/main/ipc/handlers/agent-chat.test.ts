import type {
  AgentChatCancelInput,
  AgentChatReconnectInput,
  AgentChatStartInput,
  AgentGetSessionOutput,
  AgentSession,
} from '@openscout/contracts';
import { describe, expect, it, vi } from 'vitest';

import { createAgentChatIpcHandlers } from './agent-chat';

const START_INPUT: AgentChatStartInput = {
  sessionId: 's1',
  messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }],
  trigger: 'submit-message',
};

const SESSION: AgentSession = {
  id: 's1',
  goal: 'Find wall art niches',
  status: 'active',
  createdAt: '2026-12-07T00:00:00.000Z',
  metadata: {},
};

function service() {
  return {
    startChat: vi.fn(async () => ({ runId: 'r1' })),
    cancel: vi.fn(async () => ({ cancelled: true })),
    reconnect: vi.fn(() => ({ runId: 'r1', chunks: [] })),
    getSession: vi.fn((): AgentGetSessionOutput => ({
      session: SESSION,
      messages: [],
    })),
    listSessions: vi.fn((): AgentSession[] => [SESSION]),
    updateSession: vi.fn((input: { sessionId: string; goal: string }): AgentSession => ({
      ...SESSION,
      id: input.sessionId,
      goal: input.goal,
    })),
    deleteSession: vi.fn(() => ({ deleted: true })),
  };
}

describe('createAgentChatIpcHandlers', () => {
  it('validates input and forwards the sender to startChat', async () => {
    const agent = service();
    const handlers = createAgentChatIpcHandlers(agent);
    const sender = { id: 1, send: vi.fn() };

    const result = await handlers.start(START_INPUT, sender);

    expect(result).toEqual({ runId: 'r1' });
    expect(agent.startChat).toHaveBeenCalledWith(START_INPUT, sender);
  });

  it('fails closed when start has no IPC sender', async () => {
    const agent = service();
    const handlers = createAgentChatIpcHandlers(agent);

    await expect(handlers.start(START_INPUT, undefined)).rejects.toMatchObject({
      name: 'AppError',
      code: 'INTERNAL_ERROR',
      message: 'IPC sender is unavailable',
    });
    expect(agent.startChat).not.toHaveBeenCalled();
  });

  it('delegates cancel, reconnect, getSession and listSessions', async () => {
    const agent = service();
    const handlers = createAgentChatIpcHandlers(agent);

    const cancelInput: AgentChatCancelInput = { sessionId: 's1', runId: 'r1' };
    const reconnectInput: AgentChatReconnectInput = { sessionId: 's1' };

    await expect(handlers.cancel(cancelInput)).resolves.toEqual({ cancelled: true });
    expect(agent.cancel).toHaveBeenCalledWith(cancelInput);

    expect(handlers.reconnect(reconnectInput)).toEqual({ runId: 'r1', chunks: [] });
    expect(agent.reconnect).toHaveBeenCalledWith(reconnectInput);

    expect(handlers.getSession({ sessionId: 's1' })).toEqual({ session: SESSION, messages: [] });
    expect(agent.getSession).toHaveBeenCalledWith({ sessionId: 's1' });

    expect(handlers.listSessions()).toEqual([SESSION]);
    expect(agent.listSessions).toHaveBeenCalledTimes(1);
  });

  it('delegates updateSession and deleteSession', async () => {
    const agent = service();
    const handlers = createAgentChatIpcHandlers(agent);

    expect(handlers.updateSession({ sessionId: 's1', goal: 'Renamed goal' })).toMatchObject({
      id: 's1',
      goal: 'Renamed goal',
    });
    expect(agent.updateSession).toHaveBeenCalledWith({ sessionId: 's1', goal: 'Renamed goal' });

    expect(handlers.deleteSession({ sessionId: 's1' })).toEqual({ deleted: true });
    expect(agent.deleteSession).toHaveBeenCalledWith({ sessionId: 's1' });
  });
});
