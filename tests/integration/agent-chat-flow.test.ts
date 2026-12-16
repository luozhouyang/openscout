import type { LanguageModelV4StreamPart } from '@ai-sdk/provider';
import type {
  AgentChatCancelInput,
  AgentChatReconnectInput,
  AgentChatReconnectOutput,
  AgentChatStartInput,
  AgentMessage,
  AgentStreamEvent,
} from '@openscout/contracts';
import { createResearchAgent } from '@openscout/agent-runtime';
import { AgentRepository, type DatabaseHandle } from '@openscout/database';
import { jsonSchema, simulateReadableStream, tool, type UIMessageChunk } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentService } from '../../apps/desktop/src/main/agent/agent-service.ts';
import { AgentStreamRegistry } from '../../apps/desktop/src/main/agent/stream-registry.ts';
import {
  IpcChatTransport,
  type AgentChatInvoke,
  type AgentStreamSubscribe,
} from '../../apps/desktop/src/renderer/src/lib/chat-transport.ts';
import type { AgentUIMessage } from '../../apps/desktop/src/renderer/src/features/agent/types.ts';
import { createTestDatabase } from '../fixtures/database/seed.ts';

const NOW = '2026-12-07T00:00:00.000Z';
const SESSION_ID = 's1';
const GOAL = 'Find botanical wall art niches';
const ANSWER = 'done';

function streamStart(): LanguageModelV4StreamPart {
  return { type: 'stream-start', warnings: [] };
}

function textStart(id = 't1'): LanguageModelV4StreamPart {
  return { type: 'text-start', id };
}

function textDelta(delta: string, id = 't1'): LanguageModelV4StreamPart {
  return { type: 'text-delta', id, delta };
}

function textEnd(id = 't1'): LanguageModelV4StreamPart {
  return { type: 'text-end', id };
}

function finish(unified: 'stop' | 'tool-calls' = 'stop'): LanguageModelV4StreamPart {
  return {
    type: 'finish',
    finishReason: { unified, raw: undefined },
    usage: {
      inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
      outputTokens: { total: 1, text: 1, reasoning: undefined },
    },
  };
}

/** First model step: a complete `search` tool call. */
function toolCallChunks(): LanguageModelV4StreamPart[] {
  return [
    streamStart(),
    { type: 'tool-input-start', id: 'call-1', toolName: 'search' },
    { type: 'tool-input-delta', id: 'call-1', delta: '{"query":"wall art"}' },
    { type: 'tool-input-end', id: 'call-1' },
    {
      type: 'tool-call',
      toolCallId: 'call-1',
      toolName: 'search',
      input: '{"query":"wall art"}',
    },
    finish('tool-calls'),
  ];
}

/** Second model step: the final text answer after the tool result. */
function textChunks(text: string): LanguageModelV4StreamPart[] {
  return [streamStart(), textStart(), textDelta(text), textEnd(), finish()];
}

function sequenceModel(responses: LanguageModelV4StreamPart[][]): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    doStream: responses.map((chunks) => ({
      stream: simulateReadableStream({ chunks }),
    })),
  });
}

const searchTool = {
  search: tool({
    description: 'Searches marketplace listings',
    inputSchema: jsonSchema<{ query: string }>({
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
      additionalProperties: false,
    }),
    execute: async (input: { query: string }) => ({ items: 1, query: input.query }),
  }),
};

const USER_MESSAGE: AgentUIMessage = {
  id: 'u1',
  role: 'user',
  parts: [{ type: 'text', text: GOAL }],
};

/**
 * Real IPC wiring: the renderer transport invokes the real `AgentService` and
 * subscribes to the real `AgentStreamRegistry` through the same
 * `agent.stream` event fan-out the preload bridge provides.
 */
