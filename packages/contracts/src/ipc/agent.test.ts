import { describe, expect, it } from 'vitest';

import {
  AgentChatReconnectInputSchema,
  AgentChatReconnectOutputSchema,
  AgentChatStartInputSchema,
  AgentGetSessionOutputSchema,
  AgentStreamEventSchema,
} from './api.ts';

describe('agent chat contracts', () => {
  it('accepts UI messages and a trigger', () => {
    const parsed = AgentChatStartInputSchema.parse({
      sessionId: 's1',
      messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }],
      trigger: 'submit-message',
    });
    expect(parsed.messages).toHaveLength(1);
  });

  it('rejects an unknown trigger', () => {
    expect(() =>
      AgentChatStartInputSchema.parse({
        sessionId: 's1',
        messages: [],
        trigger: 'nope',
      }),
    ).toThrow();
  });

  it('validates a stream envelope', () => {
    expect(
      AgentStreamEventSchema.parse({
        runId: 'r1',
        seq: 0,
        chunk: { type: 'text-delta', id: 't1', delta: 'hi' },
      }),
    ).toMatchObject({ runId: 'r1', seq: 0 });
  });

  it('accepts a reconnect request and response', () => {
    expect(AgentChatReconnectInputSchema.parse({ sessionId: 's1' })).toEqual({ sessionId: 's1' });
    expect(
      AgentChatReconnectOutputSchema.parse({
        runId: 'r1',
        chunks: [{ id: 'm1', role: 'assistant', parts: [] }],
      }),
    ).toEqual({ runId: 'r1', chunks: [{ id: 'm1', role: 'assistant', parts: [] }] });
    expect(AgentChatReconnectOutputSchema.parse({ chunks: [] })).toEqual({ chunks: [] });
  });

  it('validates a getSession response', () => {
    expect(
      AgentGetSessionOutputSchema.parse({
        session: {
          id: 's1',
          goal: 'find niches',
          status: 'active',
          metadata: {},
          createdAt: '2026-12-07T00:00:00.000Z',
        },
        messages: [
          {
            id: 'm1',
            sessionId: 's1',
            role: 'assistant',
            content: 'hello',
            parts: [{ type: 'text', text: 'hello' }],
            createdAt: '2026-12-07T00:00:01.000Z',
          },
        ],
      }).messages,
    ).toHaveLength(1);
  });

  it('accepts an optional provider and reasoning level on chat start', () => {
    const parsed = AgentChatStartInputSchema.parse({
      sessionId: 's1',
      messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }],
      trigger: 'submit-message',
      providerId: 'p1',
      reasoning: 'high',
    });

    expect(parsed.providerId).toBe('p1');
    expect(parsed.reasoning).toBe('high');
  });

  it('rejects an unknown reasoning level', () => {
    expect(() =>
      AgentChatStartInputSchema.parse({
        sessionId: 's1',
        messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }],
        trigger: 'submit-message',
        reasoning: 'turbo',
      }),
    ).toThrow();
  });
});
