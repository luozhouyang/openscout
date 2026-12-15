import type { AgentPlan, AgentPlanStep } from '@product-scout/contracts';
import { AppError } from '@product-scout/shared';

import { topologicalOrder } from '../planner/plan.ts';
import type { ToolCallContext, ToolProvider } from './task-executor.ts';

export interface PlanStepExecution {
  stepId: string;
  tool: string;
  input: Record<string, unknown>;
  output: unknown;
}

export interface RunPlanOptions {
  sessionId?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

function readPath(value: unknown, segments: readonly string[]): unknown {
  let current: unknown = value;
  for (const segment of segments) {
    if (current === null || typeof current !== 'object') return undefined;
    if (Array.isArray(current)) {
      const index = Number(segment);
      if (!Number.isInteger(index) || index < 0 || index >= current.length) return undefined;
      current = current[index];
      continue;
    }
    if (!Object.hasOwn(current, segment)) return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function resolveStepInput(
  step: AgentPlanStep,
  outputs: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const base = isRecord(step.input) ? { ...step.input } : {};
  const inputFrom = step.inputFrom;
  if (inputFrom === undefined) return base;
  for (const [targetKey, source] of Object.entries(inputFrom)) {
    const parts = source.split('.');
    const [dependencyId, ...path] = parts;
    if (dependencyId === undefined || path.length === 0) {
      throw new AppError('AGENT_ERROR', `inputFrom path is invalid: ${source}`, {
        retryable: false,
      });
    }
    if (!step.dependsOn.includes(dependencyId)) {
      throw new AppError(
        'AGENT_ERROR',
        `inputFrom references non-dependency step: ${dependencyId}`,
        { retryable: false },
      );
    }
    if (!(dependencyId in outputs)) {
      throw new AppError('AGENT_ERROR', `inputFrom dependency output is missing: ${dependencyId}`, {
        retryable: false,
      });
    }
    const resolved = readPath(outputs[dependencyId], path);
    if (resolved === undefined) {
      throw new AppError('AGENT_ERROR', `inputFrom path not found: ${source}`, {
        retryable: false,
        context: { stepId: step.id, targetKey, source },
      });
    }
    base[targetKey] = resolved;
  }
  return base;
}

export async function runPlanSteps(
  plan: AgentPlan,
  tools: ToolProvider,
  options: RunPlanOptions = {},
): Promise<PlanStepExecution[]> {
  const ordered = topologicalOrder(plan.steps);
  const outputs: Record<string, unknown> = {};
  const results: PlanStepExecution[] = [];
  for (const step of ordered) {
    if (options.signal?.aborted) {
      throw new AppError('AGENT_ERROR', 'plan execution cancelled', { retryable: false });
    }
    const input = resolveStepInput(step, outputs);
    const context: ToolCallContext = {
      stepId: step.id,
      ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      timeoutMs: options.timeoutMs ?? 60_000,
    };
    const output = await tools.call(step.tool, input, context);
    outputs[step.id] = output;
    results.push({ stepId: step.id, tool: step.tool, input, output });
  }
  return results;
}