function createWiring(service: AgentService) {
  const listeners = new Set<(payload: AgentStreamEvent) => void>();

  const subscribe: AgentStreamSubscribe = (_event, listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const sender = {
    send(_channel: string, payload: unknown): void {
      for (const listener of listeners) {
        listener(payload as AgentStreamEvent);
      }
    },
  };

  function invoke(
    channel: 'agent.chat.start',
    input: AgentChatStartInput,
  ): Promise<{ runId: string }>;
  function invoke(
    channel: 'agent.chat.cancel',
    input: AgentChatCancelInput,
  ): Promise<{ cancelled: boolean }>;
  function invoke(
    channel: 'agent.chat.reconnect',
    input: AgentChatReconnectInput,
  ): Promise<AgentChatReconnectOutput>;
  function invoke(channel: string, input: unknown): Promise<unknown> {
    switch (channel) {
      case 'agent.chat.start':
        return service.startChat(input as AgentChatStartInput, sender);
      case 'agent.chat.cancel':
        return service.cancel(input as AgentChatCancelInput);
      case 'agent.chat.reconnect':
        return Promise.resolve(service.reconnect(input as AgentChatReconnectInput));
      default:
        return Promise.reject(new Error(`Unexpected agent channel: ${channel}`));
    }
  }

  return { invoke: invoke as AgentChatInvoke, subscribe };
}

function partsOf(message: AgentMessage | undefined): Array<Record<string, unknown>> {
  return (message?.parts ?? []).filter(
    (part): part is Record<string, unknown> => typeof part === 'object' && part !== null,
  );
}

describe('agent chat flow', () => {
  let handle: DatabaseHandle;

  beforeEach(() => {
    handle = createTestDatabase();
  });

  afterEach(() => {
    handle.close();
  });

  it('streams a tool call through the renderer transport and persists the result', async () => {
    const repository = new AgentRepository(handle.db);
    const model = sequenceModel([toolCallChunks(), textChunks(ANSWER)]);
    const service = new AgentService({
      resolveModel: async () => ({ model, modelId: 'mock-model-v1' }),
      createAgent: (resolvedModel) =>
        createResearchAgent({
          model: resolvedModel,
          tools: searchTool,
          instructions: 'test instructions',
        }),
      repository,
      streams: new AgentStreamRegistry(),
      now: () => NOW,
    });

    const { invoke, subscribe } = createWiring(service);

    // Capture a mid-run reconnect on the first forwarded chunk: the registry
    // has buffered it and the session still maps to the active run.
    let startedRunId: string | undefined;
    let midRunReconnect: AgentChatReconnectOutput | undefined;
    const unsubscribeProbe = subscribe('agent.stream', (payload) => {
      startedRunId ??= payload.runId;
      midRunReconnect ??= service.reconnect({ sessionId: SESSION_ID });
    });

    const transport = new IpcChatTransport({ invoke, subscribe, sessionId: SESSION_ID });

    try {
      const stream = await transport.sendMessages({
        chatId: SESSION_ID,
        trigger: 'submit-message',
        messageId: undefined,
        messages: [USER_MESSAGE],
        abortSignal: undefined,
      });

      const chunks: UIMessageChunk[] = [];
      for await (const chunk of stream) {
        chunks.push(chunk);
      }

      const types: string[] = chunks.map((chunk) => chunk.type);
      expect(types[0]).toBe('start');
      expect(types).toContain('tool-input-available');
      expect(types).toContain('tool-output-available');
      expect(types).toContain('text-delta');
      expect(types).toContain('finish');

      const indexOf = (type: string): number => types.indexOf(type);
      expect(indexOf('tool-input-available')).toBeLessThan(indexOf('tool-output-available'));
      expect(indexOf('tool-output-available')).toBeLessThan(indexOf('text-delta'));
      expect(indexOf('text-delta')).toBeLessThan(indexOf('finish'));

      const text = chunks
        .map((chunk) =>
          chunk.type === 'text-delta' ? ((chunk as { delta?: string }).delta ?? '') : '',
        )
        .join('');
      expect(text).toBe(ANSWER);

      const toolInput = chunks.find((chunk) => chunk.type === 'tool-input-available') as
        | { toolName?: string; input?: unknown }
        | undefined;
      expect(toolInput).toMatchObject({ toolName: 'search', input: { query: 'wall art' } });

      const toolOutput = chunks.find((chunk) => chunk.type === 'tool-output-available') as
        | { output?: unknown }
        | undefined;
      expect(toolOutput?.output).toMatchObject({ items: 1 });

      // Reconnect during the run replays the run id and its buffered chunks.
      expect(startedRunId).toBeDefined();
      expect(midRunReconnect?.runId).toBe(startedRunId);
      expect(midRunReconnect?.chunks.length ?? 0).toBeGreaterThan(0);

      await vi.waitFor(
        () => {
          const session = repository.getSession(SESSION_ID);
          if (session?.status !== 'completed') {
            throw new Error('session is not completed yet');
          }
        },
        { timeout: 5_000 },
      );

      const messages = repository.listMessages(SESSION_ID);
      expect(messages.find((message) => message.role === 'user')?.content).toBe(GOAL);

      const assistant = messages.find((message) => message.role === 'assistant');
      expect(assistant?.content).toBe(ANSWER);
      const parts = partsOf(assistant);

      expect(parts.some((part) => part['type'] === 'text' && part['text'] === ANSWER)).toBe(true);
      const toolPart = parts.find((part) => part['type'] === 'tool-search');
      expect(toolPart).toMatchObject({
        type: 'tool-search',
        toolCallId: 'call-1',
        state: 'output-available',
        input: { query: 'wall art' },
        output: { items: 1, query: 'wall art' },
      });

      const toolCalls = repository.listToolCalls(SESSION_ID);
      expect(toolCalls).toHaveLength(1);
      expect(toolCalls[0]).toMatchObject({
        id: 'call-1',
        tool: 'search',
        input: { query: 'wall art' },
        output: { items: 1, query: 'wall art' },
        status: 'succeeded',
      });
      expect(toolCalls[0]?.startedAt).toBe(NOW);
      expect(toolCalls[0]?.completedAt).toBe(NOW);

      const session = repository.getSession(SESSION_ID);
      expect(session?.status).toBe('completed');
      expect(session?.goal).toBe(GOAL);
      expect(session?.metadata['model']).toBe('mock-model-v1');
      expect(session?.metadata['totalTokens']).toBeGreaterThan(0);
      expect(session?.metadata['inputTokens']).toBeGreaterThan(0);
      expect(session?.metadata['outputTokens']).toBeGreaterThan(0);

      // The terminal run disposes its replay buffer once the transport closed.
      await vi.waitFor(() => {
        expect(service.reconnect({ sessionId: SESSION_ID })).toEqual({ chunks: [] });
      });
    } finally {
      unsubscribeProbe();
    }
  });
});
