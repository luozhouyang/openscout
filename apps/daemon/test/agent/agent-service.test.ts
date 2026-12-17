import type { LanguageModelV4StreamPart } from '@ai-sdk/provider';
import type {
  AgentChatStartInput,
  AgentMessage,
  AgentSession,
  AgentToolCall,
} from '@openscout/contracts';
import { createResearchAgent } from '@openscout/agent-runtime';
import { AppError } from '@openscout/shared';
import { jsonSchema, simulateReadableStream, tool } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it, vi } from 'vitest';

import {
  AgentService,
  type AgentRepositoryPort,
  type AgentServiceOptions,
  type StreamSender,
} from '../../src/agent/agent-service.ts';
import { AgentStreamRegistry } from '../../src/agent/stream-registry.ts';

const NOW = '2026-12-07T00:00:00.000Z';

interface FakeRepository extends AgentRepositoryPort {
  readonly sessions: Map<string, AgentSession>;
  readonly messages: AgentMessage[];
  readonly toolCalls: AgentToolCall[];
  readonly toolCallHistory: AgentToolCall[];
}

function createRepository(): FakeRepository {
  const sessions = new Map<string, AgentSession>();
  const messages: AgentMessage[] = [];
  const toolCalls: AgentToolCall[] = [];
  const toolCallHistory: AgentToolCall[] = [];

  return {
    sessions,
    messages,
    toolCalls,
    toolCallHistory,
    saveSession: vi.fn((session: AgentSession) => {
      sessions.set(session.id, session);
    }),
    getSession: vi.fn((sessionId: string) => sessions.get(sessionId)),
    listSessions: vi.fn(() => [...sessions.values()]),
    updateSessionGoal: vi.fn((sessionId: string, goal: string) => {
      const existing = sessions.get(sessionId);
      if (existing === undefined) return undefined;
      const updated = { ...existing, goal, updatedAt: NOW };
      sessions.set(sessionId, updated);
      return updated;
    }),
    deleteSession: vi.fn((sessionId: string) => {
      const deleted = sessions.delete(sessionId);
      for (let index = messages.length - 1; index >= 0; index -= 1) {
        if (messages[index]?.sessionId === sessionId) messages.splice(index, 1);
      }
      for (let index = toolCalls.length - 1; index >= 0; index -= 1) {
        if (toolCalls[index]?.sessionId === sessionId) toolCalls.splice(index, 1);
      }
      return deleted;
    }),
    saveMessage: vi.fn((message: AgentMessage) => {
      // Upsert by id, like the real repository: a repeated write must replace
      // the row instead of appending a duplicate.
      const index = messages.findIndex((existing) => existing.id === message.id);
      if (index === -1) {
        messages.push(message);
      } else {
        messages[index] = message;
      }
    }),
    listMessages: vi.fn((sessionId: string) =>
      messages.filter((message) => message.sessionId === sessionId),
    ),
    saveToolCall: vi.fn((call: AgentToolCall) => {
      toolCallHistory.push(call);
      const index = toolCalls.findIndex((existing) => existing.id === call.id);
      if (index === -1) {
        toolCalls.push(call);
      } else {
        toolCalls[index] = call;
      }
    }),
  };
}

interface RecordingSender extends StreamSender {
  readonly payloads: Array<Record<string, unknown>>;
}

function recordingSender(): RecordingSender {
  const payloads: Array<Record<string, unknown>> = [];
  return {
    payloads,
    send(channel, payload) {
      expect(channel).toBe('agent.stream');
      payloads.push(payload as Record<string, unknown>);
    },
  };
}

function startInput(overrides: Partial<AgentChatStartInput> = {}): AgentChatStartInput {
  return {
    sessionId: 's1',
    messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }],
    trigger: 'submit-message',
    ...overrides,
  };
}

function createService(
  repository: FakeRepository,
  overrides: {
    createModel?: AgentServiceOptions['createModel'];
    resolveModel?: AgentServiceOptions['resolveModel'];
    createAgent: AgentServiceOptions['createAgent'];
    createId?: () => string;
    secrets?: readonly string[];
    resolveSecrets?: AgentServiceOptions['resolveSecrets'];
    streams?: AgentStreamRegistry;
  },
): AgentService {
  const { createId = () => 'run-1', ...rest } = overrides;
  return new AgentService({
    repository,
    streams: new AgentStreamRegistry(),
    now: () => NOW,
    createId,
    ...rest,
  });
}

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

function toolCallChunks(): LanguageModelV4StreamPart[] {
  return [
    streamStart(),
    { type: 'tool-input-start', id: 'call-1', toolName: 'lookup' },
    { type: 'tool-input-delta', id: 'call-1', delta: '{"query":"widget"}' },
    { type: 'tool-input-end', id: 'call-1' },
    {
      type: 'tool-call',
      toolCallId: 'call-1',
      toolName: 'lookup',
      input: '{"query":"widget"}',
    },
    finish('tool-calls'),
  ];
}

function textChunks(text: string): LanguageModelV4StreamPart[] {
  return [streamStart(), textStart(), textDelta(text), textEnd(), finish()];
}

/**
 * A provider-executed tool call whose result is an error. Provider execution
 * bypasses the SDK's `onError` callback, so the chunk carries the raw text.
 */
function providerToolErrorChunks(errorText: string): LanguageModelV4StreamPart[] {
  return [
    streamStart(),
    { type: 'tool-input-start', id: 'call-1', toolName: 'lookup', providerExecuted: true },
    { type: 'tool-input-delta', id: 'call-1', delta: '{"query":"widget"}' },
    { type: 'tool-input-end', id: 'call-1' },
    {
      type: 'tool-call',
      toolCallId: 'call-1',
      toolName: 'lookup',
      input: '{"query":"widget"}',
      providerExecuted: true,
    },
    {
      type: 'tool-result',
      toolCallId: 'call-1',
      toolName: 'lookup',
      result: errorText,
      isError: true,
    },
    finish(),
  ];
}

/**
 * A provider-executed tool call that emits only a preliminary result and then
 * finishes. The tool row stays `running`, so a `completed` outcome would leave
 * a live-looking call behind unless the service treats it as a failure.
 */
function preliminaryToolOutputChunks(): LanguageModelV4StreamPart[] {
  return [
    streamStart(),
    { type: 'tool-input-start', id: 'call-1', toolName: 'lookup', providerExecuted: true },
    { type: 'tool-input-delta', id: 'call-1', delta: '{"query":"widget"}' },
    { type: 'tool-input-end', id: 'call-1' },
    {
      type: 'tool-call',
      toolCallId: 'call-1',
      toolName: 'lookup',
      input: '{"query":"widget"}',
      providerExecuted: true,
    },
    {
      type: 'tool-result',
      toolCallId: 'call-1',
      toolName: 'lookup',
      result: { echo: 'partial' },
      preliminary: true,
    },
    finish(),
  ];
}

