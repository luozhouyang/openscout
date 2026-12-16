import type { AgentEvent, AgentPlan } from '@openscout/contracts';
import { AppError } from '@openscout/shared';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it, vi } from 'vitest';

import { AgentExecutor } from './executor/task-executor.ts';
import { InMemoryAgentMemoryStore, SessionMemory } from './memory/session-memory.ts';
import { ResearchPlanner } from './planner/research-planner.ts';
import { AgentRuntime, type PlanExecutorPort } from './runtime.ts';

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 10, text: 10, reasoning: undefined },
};

function planFor(goal: string): AgentPlan {
  return {
    id: 'plan-1',
    goal,
    steps: [
      {
        id: 'step-1',
        name: 'Search',
        tool: 'search_marketplace_products',
        input: { query: 'botanical' },
        dependsOn: [],
      },
    ],
    createdAt: '2026-12-07T00:00:00.000Z',
  };
}

async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const collected: AgentEvent[] = [];
  for await (const event of events) {
    collected.push(event);
  }
  return collected;
}

class FailingMessageStore extends InMemoryAgentMemoryStore {
  override saveMessage(): void {
    throw new Error('disk full');
  }
}

function streamOf(parts: readonly unknown[]): ReadableStream<any> {
  return new ReadableStream({
    start(controller) {
      for (const part of parts) {
        controller.enqueue(part);
      }
      controller.close();
    },
  });
}

/** Planner model: one JSON plan per generate call. */
function plannerModel(
  text = JSON.stringify({
    steps: [{ name: 'Search', tool: 'search_marketplace_products', input: { query: 'botanical' } }],
  }),
  modelUsage = usage,
) {
  return new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: 'text', text }],
      finishReason: { unified: 'stop' as const, raw: undefined },
      usage: modelUsage,
      warnings: [],
    }),
  });
}

/** Executor model: one tool call, then a two-delta summary. */
function executorModel(): MockLanguageModelV4 {
  const steps: ReadonlyArray<readonly unknown[]> = [
    [
      { type: 'stream-start', warnings: [] },
      {
        type: 'tool-call',
        toolCallId: 'call-1',
        toolName: 'search_marketplace_products',
        input: '{"query":"botanical"}',
      },
      {
        type: 'finish',
        usage,
        finishReason: { unified: 'tool-calls', raw: undefined },
      },
    ],
    [
      { type: 'stream-start', warnings: [] },
      { type: 'text-start', id: 't1' },
      { type: 'text-delta', id: 't1', delta: 'Found ' },
      { type: 'text-delta', id: 't1', delta: 'one niche.' },
      { type: 'text-end', id: 't1' },
      { type: 'finish', usage, finishReason: { unified: 'stop', raw: undefined } },
    ],
  ];
  let calls = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      const index = Math.min(calls, steps.length - 1);
      calls += 1;
      return { stream: streamOf(steps[index] ?? []) };
    },
  });
}

function plannerTools() {
  return {
    names: ['search_marketplace_products'],
    call: vi.fn().mockResolvedValue({ items: [{ id: 'listing-1' }] }),
  };
}

