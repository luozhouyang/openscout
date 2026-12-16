/**
 * Agent runtime (spec §13.1–13.2, §13.5).
 *
 * One research run: create a resumable session, plan with the injected planner,
 * execute the plan through the injected tool port, and mirror every event into
 * session memory. The runtime never talks to a database or a vendor SDK
 * directly; both are ports supplied by the composition root.
 *
 * Failure policy: every run ends with exactly one of `completed`, `failed` or
 * `cancelled`, even when persistence throws. Tool calls left running are always
 * settled on the way out so resume never shows a stale `running` record. If the
 * executor ends without a terminal event the runtime emits `failed` rather than
 * pretending the run succeeded.
 */

import type { AgentEvent, AgentPlan, JsonObject } from '@openscout/contracts';
import { isAppError } from '@openscout/shared';

import type { AgentRunOptions, ToolProvider } from './executor/task-executor.ts';
import { SessionMemory, type SessionSnapshot } from './memory/session-memory.ts';
import { EMPTY_MODEL_USAGE, totalModelTokens, type ModelUsage } from './model/usage.ts';
import type { PlannerCallOptions, ResearchPlannerPort } from './planner/research-planner.ts';
import { isAborted } from './utils/abort.ts';

export interface PlanExecutorPort {
  run(plan: AgentPlan, tools: ToolProvider, options?: AgentRunOptions): AsyncIterable<AgentEvent>;
}

export interface AgentRuntimeOptions {
  planner: ResearchPlannerPort;
  executor: PlanExecutorPort;
  memory: SessionMemory;
  tools: ToolProvider;
  maxSteps?: number;
  maxToolCalls?: number;
  maxTokens?: number;
  /** Per-call model timeout forwarded to the planner. */
  plannerTimeoutMs?: number;
}

export interface AgentRunRequest {
  signal?: AbortSignal;
  context?: Record<string, unknown>;
  metadata?: JsonObject;
}

export class AgentRuntime {
  private readonly planner: ResearchPlannerPort;
  private readonly executor: PlanExecutorPort;
  private readonly memory: SessionMemory;
  private readonly tools: ToolProvider;
  private readonly maxSteps: number | undefined;
  private readonly maxToolCalls: number | undefined;
  private readonly maxTokens: number | undefined;
  private readonly plannerTimeoutMs: number | undefined;

  constructor(options: AgentRuntimeOptions) {
    this.planner = options.planner;
    this.executor = options.executor;
    this.memory = options.memory;
    this.tools = options.tools;
    this.maxSteps = options.maxSteps;
    this.maxToolCalls = options.maxToolCalls;
    this.maxTokens = finiteOrUndefined(options.maxTokens);
    this.plannerTimeoutMs = finiteOrUndefined(options.plannerTimeoutMs);
  }

  async *run(goal: string, request: AgentRunRequest = {}): AsyncGenerator<AgentEvent> {
    let sessionId: string | undefined;
    let terminal = false;

    try {
      if (goal.trim().length === 0) {
        yield {
          type: 'failed',
          sessionId: globalThis.crypto.randomUUID(),
          error: 'AGENT_ERROR: research goal must not be empty',
        };
        return;
      }

      const session = await this.memory.createSession(goal, request.metadata ?? {});
      sessionId = session.id;
      await this.memory.appendMessage(session.id, 'user', goal);
      const signal = request.signal;

      if (isAborted(signal)) {
        await this.memory.markSessionStatus(session.id, 'cancelled');
        terminal = true;
        yield { type: 'cancelled', sessionId: session.id };
        return;
      }

      let plan: AgentPlan;
      let plannerUsage: ModelUsage = { ...EMPTY_MODEL_USAGE };
      const plannerOptions: PlannerCallOptions = {
        ...(signal === undefined ? {} : { signal }),
        ...(this.plannerTimeoutMs === undefined ? {} : { timeoutMs: this.plannerTimeoutMs }),
      };

      try {
        if (this.planner.createPlanWithUsage !== undefined) {
          const result = await this.planner.createPlanWithUsage(
            goal,
            request.context ?? {},
            plannerOptions,
          );
          plan = result.plan;
          plannerUsage = result.usage;
        } else {
          plan = await this.planner.createPlan(goal, request.context ?? {}, plannerOptions);
          plannerUsage = this.planner.lastUsage ?? { ...EMPTY_MODEL_USAGE };
        }
      } catch (error) {
        const message = describeError(error);
        if (isCancellation(error, signal)) {
          await this.memory.markSessionStatus(session.id, 'cancelled');
          terminal = true;
          yield { type: 'cancelled', sessionId: session.id };
          return;
        }
        await this.memory.appendMessage(session.id, 'system', `Planning failed: ${message}`);
        await this.memory.markSessionStatus(session.id, 'failed');
        terminal = true;
        yield { type: 'failed', sessionId: session.id, error: message };
        return;
      }

      await this.memory.attachPlan(session.id, plan.id);
      await this.memory.appendMessage(session.id, 'system', JSON.stringify(plan));

      const initialTokens = totalModelTokens(plannerUsage);
      const executorOptions: AgentRunOptions = {
        sessionId: session.id,
        ...(signal === undefined ? {} : { signal }),
        ...(this.maxSteps === undefined ? {} : { maxSteps: this.maxSteps }),
        ...(this.maxToolCalls === undefined ? {} : { maxToolCalls: this.maxToolCalls }),
        ...(this.maxTokens === undefined ? {} : { maxTokens: this.maxTokens }),
        ...(initialTokens === 0 ? {} : { initialTokens }),
      };

      const narration = new Map<string, string>();

      for await (const event of this.executor.run(plan, this.tools, executorOptions)) {
        await this.persistEvent(session.id, event, narration);
        if (event.type === 'completed' || event.type === 'failed' || event.type === 'cancelled') {
          terminal = true;
        }
        yield event;
        if (terminal) {
          return;
        }
      }

      await this.flushNarration(session.id, narration);
      const message = 'AGENT_ERROR: agent executor ended without a terminal event';
      await this.memory.appendMessage(session.id, 'system', message);
      await this.memory.finishRunningToolCalls(session.id, 'failed', message);
      await this.memory.markSessionStatus(session.id, 'failed');
      terminal = true;
      yield { type: 'failed', sessionId: session.id, error: message };
    } catch (error) {
      const message = describeError(error);
      const failedSessionId = sessionId;
      if (failedSessionId !== undefined) {
        await bestEffort(() =>
          this.memory.finishRunningToolCalls(failedSessionId, 'failed', message),
        );
        await bestEffort(() =>
          this.memory.appendMessage(failedSessionId, 'system', `Run failed: ${message}`),
        );
        await bestEffort(() => this.memory.markSessionStatus(failedSessionId, 'failed'));
      }
      terminal = true;
      yield {
        type: 'failed',
        sessionId: failedSessionId ?? globalThis.crypto.randomUUID(),
        error: message,
      };
    } finally {
      const abandonedSessionId = sessionId;
      if (!terminal && abandonedSessionId !== undefined) {
        // The consumer stopped reading without a terminal event: settle state.
        await bestEffort(() =>
          this.memory.finishRunningToolCalls(
            abandonedSessionId,
            'cancelled',
            'run abandoned before a terminal event',
          ),
        );
        await bestEffort(() => this.memory.markSessionStatus(abandonedSessionId, 'cancelled'));
      }
    }
  }