/** A model stream that parses its tool input as invalid and then stays open. */
function invalidToolInputModel(): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: new ReadableStream<LanguageModelV4StreamPart>({
        start(controller) {
          controller.enqueue(streamStart());
          controller.enqueue({ type: 'tool-input-start', id: 'call-1', toolName: 'lookup' });
          controller.enqueue({
            type: 'tool-input-delta',
            id: 'call-1',
            delta: '{"query":',
          });
          controller.enqueue({ type: 'tool-input-end', id: 'call-1' });
          controller.enqueue({
            type: 'tool-call',
            toolCallId: 'call-1',
            toolName: 'lookup',
            input: '{"query":',
          });
          // No `finish` part: the run stays open until cancelled.
        },
      }),
    }),
  });
}

function streamModel(chunks: LanguageModelV4StreamPart[]): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    doStream: async () => ({ stream: simulateReadableStream({ chunks }) }),
  });
}

function sequenceModel(responses: LanguageModelV4StreamPart[][]): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    doStream: responses.map((chunks) => ({
      stream: simulateReadableStream({ chunks }),
    })),
  });
}

/**
 * A model whose stream stays open until aborted. Used for cancel/reconnect
 * tests that must observe a run while it is still active.
 */
function controlledModel(): MockLanguageModelV4 {
  const stream = new ReadableStream<LanguageModelV4StreamPart>({
    start() {
      // Intentionally never enqueues: the run stays active until aborted.
    },
  });
  return new MockLanguageModelV4({ doStream: async () => ({ stream }) });
}

function agentFor(
  model: MockLanguageModelV4,
  tools = {},
  options: Partial<Pick<Parameters<typeof createResearchAgent>[0], 'toolApproval'>> = {},
) {
  return createResearchAgent({
    model,
    tools,
    instructions: 'test instructions',
    ...options,
  });
}

const lookupTool = {
  lookup: tool({
    description: 'Looks something up',
    inputSchema: jsonSchema<{ query: string }>({
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
      additionalProperties: false,
    }),
    execute: async (input) => ({ echo: input.query }),
  }),
};

/** Yields a preliminary partial result, then a final result. */
const streamingLookupTool = {
  lookup: tool({
    description: 'Streams partial and final output',
    inputSchema: jsonSchema<{ query: string }>({
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
      additionalProperties: false,
    }),
    async *execute(input: { query: string }) {
      yield { echo: 'partial' };
      yield { echo: input.query };
    },
  }),
};

/**
 * Emits a complete tool call part but never finishes the model step, so the
 * tool call stays `running` until the run is cancelled.
 */
function stalledToolModel(): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: new ReadableStream<LanguageModelV4StreamPart>({
        start(controller) {
          controller.enqueue(streamStart());
          controller.enqueue({ type: 'tool-input-start', id: 'call-1', toolName: 'lookup' });
          controller.enqueue({
            type: 'tool-input-delta',
            id: 'call-1',
            delta: '{"query":"widget"}',
          });
          controller.enqueue({ type: 'tool-input-end', id: 'call-1' });
          controller.enqueue({
            type: 'tool-call',
            toolCallId: 'call-1',
            toolName: 'lookup',
            input: '{"query":"widget"}',
          });
          // No `finish` part: the step stays open until the run is aborted.
        },
      }),
    }),
  });
}