describe('AgentRuntime', () => {
  it('plans, executes, narrates and persists a session', async () => {
    const planner = new ResearchPlanner({
      model: plannerModel(),
      allowedTools: ['search_marketplace_products'],
    });
    const executor = new AgentExecutor({ model: executorModel(), maxSteps: 4 });
    const memory = new SessionMemory();
    const tools = plannerTools();
    const runtime = new AgentRuntime({ planner, executor, memory, tools });

    const events = await collect(
      runtime.run('find botanical niches', { context: { platform: 'etsy' } }),
    );

    expect(events.map((event) => event.type)).toEqual([
      'plan.created',
      'tool.called',
      'tool.result',
      'message.delta',
      'message.delta',
      'completed',
    ]);

    const sessions = await memory.listSessions();
    expect(sessions).toHaveLength(1);
    const session = sessions[0];
    expect(session?.status).toBe('completed');

    const messages = await memory.listMessages(session!.id);
    expect(messages.map((message) => message.role)).toEqual(
      expect.arrayContaining(['user', 'system', 'tool', 'assistant']),
    );
    expect(messages.at(-1)?.content).toBe('Found one niche.');

    const toolCalls = await memory.listToolCalls(session!.id);
    expect(toolCalls).toHaveLength(1);
    expect(toolCalls[0]).toMatchObject({
      tool: 'search_marketplace_products',
      status: 'succeeded',
      output: { items: [{ id: 'listing-1' }] },
    });
    expect(await runtime.resumeSession(session!.id)).toMatchObject({
      session: { id: session!.id, status: 'completed' },
    });
  });

  it('fails the session when planning fails', async () => {
    const planner = {
      createPlan: vi.fn().mockRejectedValue(new AppError('AGENT_ERROR', 'plan rejected')),
      lastUsage: undefined,
    };
    const run = vi.fn();
    const executor: PlanExecutorPort = { run };
    const memory = new SessionMemory();
    const runtime = new AgentRuntime({ planner, executor, memory, tools: { call: vi.fn() } });

    const events = await collect(runtime.run('impossible goal'));

    expect(events.at(-1)?.type).toBe('failed');
    const sessions = await memory.listSessions();
    expect(sessions[0]?.status).toBe('failed');
    expect(run).not.toHaveBeenCalled();
  });

  it('fails when the executor ends without a terminal event', async () => {
    const planner = {
      createPlan: vi.fn().mockResolvedValue(planFor('goal')),
      lastUsage: undefined,
    };
    const executor: PlanExecutorPort = {
      run: vi.fn().mockReturnValue(
        (async function* nonTerminal() {
          yield { type: 'plan.created' as const, sessionId: 'ignored', plan: planFor('goal') };
        })(),
      ),
    };
    const memory = new SessionMemory();
    const runtime = new AgentRuntime({ planner, executor, memory, tools: { call: vi.fn() } });

    const events = await collect(runtime.run('goal'));

    expect(events.map((event) => event.type)).toEqual(['plan.created', 'failed']);
    expect(events.at(-1)).toMatchObject({
      type: 'failed',
      error: expect.stringContaining('without a terminal event'),
    });
    const sessions = await memory.listSessions();
    expect(sessions[0]?.status).toBe('failed');
  });

  it('cancels before planning when the signal is already aborted', async () => {
    const planner = { createPlan: vi.fn(), lastUsage: undefined };
    const executor: PlanExecutorPort = { run: vi.fn() };
    const memory = new SessionMemory();
    const runtime = new AgentRuntime({ planner, executor, memory, tools: { call: vi.fn() } });
    const controller = new AbortController();
    controller.abort();

    const events = await collect(runtime.run('goal', { signal: controller.signal }));

    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe('cancelled');
    expect(planner.createPlan).not.toHaveBeenCalled();
    const sessions = await memory.listSessions();
    expect(sessions[0]?.status).toBe('cancelled');
  });

  it('rejects an empty goal without creating a session', async () => {
    const memory = new SessionMemory();
    const runtime = new AgentRuntime({
      planner: { createPlan: vi.fn(), lastUsage: undefined },
      executor: { run: vi.fn() },
      memory,
      tools: { call: vi.fn() },
    });

    const events = await collect(runtime.run('   '));

    expect(events[0]?.type).toBe('failed');
    expect(await memory.listSessions()).toHaveLength(0);
  });

  it('passes its budgets to the executor', async () => {
    const planner = {
      createPlan: vi.fn().mockResolvedValue(planFor('goal')),
      lastUsage: undefined,
    };
    const run = vi.fn().mockReturnValue(
      (async function* fail() {
        yield { type: 'failed' as const, sessionId: 'session-1', error: 'budget' };
      })(),
    );
    const executor: PlanExecutorPort = { run };
    const memory = new SessionMemory();
    const runtime = new AgentRuntime({
      planner,
      executor,
      memory,
      tools: { call: vi.fn() },
      maxSteps: 3,
      maxToolCalls: 4,
      maxTokens: 500,
    });

    await collect(runtime.run('goal'));

    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({ goal: 'goal' }),
      expect.anything(),
      expect.objectContaining({ maxSteps: 3, maxToolCalls: 4, maxTokens: 500 }),
    );
  });

  it('cancels an in-flight run and leaves no running tool-call records', async () => {
    const planner = {
      createPlan: vi.fn().mockResolvedValue(planFor('cancel this run')),
      lastUsage: undefined,
    };
    // A fake executor keeps this test focused on runtime persistence: the
    // executor facade is covered against the AI SDK loop in its own test file.
    const executor: PlanExecutorPort = {
      async *run(_plan, _tools, options) {
        const sessionId = options?.sessionId ?? 'session-x';
        yield { type: 'plan.created' as const, sessionId, plan: planFor('cancel this run') };
        yield {
          type: 'tool.called' as const,
          sessionId,
          toolCallId: 'call-1',
          tool: 'search_marketplace_products',
          input: { query: 'slow' },
        };
        yield {
          type: 'tool.result' as const,
          sessionId,
          toolCallId: 'call-1',
          error: 'TASK_CANCELLED: tool call cancelled',
        };
        yield { type: 'cancelled' as const, sessionId };
      },
    };
    const memory = new SessionMemory();
    const runtime = new AgentRuntime({ planner, executor, memory, tools: { call: vi.fn() } });

    const events = await collect(runtime.run('cancel this run'));

    expect(events.at(-1)?.type).toBe('cancelled');
    const session = (await memory.listSessions())[0];
    expect(session?.status).toBe('cancelled');
    const calls = await memory.listToolCalls(session!.id);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.status).toBe('cancelled');
    expect(calls.every((call) => call.status !== 'running')).toBe(true);
  });

  it('attributes planning usage per concurrent run', async () => {
    const memory = new SessionMemory();
    const seen: Array<{ goal: string; initialTokens: number }> = [];
    const executor: PlanExecutorPort = {
      async *run(plan, _tools, options) {
        seen.push({ goal: plan.goal, initialTokens: options?.initialTokens ?? 0 });
        yield { type: 'completed', sessionId: options?.sessionId ?? 'session-x' };
      },
    };
    const model = new MockLanguageModelV4({
      doGenerate: async (options) => {
        const big = JSON.stringify(options.prompt).includes('big goal');
        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify({
                steps: [{ name: 'Search', tool: 'search_marketplace_products', input: {} }],
              }),
            },
          ],
          finishReason: { unified: 'stop' as const, raw: undefined },
          usage: big
            ? {
                inputTokens: {
                  total: 120,
                  noCache: 120,
                  cacheRead: undefined,
                  cacheWrite: undefined,
                },
                outputTokens: { total: 80, text: 80, reasoning: undefined },
              }
            : usage,
          warnings: [],
        };
      },
    });
    const planner = new ResearchPlanner({
      model,
      allowedTools: ['search_marketplace_products'],
    });
    const runtime = new AgentRuntime({ planner, executor, memory, tools: { call: vi.fn() } });

    await Promise.all([collect(runtime.run('small goal')), collect(runtime.run('big goal'))]);

    const small = seen.find((entry) => entry.goal === 'small goal');
    const big = seen.find((entry) => entry.goal === 'big goal');
    expect(small?.initialTokens).toBe(20);
    expect(big?.initialTokens).toBe(200);
  });

  it('emits a terminal failure when persistence throws', async () => {
    const memory = new SessionMemory({ store: new FailingMessageStore() });
    const runtime = new AgentRuntime({
      planner: { createPlan: vi.fn().mockResolvedValue(planFor('goal')), lastUsage: undefined },
      executor: { run: vi.fn() },
      memory,
      tools: { call: vi.fn() },
    });

    const events = await collect(runtime.run('goal'));

    expect(events.at(-1)).toMatchObject({
      type: 'failed',
      error: expect.stringContaining('disk full'),
    });
    const sessions = await memory.listSessions();
    expect(sessions[0]?.status).toBe('failed');
  });

  it('settles the session when the consumer abandons the stream', async () => {
    const memory = new SessionMemory();
    const executor: PlanExecutorPort = {
      async *run(_plan, _tools, options) {
        yield {
          type: 'plan.created' as const,
          sessionId: options?.sessionId ?? 'session-x',
          plan: planFor('goal'),
        };
      },
    };
    const runtime = new AgentRuntime({
      planner: { createPlan: vi.fn().mockResolvedValue(planFor('goal')), lastUsage: undefined },
      executor,
      memory,
      tools: { call: vi.fn() },
    });

    const iterator = runtime.run('goal')[Symbol.asyncIterator]();
    const first = await iterator.next();
    expect(first.value?.type).toBe('plan.created');
    await iterator.return(undefined);

    const sessions = await memory.listSessions();
    expect(sessions[0]?.status).toBe('cancelled');
  });
});