  resumeSession(sessionId: string): Promise<SessionSnapshot> {
    return this.memory.resume(sessionId);
  }

  private async persistEvent(
    sessionId: string,
    event: AgentEvent,
    narration: Map<string, string>,
  ): Promise<void> {
    switch (event.type) {
      case 'plan.created':
        return;
      case 'tool.called':
        await this.memory.recordToolCall({
          id: event.toolCallId,
          sessionId,
          tool: event.tool,
          input: event.input,
        });
        return;
      case 'tool.result': {
        const status =
          event.error === undefined
            ? 'succeeded'
            : event.error.startsWith('TASK_CANCELLED')
              ? 'cancelled'
              : 'failed';
        await this.memory.finishToolCall(event.toolCallId, {
          status,
          ...(event.output === undefined ? {} : { output: event.output }),
          ...(event.error === undefined ? {} : { error: event.error }),
        });
        await this.memory.appendMessage(sessionId, 'tool', event.error ?? safeJson(event.output), {
          toolCallId: event.toolCallId,
        });
        return;
      }
      case 'message.delta': {
        narration.set(event.messageId, (narration.get(event.messageId) ?? '') + event.delta);
        return;
      }
      case 'completed':
        await this.flushNarration(sessionId, narration);
        await this.memory.finishRunningToolCalls(
          sessionId,
          'failed',
          'tool call never settled before completion',
        );
        await this.memory.markSessionStatus(sessionId, 'completed');
        return;
      case 'failed':
        await this.flushNarration(sessionId, narration);
        await this.memory.appendMessage(sessionId, 'system', `Run failed: ${event.error}`);
        await this.memory.finishRunningToolCalls(sessionId, 'failed', event.error);
        await this.memory.markSessionStatus(sessionId, 'failed');
        return;
      case 'cancelled':
        await this.flushNarration(sessionId, narration);
        await this.memory.finishRunningToolCalls(
          sessionId,
          'cancelled',
          'run cancelled before the tool call settled',
        );
        await this.memory.markSessionStatus(sessionId, 'cancelled');
        return;
      default:
        return;
    }
  }

  private async flushNarration(sessionId: string, narration: Map<string, string>): Promise<void> {
    for (const [messageId, content] of narration) {
      await this.memory.appendMessage(sessionId, 'assistant', content, { id: messageId });
    }
    narration.clear();
  }
}

function isCancellation(error: unknown, signal: AbortSignal | undefined): boolean {
  return isAborted(signal) || (isAppError(error) && error.code === 'TASK_CANCELLED');
}

async function bestEffort(action: () => Promise<unknown>): Promise<void> {
  try {
    await action();
  } catch {
    // Persistence is already failing; do not mask the terminal event.
  }
}

function finiteOrUndefined(value: number | undefined): number | undefined {
  return value === undefined || !Number.isFinite(value) ? undefined : value;
}

function describeError(error: unknown): string {
  if (isAppError(error)) {
    return `${error.code}: ${error.message}`;
  }
  return error instanceof Error ? error.message : String(error);
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? 'null';
  } catch {
    return '"[unserializable]"';
  }
}