describe('AgentService streaming', () => {
  it('streams a text reply and persists the final message', async () => {
    const repository = createRepository();
    const model = streamModel(textChunks('Hello'));
    const service = createService(repository, {
      createModel: () => model,
      createAgent: (value) => agentFor(value as MockLanguageModelV4),
    });
    const sender = recordingSender();

    const { runId } = await service.startChat(startInput(), sender);

    expect(runId).toBe('run-1');
    await vi.waitFor(() => {
      expect(repository.messages.find((message) => message.role === 'assistant')?.content).toBe(
        'Hello',
      );
    });

    expect(repository.messages.find((message) => message.role === 'user')?.content).toBe('hi');
    expect(repository.sessions.get('s1')?.status).toBe('completed');
    expect(repository.sessions.get('s1')?.goal).toBe('hi');

    expect(sender.payloads[0]).toMatchObject({
      runId: 'run-1',
      seq: 0,
      chunk: { type: 'start' },
    });
    const deltas = sender.payloads
      .map((payload) => payload['chunk'] as { type: string })
      .filter((chunk) => chunk.type === 'text-delta');
    expect(deltas).toHaveLength(1);
  });

  it('fails an empty completion instead of persisting an empty assistant row', async () => {
    const repository = createRepository();
    // Every AI SDK stream inserts a `step-start` part; a model that emits only
    // `stream-start` + `finish` must not be reported as a successful answer.
    const model = streamModel([streamStart(), finish()]);
    const service = createService(repository, {
      createModel: () => model,
      createAgent: (value) => agentFor(value as MockLanguageModelV4),
    });
    const sender = recordingSender();

    await service.startChat(startInput(), sender);

    await vi.waitFor(() => {
      expect(repository.sessions.get('s1')?.status).toBe('failed');
    });

    expect(repository.messages.filter((message) => message.role === 'assistant')).toEqual([]);
  });

  it('fails a completed run that leaves a live tool call running', async () => {
    const repository = createRepository();
    const model = streamModel(preliminaryToolOutputChunks());
    const service = createService(repository, {
      createModel: () => model,
      createAgent: (value) =>
        createResearchAgent({
          model: value,
          tools: lookupTool,
          instructions: 'test instructions',
          maxSteps: 1,
        }),
    });
    const sender = recordingSender();

    await service.startChat(startInput(), sender);

    await vi.waitFor(() => {
      expect(repository.toolCalls[0]?.status).toBe('failed');
    });

    expect(repository.sessions.get('s1')?.status).toBe('failed');
    expect(repository.toolCalls[0]).toMatchObject({
      id: 'call-1',
      tool: 'lookup',
      status: 'failed',
    });
    expect(repository.toolCalls[0]?.error).toContain(
      'The research run failed before the tool call finished',
    );
  });

  it('does not sweep a failed tool-input row after a cancel', async () => {
    const repository = createRepository();
    const model = invalidToolInputModel();
    const service = createService(repository, {
      createModel: () => model,
      createAgent: (value) => agentFor(value as MockLanguageModelV4, lookupTool),
    });
    const sender = recordingSender();

    const { runId } = await service.startChat(startInput(), sender);

    await vi.waitFor(() => {
      expect(repository.toolCalls[0]?.status).toBe('failed');
    });
    const parseError = repository.toolCalls[0]?.error;
    expect(parseError).toBeTruthy();

    await service.cancel({ sessionId: 's1', runId });
    await vi.waitFor(() => {
      expect(repository.sessions.get('s1')?.status).toBe('cancelled');
    });

    // The failed parse row already carries its own error; a run-end sweep must
    // not rewrite it with the generic cancellation text.
    expect(repository.toolCalls[0]).toMatchObject({
      id: 'call-1',
      status: 'failed',
      error: parseError,
    });
    expect(
      repository.toolCallHistory.filter(
        (call) =>
          call.id === 'call-1' &&
          call.error === 'The research run ended before the tool call finished (cancelled)',
      ),
    ).toEqual([]);
  });

  it('persists a tool call through running → succeeded with output and no evidence', async () => {
    const repository = createRepository();
    const model = sequenceModel([toolCallChunks(), textChunks('done')]);
    const service = createService(repository, {
      createModel: () => model,
      createAgent: (value) => agentFor(value as MockLanguageModelV4, lookupTool),
    });
    const sender = recordingSender();

    await service.startChat(startInput(), sender);

    await vi.waitFor(() => {
      expect(repository.toolCalls).toHaveLength(1);
      expect(repository.toolCalls[0]).toMatchObject({
        id: 'call-1',
        tool: 'lookup',
        status: 'succeeded',
        output: { echo: 'widget' },
        evidenceIds: [],
      });
    });

    const running = repository.toolCallHistory.find((call) => call.status === 'running');
    expect(running).toMatchObject({ id: 'call-1', tool: 'lookup', input: { query: 'widget' } });
    expect(running?.startedAt).toBe(NOW);
    expect(repository.toolCalls[0]?.completedAt).toBe(NOW);
    // The assistant message is persisted when the second model step ends,
    // which can trail the tool-call write under load.
    await vi.waitFor(() => {
      expect(repository.messages.find((message) => message.role === 'assistant')?.content).toBe(
        'done',
      );
    });
  });

  it('persists the MCP server and original name for an external tool call', async () => {
    const repository = createRepository();
    const model = sequenceModel([toolCallChunks(), textChunks('done')]);
    const service = createService(repository, {
      createModel: () => model,
      createAgent: (value, context) => {
        context.toolOrigins.set('lookup', {
          serverId: 'sellersprite',
          originalName: 'get_listing',
        });
        return agentFor(value as MockLanguageModelV4, lookupTool);
      },
    });

    await service.startChat(startInput(), recordingSender());

    await vi.waitFor(() => {
      expect(repository.toolCalls[0]).toMatchObject({
        tool: 'lookup',
        serverId: 'sellersprite',
        originalTool: 'get_listing',
        status: 'succeeded',
      });
    });
    // Provenance must survive the earlier `running` write, not only the final one.
    expect(repository.toolCallHistory[0]).toMatchObject({
      serverId: 'sellersprite',
      originalTool: 'get_listing',
    });
  });

  it('persists a failed tool call and redacts its error text', async () => {
    const repository = createRepository();
    const model = sequenceModel([toolCallChunks(), textChunks('done')]);
    const failingLookup = {
      lookup: tool({
        description: 'Always fails',
        inputSchema: jsonSchema<{ query: string }>({
          type: 'object',
          properties: { query: { type: 'string' } },
          required: ['query'],
        }),
        execute: async (_input: { query: string }): Promise<{ ok: boolean }> => {
          throw new Error('lookup blew up with sk-live-abcdef123456');
        },
      }),
    };
    const service = createService(repository, {
      createModel: () => model,
      createAgent: (value) => agentFor(value as MockLanguageModelV4, failingLookup),
    });
    const sender = recordingSender();

    await service.startChat(startInput(), sender);

    await vi.waitFor(() => {
      expect(repository.toolCalls[0]?.status).toBe('failed');
    });

    const failed = repository.toolCalls[0];
    expect(failed?.error).toContain('lookup blew up');
    expect(failed?.error).not.toContain('sk-live-abcdef123456');
    expect(failed?.error).toContain('[REDACTED]');
    // A tool failure is not a model failure: the SDK routes it through the
    // stream's `onError`, which must not attach the run-level MODEL_ERROR code.
    expect(failed?.error).not.toMatch(/^MODEL_ERROR:/);
    expect(failed?.completedAt).toBe(NOW);
    expect(failed?.evidenceIds).toEqual([]);

    const streamedError = sender.payloads
      .map((payload) => payload['chunk'] as { type: string; errorText?: string })
      .find((chunk) => chunk.type === 'tool-output-error');
    expect(streamedError?.errorText).toContain('lookup blew up');
    expect(streamedError?.errorText).not.toMatch(/^MODEL_ERROR:/);
  });

  it('redacts configured secrets from a provider-executed tool error', async () => {
    const repository = createRepository();
    const model = sequenceModel([
      providerToolErrorChunks('connector failed for sk-live-abcdef123456'),
      textChunks('done'),
    ]);
    const service = createService(repository, {
      createModel: () => model,
      createAgent: (value) => agentFor(value as MockLanguageModelV4, lookupTool),
      secrets: ['sk-live-abcdef123456'],
    });
    const sender = recordingSender();

    await service.startChat(startInput(), sender);

    await vi.waitFor(() => {
      expect(repository.toolCalls[0]?.status).toBe('failed');
    });

    // The repository row must not carry the configured literal secret.
    const failed = repository.toolCalls[0];
    expect(failed).toMatchObject({ id: 'call-1', tool: 'lookup', status: 'failed' });
    expect(failed?.error).toContain('connector failed for');
    expect(failed?.error).toContain('[REDACTED]');
    expect(failed?.error).not.toContain('sk-live-abcdef123456');

    // The renderer receives a redacted copy of the chunk, not the raw text.
    const toolError = sender.payloads
      .map((payload) => payload['chunk'] as { type: string; errorText?: string })
      .find((chunk) => chunk.type === 'tool-output-error');
    expect(toolError?.errorText).toContain('[REDACTED]');
    expect(toolError?.errorText).not.toContain('sk-live-abcdef123456');

    // The persisted assistant message is replayed by the history route, so its
    // `output-error` part must be scrubbed too.
    const assistant = repository.messages.find((message) => message.role === 'assistant');
    const parts = JSON.stringify(assistant?.parts);
    expect(parts).toContain('[REDACTED]');
    expect(parts).not.toContain('sk-live-abcdef123456');
  });

  it('resumes an answered approval and keeps the real tool name and input', async () => {
    const repository = createRepository();
    const model = sequenceModel([textChunks('done')]);
    const service = createService(repository, {
      createModel: () => model,
      createAgent: (value) =>
        agentFor(value as MockLanguageModelV4, lookupTool, {
          toolApproval: { lookup: 'user-approval' },
        }),
    });
    const sender = recordingSender();

    await service.startChat(
      startInput({
        messages: [
          { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hi' }] },
          {
            id: 'a1',
            role: 'assistant',
            parts: [
              {
                type: 'tool-lookup',
                toolCallId: 'call-1',
                state: 'approval-responded',
                input: { query: 'widget' },
                approval: { id: 'approval-1', approved: true },
              },
            ],
          },
        ],
      }),
      sender,
    );

    await vi.waitFor(() => {
      expect(repository.toolCalls[0]?.status).toBe('succeeded');
    });

    // A resumed approval produces only a `tool-output-available` chunk, so the
    // name/input can only come from the seeded history — a regression here
    // would persist `unknown` / `null`.
    const resumed = repository.toolCalls[0];
    expect(resumed).toMatchObject({
      id: 'call-1',
      tool: 'lookup',
      input: { query: 'widget' },
      output: { echo: 'widget' },
      status: 'succeeded',
    });
    expect(
      sender.payloads
        .map((payload) => payload['chunk'] as { type: string })
        .filter((chunk) => chunk.type === 'tool-input-available'),
    ).toEqual([]);
  });

  it('does not sweep a completed historical tool call when the run is cancelled', async () => {
    const repository = createRepository();
    repository.toolCalls.push({
      id: 'call-1',
      sessionId: 's1',
      tool: 'lookup',
      input: { query: 'previous' },
      output: { echo: 'previous' },
      status: 'succeeded',
      startedAt: '2026-01-01T00:00:00.000Z',
      completedAt: '2026-01-01T00:00:01.000Z',
      evidenceIds: [],
    });
    const model = controlledModel();
    const service = createService(repository, {
      createModel: () => model,
      createAgent: (value) => agentFor(value as MockLanguageModelV4),
    });
    const sender = recordingSender();

    const { runId } = await service.startChat(
      startInput({
        messages: [
          { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hi' }] },
          {
            id: 'a1',
            role: 'assistant',
            parts: [
              {
                type: 'tool-lookup',
                toolCallId: 'call-1',
                state: 'output-available',
                input: { query: 'previous' },
                output: { echo: 'previous' },
              },
            ],
          },
        ],
      }),
      sender,
    );
    await vi.waitFor(() => expect(sender.payloads.length).toBeGreaterThan(0));

    await service.cancel({ sessionId: 's1', runId });
    await vi.waitFor(() => {
      expect(repository.sessions.get('s1')?.status).toBe('cancelled');
    });

    // The upsert in the real repository clears `output` when the update omits
    // it, so a sweep of a historical id would erase a completed result.
    expect(repository.toolCalls.find((call) => call.id === 'call-1')).toMatchObject({
      id: 'call-1',
      status: 'succeeded',
      output: { echo: 'previous' },
    });
    expect(
      repository.toolCallHistory.filter(
        (call) => call.id === 'call-1' && (call.status === 'cancelled' || call.status === 'failed'),
      ),
    ).toEqual([]);
  });

  it('does not rewrite completed historical tool rows when the run fails', async () => {
    const repository = createRepository();
    repository.toolCalls.push({
      id: 'call-1',
      sessionId: 's1',
      tool: 'lookup',
      input: { query: 'previous' },
      output: { echo: 'previous' },
      status: 'succeeded',
      startedAt: '2026-01-01T00:00:00.000Z',
      completedAt: '2026-01-01T00:00:01.000Z',
      evidenceIds: [],
    });
    const model = new MockLanguageModelV4({
      doStream: async () => {
        throw new Error('provider unavailable');
      },
    });
    const service = createService(repository, {
      createModel: () => model,
      createAgent: (value) => agentFor(value as MockLanguageModelV4),
    });
    const sender = recordingSender();

    await service.startChat(
      startInput({
        messages: [
          { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hi' }] },
          {
            id: 'a1',
            role: 'assistant',
            parts: [
              {
                type: 'tool-lookup',
                toolCallId: 'call-1',
                state: 'output-available',
                input: { query: 'previous' },
                output: { echo: 'previous' },
              },
            ],
          },
        ],
      }),
      sender,
    );

    await vi.waitFor(() => {
      expect(repository.sessions.get('s1')?.status).toBe('failed');
    });

    expect(repository.toolCalls.find((call) => call.id === 'call-1')).toMatchObject({
      id: 'call-1',
      status: 'succeeded',
      output: { echo: 'previous' },
    });
    expect(
      repository.toolCallHistory.filter(
        (call) => call.id === 'call-1' && (call.status === 'cancelled' || call.status === 'failed'),
      ),
    ).toEqual([]);
  });

  it('leaves a seeded unanswered historical approval out of the failure sweep', async () => {
    const repository = createRepository();
    const model = new MockLanguageModelV4({
      doStream: async () => {
        throw new Error('provider unavailable');
      },
    });
    const service = createService(repository, {
      createModel: () => model,
      createAgent: (value) =>
        agentFor(value as MockLanguageModelV4, lookupTool, {
          toolApproval: { lookup: 'user-approval' },
        }),
    });
    const sender = recordingSender();

    await service.startChat(
      startInput({
        messages: [
          { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hi' }] },
          {
            id: 'a1',
            role: 'assistant',
            parts: [
              {
                type: 'tool-lookup',
                toolCallId: 'call-1',
                state: 'approval-requested',
                input: { query: 'widget' },
                approval: { id: 'approval-1' },
              },
            ],
          },
        ],
      }),
      sender,
    );

    await vi.waitFor(() => {
      expect(repository.sessions.get('s1')?.status).toBe('failed');
    });

    // The user never answered the approval; a failure in the follow-up run must
    // not fabricate a terminal write for the historical proposal.
    expect(
      repository.toolCallHistory.filter(
        (call) => call.id === 'call-1' && (call.status === 'cancelled' || call.status === 'failed'),
      ),
    ).toEqual([]);
  });

  it('sweeps a seeded id that the run observes live', async () => {
    const repository = createRepository();
    const model = stalledToolModel();
    const service = createService(repository, {
      createModel: () => model,
      createAgent: (value) => agentFor(value as MockLanguageModelV4, lookupTool),
    });
    const sender = recordingSender();

    const { runId } = await service.startChat(
      startInput({
        messages: [
          { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hi' }] },
          {
            id: 'a1',
            role: 'assistant',
            parts: [
              {
                type: 'tool-lookup',
                toolCallId: 'call-1',
                state: 'approval-responded',
                input: { query: 'widget' },
                approval: { id: 'approval-1', approved: true },
              },
            ],
          },
        ],
      }),
      sender,
    );

    await vi.waitFor(() => {
      expect(repository.toolCalls[0]?.status).toBe('running');
    });

    await expect(service.cancel({ sessionId: 's1', runId })).resolves.toEqual({
      cancelled: true,
    });

    await vi.waitFor(() => {
      expect(repository.toolCalls[0]?.status).toBe('cancelled');
    });
  });

  it('settles a denied tool call as cancelled', async () => {
    const repository = createRepository();
    const model = sequenceModel([toolCallChunks(), textChunks('done')]);
    const service = createService(repository, {
      createModel: () => model,
      createAgent: (value) =>
        agentFor(value as MockLanguageModelV4, lookupTool, {
          toolApproval: { lookup: 'denied' },
        }),
    });
    const sender = recordingSender();

    await service.startChat(startInput(), sender);

    await vi.waitFor(() => {
      expect(repository.toolCalls[0]?.status).toBe('cancelled');
    });

    const denied = repository.toolCalls[0];
    expect(denied).toMatchObject({
      id: 'call-1',
      tool: 'lookup',
      status: 'cancelled',
      error: 'tool call denied',
      completedAt: NOW,
      evidenceIds: [],
    });
    await vi.waitFor(() => {
      expect(repository.sessions.get('s1')?.status).toBe('completed');
    });
  });

  it('keeps a preliminary tool output until the final output settles it', async () => {
    const repository = createRepository();
    const model = sequenceModel([toolCallChunks(), textChunks('done')]);
    const service = createService(repository, {
      createModel: () => model,
      createAgent: (value) => agentFor(value as MockLanguageModelV4, streamingLookupTool),
    });
    const sender = recordingSender();

    await service.startChat(startInput(), sender);

    await vi.waitFor(() => {
      expect(repository.toolCalls[0]?.status).toBe('succeeded');
    });

    expect(repository.toolCalls).toHaveLength(1);
    // The final chunk must still resolve through the known-call map, which a
    // premature delete on the preliminary chunk would have dropped.
    expect(repository.toolCalls[0]).toMatchObject({
      id: 'call-1',
      tool: 'lookup',
      input: { query: 'widget' },
      output: { echo: 'widget' },
      status: 'succeeded',
      completedAt: NOW,
    });
    expect(
      repository.toolCallHistory.filter(
        (call) => call.status === 'succeeded' && isPartialOutput(call.output),
      ),
    ).toEqual([]);
  });

  it('persists usage metadata from the finish part onto the session', async () => {
    const repository = createRepository();
    const model = streamModel(textChunks('Hello'));
    const service = createService(repository, {
      resolveModel: async () => ({ model, modelId: 'mock-model-v1' }),
      createAgent: (value) => agentFor(value as MockLanguageModelV4),
    });
    const sender = recordingSender();

    await service.startChat(startInput(), sender);

    await vi.waitFor(() => {
      expect(repository.sessions.get('s1')?.status).toBe('completed');
    });

    expect(repository.sessions.get('s1')?.metadata).toEqual({
      inputTokens: 1,
      outputTokens: 1,
      totalTokens: 2,
      model: 'mock-model-v1',
      createdAt: expect.any(Number),
    });
  });

  it('resolves the model with the run session id', async () => {
    const repository = createRepository();
    const model = streamModel(textChunks('Hello'));
    const resolveModel = vi.fn(async () => ({ model, modelId: 'mock-model-v1' }));
    const service = createService(repository, {
      resolveModel,
      createAgent: (value) => agentFor(value as MockLanguageModelV4),
    });

    await service.startChat(startInput(), recordingSender());

    await vi.waitFor(() => {
      expect(repository.sessions.get('s1')?.status).toBe('completed');
    });
    expect(resolveModel).toHaveBeenCalledWith('s1', {});
  });

  it('forwards the provider and reasoning selection to the model and agent', async () => {
    const repository = createRepository();
    const model = streamModel(textChunks('Hello'));
    const resolveModel = vi.fn(async () => ({
      model,
      modelId: 'mock-model-v1',
      reasoning: 'high' as const,
    }));
    const createAgent = vi.fn((value: unknown) => agentFor(value as MockLanguageModelV4));
    const service = createService(repository, {
      resolveModel,
      createAgent: createAgent as unknown as AgentServiceOptions['createAgent'],
    });

    await service.startChat(startInput({ providerId: 'p2', reasoning: 'high' }), recordingSender());

    await vi.waitFor(() => {
      expect(repository.sessions.get('s1')?.status).toBe('completed');
    });
    expect(resolveModel).toHaveBeenCalledWith('s1', { providerId: 'p2', reasoning: 'high' });
    expect(createAgent).toHaveBeenCalledWith(model, expect.objectContaining({ reasoning: 'high' }));
  });

  it('passes skill overrides into the per-run agent context and persists them', async () => {
    const repository = createRepository();
    const model = streamModel(textChunks('Hello'));
    const createAgent = vi.fn((value: unknown) => agentFor(value as MockLanguageModelV4));
    const service = createService(repository, {
      resolveModel: async () => ({ model, modelId: 'mock-model-v1' }),
      createAgent: createAgent as unknown as AgentServiceOptions['createAgent'],
    });

    await service.startChat(
      startInput({ skillNames: ['pdf'], disabledSkillNames: ['product-discovery'] }),
      recordingSender(),
    );

    await vi.waitFor(() => {
      expect(createAgent).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          sessionId: 's1',
          skillOverrides: { include: ['pdf'], exclude: ['product-discovery'] },
        }),
      );
      expect(repository.sessions.get('s1')?.metadata).toMatchObject({
        skillOverrides: { include: ['pdf'], exclude: ['product-discovery'] },
      });
    });
  });

  it('keeps the session active while a tool call awaits approval', async () => {
    const repository = createRepository();
    const model = sequenceModel([toolCallChunks()]);
    const service = createService(repository, {
      createModel: () => model,
      createAgent: (value) =>
        agentFor(value as MockLanguageModelV4, lookupTool, {
          toolApproval: { lookup: 'user-approval' },
        }),
    });
    const sender = recordingSender();

    await service.startChat(startInput(), sender);

    await vi.waitFor(() => {
      const assistant = repository.messages.find((message) => message.role === 'assistant');
      expect(assistant).toBeDefined();
    });

    const assistant = repository.messages.find((message) => message.role === 'assistant');
    await vi.waitFor(() => {
      expect(service.reconnect({ sessionId: 's1' })).toEqual({ chunks: [] });
    });
    expect(repository.sessions.get('s1')?.status).toBe('active');
    const pending = (assistant?.parts ?? []).find(
      (part) =>
        typeof part === 'object' &&
        part !== null &&
        (part as { state?: unknown }).state === 'approval-requested',
    );
    expect(pending).toMatchObject({
      type: 'tool-lookup',
      state: 'approval-requested',
      approval: { id: expect.any(String) },
    });

    // The outstanding tool call stays pending instead of being swept to a
    // terminal failure when the run pauses for approval.
    expect(repository.toolCalls).toHaveLength(1);
    expect(repository.toolCalls[0]).toMatchObject({ id: 'call-1', status: 'pending' });
    expect(
      repository.toolCalls.filter(
        (call) => call.status === 'failed' || call.status === 'cancelled',
      ),
    ).toEqual([]);
  });
});

function isPartialOutput(output: unknown): boolean {
  if (typeof output !== 'object' || output === null) return false;
  return (output as Record<string, unknown>)['echo'] === 'partial';
}

describe('AgentService cancel and reconnect', () => {
  it('cancels the active run and reports unknown runs as not cancelled', async () => {
    const repository = createRepository();
    const model = controlledModel();
    const service = createService(repository, {
      createModel: () => model,
      createAgent: (value) => agentFor(value as MockLanguageModelV4),
    });
    const sender = recordingSender();

    const { runId } = await service.startChat(startInput(), sender);
    await vi.waitFor(() => expect(sender.payloads.length).toBeGreaterThan(0));

    await expect(service.cancel({ sessionId: 's1', runId })).resolves.toEqual({
      cancelled: true,
    });

    await vi.waitFor(() => {
      expect(repository.sessions.get('s1')?.status).toBe('cancelled');
    });

    await expect(service.cancel({ sessionId: 's1', runId: 'missing' })).resolves.toEqual({
      cancelled: false,
    });
    await expect(service.cancel({ sessionId: 'other', runId })).resolves.toEqual({
      cancelled: false,
    });
  });

  it('replays chunks for the active session and returns an empty list otherwise', async () => {
    const repository = createRepository();
    const model = controlledModel();
    const service = createService(repository, {
      createModel: () => model,
      createAgent: (value) => agentFor(value as MockLanguageModelV4),
    });
    const sender = recordingSender();

    const { runId } = await service.startChat(startInput(), sender);
    await vi.waitFor(() => expect(sender.payloads.length).toBeGreaterThan(0));

    const replay = service.reconnect({ sessionId: 's1' });
    expect(replay.runId).toBe(runId);
    expect(replay.chunks.length).toBeGreaterThan(0);
    expect(replay.chunks[0]).toMatchObject({ type: 'start' });
    expect(replay.chunks).toEqual(
      sender.payloads.map((payload) => payload['chunk'] as Record<string, unknown>),
    );

    expect(service.reconnect({ sessionId: 'unknown' })).toEqual({ chunks: [] });

    await service.cancel({ sessionId: 's1', runId });
    await vi.waitFor(() => {
      expect(repository.sessions.get('s1')?.status).toBe('cancelled');
    });
    expect(service.reconnect({ sessionId: 's1' })).toEqual({ chunks: [] });
  });

  it('settles a running tool call as cancelled when the run is aborted', async () => {
    const repository = createRepository();
    const model = stalledToolModel();
    const service = createService(repository, {
      createModel: () => model,
      createAgent: (value) => agentFor(value as MockLanguageModelV4, lookupTool),
    });
    const sender = recordingSender();

    const { runId } = await service.startChat(startInput(), sender);

    await vi.waitFor(() => {
      expect(repository.toolCalls[0]?.status).toBe('running');
    });

    await expect(service.cancel({ sessionId: 's1', runId })).resolves.toEqual({
      cancelled: true,
    });

    await vi.waitFor(() => {
      expect(repository.toolCalls[0]?.status).toBe('cancelled');
    });

    const cancelled = repository.toolCalls[0];
    expect(cancelled).toMatchObject({
      id: 'call-1',
      tool: 'lookup',
      status: 'cancelled',
      completedAt: NOW,
    });
    expect(cancelled?.error).toBeTruthy();
    expect(
      repository.toolCalls.filter((call) => call.status === 'running' || call.status === 'pending'),
    ).toEqual([]);
    await vi.waitFor(() => {
      expect(repository.sessions.get('s1')?.status).toBe('cancelled');
    });
  });
});

describe('AgentService guards and errors', () => {
  it('allows only one active run per session', async () => {
    const repository = createRepository();
    const model = controlledModel();
    const createId = vi
      .fn<() => string>()
      .mockReturnValueOnce('run-1')
      .mockReturnValueOnce('run-2');
    const service = createService(repository, {
      createModel: () => model,
      createAgent: (value) => agentFor(value as MockLanguageModelV4),
      createId,
    });
    const sender = recordingSender();

    const { runId } = await service.startChat(startInput(), sender);
    await vi.waitFor(() => expect(sender.payloads.length).toBeGreaterThan(0));

    await expect(service.startChat(startInput(), recordingSender())).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: 'A research run is already active for this session',
    });

    await service.cancel({ sessionId: 's1', runId });
    await vi.waitFor(() => {
      expect(repository.sessions.get('s1')?.status).toBe('cancelled');
    });
  });

  it('rejects a duplicate run id without disturbing the live run', async () => {
    const repository = createRepository();
    const model = controlledModel();
    const service = createService(repository, {
      createModel: () => model,
      createAgent: (value) => agentFor(value as MockLanguageModelV4),
    });
    const sender = recordingSender();

    const { runId } = await service.startChat(startInput({ sessionId: 's1' }), sender);
    await vi.waitFor(() => expect(sender.payloads.length).toBeGreaterThan(0));

    await expect(
      service.startChat(startInput({ sessionId: 's2', runId }), recordingSender()),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: 'A research run with this id is already active',
    });

    // The rejected call must not create state for the second session.
    expect(repository.sessions.has('s2')).toBe(false);
    // The live run's controller and registry entry are intact.
    expect(service.reconnect({ sessionId: 's1' }).runId).toBe(runId);
    await expect(service.cancel({ sessionId: 's1', runId })).resolves.toEqual({
      cancelled: true,
    });
    await vi.waitFor(() => {
      expect(repository.sessions.get('s1')?.status).toBe('cancelled');
    });
  });

  it('reactivates an existing session when a new run starts', async () => {
    const repository = createRepository();
    repository.sessions.set('s1', {
      id: 's1',
      goal: 'Find niches',
      status: 'completed',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
      metadata: { source: 'seed' },
    });
    const service = createService(repository, {
      createModel: () => controlledModel(),
      createAgent: (value) => agentFor(value as MockLanguageModelV4),
    });
    const sender = recordingSender();

    const { runId } = await service.startChat(startInput(), sender);

    expect(repository.sessions.get('s1')).toMatchObject({
      goal: 'Find niches',
      status: 'active',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: NOW,
      metadata: { source: 'seed' },
    });

    await service.cancel({ sessionId: 's1', runId });
    await vi.waitFor(() => {
      expect(repository.sessions.get('s1')?.status).toBe('cancelled');
    });
  });

  it('redacts a secret from a thrown model error', async () => {
    const repository = createRepository();
    const model = new MockLanguageModelV4({
      doStream: async () => {
        throw new Error('Upstream 401: invalid key sk-live-abcdef123456');
      },
    });
    const service = createService(repository, {
      createModel: () => model,
      createAgent: (value) => agentFor(value as MockLanguageModelV4),
    });
    const sender = recordingSender();

    await service.startChat(startInput(), sender);

    await vi.waitFor(() => {
      const error = sender.payloads
        .map((payload) => payload['chunk'] as { type: string; errorText?: string })
        .find((chunk) => chunk.type === 'error');
      expect(error?.errorText).toContain('[REDACTED]');
    });

    const errorText = sender.payloads
      .map((payload) => payload['chunk'] as { type: string; errorText?: string })
      .find((chunk) => chunk.type === 'error')?.errorText;
    expect(errorText).not.toContain('sk-live-abcdef123456');

    await vi.waitFor(() => {
      expect(repository.sessions.get('s1')?.status).toBe('failed');
    });
  });

  it('redacts a secret thrown before the stream starts', async () => {
    const repository = createRepository();
    const service = createService(repository, {
      createModel: () => {
        throw new Error('Provider rejected header Authorization: Bearer sk-live-abcdef123456');
      },
      createAgent: (value) => agentFor(value as MockLanguageModelV4),
    });
    const sender = recordingSender();

    await service.startChat(startInput(), sender);

    await vi.waitFor(() => {
      const error = sender.payloads
        .map((payload) => payload['chunk'] as { type: string; errorText?: string })
        .find((chunk) => chunk.type === 'error');
      expect(error?.errorText).toContain('[REDACTED]');
    });

    const errorText = sender.payloads
      .map((payload) => payload['chunk'] as { type: string; errorText?: string })
      .find((chunk) => chunk.type === 'error')?.errorText;
    expect(errorText).not.toContain('sk-live-abcdef123456');
    await vi.waitFor(() => {
      expect(repository.sessions.get('s1')?.status).toBe('failed');
    });
  });
  it('maps AppError codes and redacts API keys in the stream error', async () => {
    const repository = createRepository();
    const service = createService(repository, {
      createModel: () => {
        throw new AppError(
          'RATE_LIMITED',
          '429 for token sk-test-abcdef123456 key sk-test-key-12345',
        );
      },
      createAgent: (value) => agentFor(value as MockLanguageModelV4),
    });
    const sender = recordingSender();

    await service.startChat(startInput(), sender);

    await vi.waitFor(() => {
      expect(errorChunkOf(sender)).toBeDefined();
    });

    const errorText = errorChunkOf(sender);
    expect(errorText).toMatch(/^RATE_LIMITED: /);
    expect(errorText).toContain('[REDACTED]');
    expect(errorText).not.toContain('sk-test-key-12345');
    await vi.waitFor(() => {
      expect(repository.sessions.get('s1')?.status).toBe('failed');
    });
  });

  it('labels a plain run failure as MODEL_ERROR', async () => {
    const repository = createRepository();
    const service = createService(repository, {
      createModel: () => {
        throw new Error('The provider closed the connection');
      },
      createAgent: (value) => agentFor(value as MockLanguageModelV4),
    });
    const sender = recordingSender();

    await service.startChat(startInput(), sender);

    await vi.waitFor(() => {
      expect(errorChunkOf(sender)).toBeDefined();
    });

    expect(errorChunkOf(sender)).toMatch(/^MODEL_ERROR: /);
    expect(errorChunkOf(sender)).toContain('The provider closed the connection');
    await vi.waitFor(() => {
      expect(repository.sessions.get('s1')?.status).toBe('failed');
    });
  });

  it('redacts configured secrets from a thrown error', async () => {
    const repository = createRepository();
    const service = createService(repository, {
      createModel: () => {
        throw new Error('Auth failed for sk-live-abcdef123456');
      },
      createAgent: (value) => agentFor(value as MockLanguageModelV4),
      secrets: ['sk-live-abcdef123456'],
    });
    const sender = recordingSender();

    await service.startChat(startInput(), sender);

    await vi.waitFor(() => {
      expect(errorChunkOf(sender)).toBeDefined();
    });

    const errorText = errorChunkOf(sender);
    expect(errorText).toContain('Auth failed for');
    expect(errorText).not.toContain('sk-live-abcdef123456');
    expect(errorText).toContain('[REDACTED]');
  });

  it('redacts a per-run resolved provider secret from a thrown error', async () => {
    const repository = createRepository();
    const resolveSecrets = vi.fn(async () => ['custom-provider-key']);
    const service = createService(repository, {
      createModel: () => {
        throw new Error('Upstream rejected custom-provider-key');
      },
      createAgent: (value) => agentFor(value as MockLanguageModelV4),
      resolveSecrets,
    });
    const sender = recordingSender();

    await service.startChat(startInput(), sender);

    await vi.waitFor(() => {
      expect(errorChunkOf(sender)).toBeDefined();
    });

    const errorText = errorChunkOf(sender);
    expect(resolveSecrets).toHaveBeenCalled();
    expect(errorText).toContain('Upstream rejected');
    expect(errorText).toContain('[REDACTED]');
    expect(errorText).not.toContain('custom-provider-key');
    expect(errorText).toMatch(/^MODEL_ERROR: /);
  });

  it('falls back to injected secrets when per-run resolution fails', async () => {
    const repository = createRepository();
    const service = createService(repository, {
      createModel: () => {
        throw new Error('Auth failed for sk-live-abcdef123456');
      },
      createAgent: (value) => agentFor(value as MockLanguageModelV4),
      secrets: ['sk-live-abcdef123456'],
      resolveSecrets: async () => {
        throw new Error('secret store unavailable');
      },
    });
    const sender = recordingSender();

    await service.startChat(startInput(), sender);

    await vi.waitFor(() => {
      expect(errorChunkOf(sender)).toBeDefined();
    });

    const errorText = errorChunkOf(sender);
    expect(errorText).toContain('Auth failed for');
    expect(errorText).toContain('[REDACTED]');
    expect(errorText).not.toContain('sk-live-abcdef123456');
  });
});

function errorChunkOf(sender: RecordingSender): string | undefined {
  return sender.payloads
    .map((payload) => payload['chunk'] as { type: string; errorText?: string })
    .find((chunk) => chunk.type === 'error')?.errorText;
}

describe('AgentService session reads', () => {
  it('returns a session with its messages and lists sessions', () => {
    const repository = createRepository();
    const session: AgentSession = {
      id: 's1',
      goal: 'Find niches',
      status: 'active',
      createdAt: NOW,
      metadata: {},
    };
    repository.sessions.set('s1', session);
    repository.messages.push({
      id: 'm1',
      sessionId: 's1',
      role: 'user',
      content: 'hi',
      createdAt: NOW,
    });
    const service = createService(repository, {
      createModel: () => controlledModel(),
      createAgent: (value) => agentFor(value as MockLanguageModelV4),
    });

    expect(service.getSession({ sessionId: 's1' })).toEqual({
      session,
      messages: repository.messages,
    });
    expect(service.listSessions()).toEqual([session]);
  });

  it('returns undefined for a missing session', () => {
    const repository = createRepository();
    const service = createService(repository, {
      createModel: () => controlledModel(),
      createAgent: (value) => agentFor(value as MockLanguageModelV4),
    });

    expect(service.getSession({ sessionId: 'missing' })).toBeUndefined();
  });

  it('renames a session goal', () => {
    const repository = createRepository();
    repository.sessions.set('s1', {
      id: 's1',
      goal: 'Find niches',
      status: 'completed',
      createdAt: NOW,
      metadata: {},
    });
    const service = createService(repository, {
      createModel: () => controlledModel(),
      createAgent: (value) => agentFor(value as MockLanguageModelV4),
    });

    const renamed = service.renameSession({ sessionId: 's1', goal: 'Renamed goal' });

    expect(renamed).toMatchObject({ id: 's1', goal: 'Renamed goal' });
    // eslint-disable-next-line typescript/unbound-method -- vitest mock
    expect(repository.updateSessionGoal).toHaveBeenCalledWith('s1', 'Renamed goal');
  });

  it('throws INVALID_INPUT when renaming a missing session', () => {
    const repository = createRepository();
    const service = createService(repository, {
      createModel: () => controlledModel(),
      createAgent: (value) => agentFor(value as MockLanguageModelV4),
    });

    expect(() => service.renameSession({ sessionId: 'missing', goal: 'Renamed goal' })).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
  });

  it('deletes a session through the repository', () => {
    const repository = createRepository();
    repository.sessions.set('s1', {
      id: 's1',
      goal: 'Find niches',
      status: 'completed',
      createdAt: NOW,
      metadata: {},
    });
    const service = createService(repository, {
      createModel: () => controlledModel(),
      createAgent: (value) => agentFor(value as MockLanguageModelV4),
    });

    expect(service.deleteSession({ sessionId: 's1' })).toEqual({ deleted: true });
    // eslint-disable-next-line typescript/unbound-method -- vitest mock
    expect(repository.deleteSession).toHaveBeenCalledWith('s1');
    expect(service.listSessions()).toEqual([]);
    expect(service.deleteSession({ sessionId: 'missing' })).toEqual({ deleted: false });
  });
});

describe('AgentService deleting an active session', () => {
  it('stops the active run and ignores its late writes', async () => {
    const repository = createRepository();
    const streams = new AgentStreamRegistry();
    // `releaseRun` disposes the buffer once from `deleteSession`, once from the
    // run's own `finally`, and once from the settle handler, so two calls mean
    // the aborted run fully unwound before the assertions.
    const dispose = vi.spyOn(streams, 'dispose');
    const model = stalledToolModel();
    const service = createService(repository, {
      createModel: () => model,
      createAgent: (value) => agentFor(value as MockLanguageModelV4, lookupTool),
      streams,
    });
    const sender = recordingSender();

    await service.startChat(startInput(), sender);
    await vi.waitFor(() => {
      expect(repository.toolCalls[0]?.status).toBe('running');
    });

    const sessionSavesAtDelete = vi.mocked(repository.saveSession).mock.calls.length;
    const messageSavesAtDelete = vi.mocked(repository.saveMessage).mock.calls.length;
    const toolSavesAtDelete = vi.mocked(repository.saveToolCall).mock.calls.length;
    const toolHistoryAtDelete = repository.toolCallHistory.length;

    expect(service.deleteSession({ sessionId: 's1' })).toEqual({ deleted: true });
    expect(
      sender.payloads.some((payload) => (payload['chunk'] as { type?: string }).type === 'abort'),
    ).toBe(true);

    await vi.waitFor(() => {
      expect(dispose.mock.calls.length).toBeGreaterThanOrEqual(2);
    });

    // The aborted run must not recreate the deleted session with DEFAULT_GOAL
    // or persist a terminal status, assistant message, usage or tool row.
    expect(repository.sessions.has('s1')).toBe(false);
    expect(vi.mocked(repository.saveSession).mock.calls.length).toBe(sessionSavesAtDelete);
    expect(vi.mocked(repository.saveMessage).mock.calls.length).toBe(messageSavesAtDelete);
    expect(vi.mocked(repository.saveToolCall).mock.calls.length).toBe(toolSavesAtDelete);
    expect(repository.messages.filter((message) => message.sessionId === 's1')).toEqual([]);
    expect(repository.toolCalls.filter((call) => call.sessionId === 's1')).toEqual([]);
    expect(
      repository.toolCallHistory
        .slice(toolHistoryAtDelete)
        .filter((call) => call.sessionId === 's1'),
    ).toEqual([]);
  });

  it('still deletes a completed session and reports a missing one idempotently', () => {
    const repository = createRepository();
    repository.sessions.set('s1', {
      id: 's1',
      goal: 'Find niches',
      status: 'completed',
      createdAt: NOW,
      metadata: {},
    });
    const service = createService(repository, {
      createModel: () => controlledModel(),
      createAgent: (value) => agentFor(value as MockLanguageModelV4),
    });

    expect(service.deleteSession({ sessionId: 's1' })).toEqual({ deleted: true });
    expect(repository.sessions.has('s1')).toBe(false);
    expect(service.deleteSession({ sessionId: 's1' })).toEqual({ deleted: false });
    expect(service.deleteSession({ sessionId: 'missing' })).toEqual({ deleted: false });
  });
});

describe('AgentService session tombstones', () => {
  it('clears the tombstone once an aborted run settles', async () => {
    const repository = createRepository();
    const streams = new AgentStreamRegistry();
    const dispose = vi.spyOn(streams, 'dispose');
    const models = [stalledToolModel(), streamModel(textChunks('fresh answer'))];
    let next = 0;
    const service = createService(repository, {
      createModel: () => models[next++] ?? streamModel(textChunks('fresh answer')),
      createAgent: (value) => agentFor(value as MockLanguageModelV4, lookupTool),
      streams,
    });
    const sender = recordingSender();

    await service.startChat(startInput(), sender);
    await vi.waitFor(() => {
      expect(repository.toolCalls[0]?.status).toBe('running');
    });

    expect(service.deleteSession({ sessionId: 's1' })).toEqual({ deleted: true });
    // The settle handler runs after the aborted run's own `finally`; a third
    // dispose means the tombstone has been cleared.
    await vi.waitFor(() => {
      expect(dispose.mock.calls.length).toBeGreaterThanOrEqual(3);
    });

    // A tombstone left behind would suppress this run's assistant message.
    await service.startChat(startInput(), sender);
    await vi.waitFor(() => {
      expect(
        repository.messages.some(
          (message) => message.sessionId === 's1' && message.role === 'assistant',
        ),
      ).toBe(true);
    });
  });

  it('does not tombstone a session deleted while idle', async () => {
    const repository = createRepository();
    repository.sessions.set('s1', {
      id: 's1',
      goal: 'Find niches',
      status: 'completed',
      createdAt: NOW,
      metadata: {},
    });
    const service = createService(repository, {
      createModel: () => streamModel(textChunks('fresh answer')),
      createAgent: (value) => agentFor(value as MockLanguageModelV4),
    });
    const sender = recordingSender();

    expect(service.deleteSession({ sessionId: 's1' })).toEqual({ deleted: true });

    // No run was active, so nothing can write late; a tombstone would only
    // survive and suppress this new run's persistence.
    await service.startChat(startInput(), sender);
    await vi.waitFor(() => {
      expect(
        repository.messages.some(
          (message) => message.sessionId === 's1' && message.role === 'assistant',
        ),
      ).toBe(true);
    });
  });
});
