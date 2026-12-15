/**
 * Plan normalization and validation shared by the planner and the executor.
 *
 * A model (or a caller) may omit ids, names and dependencies; the normalizer
 * fills safe defaults and then enforces the hard limits: at most 12 steps, only
 * registered tools, unique ids, resolvable dependencies and no cycles.
 *
 * `dependsOn` is ordering-only. A step may declare `inputFrom` entries that
 * map a target input key to `"<stepId>.<dot.path>"` in a dependency's output;
 * the plan runner resolves those paths and injects the values into the step
 * input before the tool is called. Paths referencing a non-dependency step or
 * lacking a nested output path are rejected during normalization.
 */

import {
  AgentPlanSchema,
  AgentPlanStepSchema,
  type AgentPlan,
  type AgentPlanStep,
} from '@product-scout/contracts';
import { AppError, nowIso } from '@product-scout/shared';
import { z } from 'zod';

/** Hard cap from spec §13.2. Configuration may lower it, never raise it. */
export const MAX_PLAN_STEPS = 12;

const RawPlanStepSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().min(1).optional(),
  tool: z.string().min(1),
  input: z.unknown().optional(),
  dependsOn: z.array(z.string().min(1)).optional(),
  inputFrom: z.record(z.string().min(1), z.string().min(1)).optional(),
  estimatedStage: z.string().min(1).optional(),
});

export type PlanStepInput = {
  id?: string | undefined;
  name?: string | undefined;
  tool: string;
  input?: unknown;
  dependsOn?: readonly string[] | undefined;
  inputFrom?: Record<string, string> | undefined;
  estimatedStage?: string | undefined;
};

export interface PlanInput {
  id?: string | undefined;
  sessionId?: string | undefined;
  goal?: string | undefined;
  createdAt?: string | undefined;
  steps: readonly PlanStepInput[];
}

export interface NormalizePlanOptions {
  /** Effective step limit, clamped to MAX_PLAN_STEPS. */
  maxSteps?: number;
  /** When provided, any other tool name is rejected. */
  allowedTools?: readonly string[];
  /** Fallback goal when the plan does not carry one. */
  goal?: string;
  /** Plan id when the input has none. Defaults to a random id. */
  planId?: string;
  generateId?: () => string;
  now?: () => string;
}

export function planError(message: string, context?: Record<string, unknown>): AppError {
  return new AppError('AGENT_ERROR', message, {
    retryable: false,
    ...(context === undefined ? {} : { context }),
  });
}

export function effectiveStepLimit(configured?: number): number {
  if (configured === undefined || !Number.isFinite(configured)) {
    return MAX_PLAN_STEPS;
  }
  return Math.max(1, Math.min(Math.trunc(configured), MAX_PLAN_STEPS));
}

/**
 * Coerces an injected numeric option to a bounded integer. Non-finite values
 * (NaN, ±Infinity) fall back to the default rather than disabling a budget.
 */
export function sanitizeInteger(
  value: number | undefined,
  fallback: number,
  minimum: number,
): number {
  if (value === undefined || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(minimum, Math.trunc(value));
}

/** Returns a finite, non-negative option or `undefined` when it is unusable. */
export function sanitizeNonNegative(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value)) {
    return undefined;
  }
  return Math.max(0, value);
}

export function normalizePlan(input: PlanInput, options: NormalizePlanOptions = {}): AgentPlan {
  const maxSteps = effectiveStepLimit(options.maxSteps);
  if (!Array.isArray(input.steps)) {
    throw planError('plan steps must be an array');
  }
  if (input.steps.length === 0) {
    throw planError('plan must contain at least one step');
  }
  if (input.steps.length > maxSteps) {
    throw planError(`plan exceeds the maximum of ${maxSteps} steps`, {
      steps: input.steps.length,
      maxSteps,
    });
  }

  const steps = input.steps.map((raw, index) => {
    const parsed = RawPlanStepSchema.safeParse(raw);
    if (!parsed.success) {
      throw planError(`plan step ${index + 1} is invalid`, {
        step: index + 1,
        issues: parsed.error.issues,
      });
    }
    const step = parsed.data;
    if (options.allowedTools !== undefined && !options.allowedTools.includes(step.tool)) {
      throw planError(`plan references unknown tool: ${step.tool}`, {
        step: index + 1,
        tool: step.tool,
        allowedTools: [...options.allowedTools],
      });
    }
    const id = step.id ?? `step-${index + 1}`;
    const dependsOn = step.dependsOn ?? [];
    if (step.inputFrom !== undefined) {
      for (const source of Object.values(step.inputFrom)) {
        const [depId, ...pathParts] = source.split('.');
        if (
          depId === undefined ||
          !dependsOn.includes(depId) ||
          pathParts.length === 0 ||
          pathParts.some((part) => part.length === 0)
        ) {
          throw planError(
            `plan step ${id} inputFrom references non-dependency or invalid path: ${source}`,
          );
        }
      }
    }
    return AgentPlanStepSchema.parse({
      id,
      name: step.name ?? step.tool,
      tool: step.tool,
      input: step.input ?? {},
      dependsOn,
      ...(step.inputFrom === undefined ? {} : { inputFrom: step.inputFrom }),
      ...(step.estimatedStage === undefined ? {} : { estimatedStage: step.estimatedStage }),
    });
  });

  const byId = new Map<string, AgentPlanStep>();
  for (const step of steps) {
    if (byId.has(step.id)) {
      throw planError(`plan contains duplicate step id: ${step.id}`, { stepId: step.id });
    }
    byId.set(step.id, step);
  }
  for (const step of steps) {
    for (const dependency of step.dependsOn) {
      if (!byId.has(dependency)) {
        throw planError(`plan step ${step.id} depends on unknown step: ${dependency}`, {
          stepId: step.id,
          dependency,
        });
      }
    }
  }
  topologicalOrder(steps);

  const generateId = options.generateId ?? (() => globalThis.crypto.randomUUID());
  const goal = (input.goal ?? options.goal ?? 'agent research run').trim();
  return AgentPlanSchema.parse({
    id: options.planId ?? input.id ?? generateId(),
    ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
    goal: goal.length === 0 ? 'agent research run' : goal,
    steps,
    createdAt: input.createdAt ?? (options.now ?? nowIso)(),
  });
}

/**
 * Stable topological order (Kahn). Ties keep plan order, so the same plan
 * always executes the same way. Throws on a dependency cycle.
 */
export function topologicalOrder(steps: readonly AgentPlanStep[]): AgentPlanStep[] {
  const byId = new Map(steps.map((step) => [step.id, step]));
  const remainingDependencies = new Map<string, number>();
  const dependents = new Map<string, string[]>();

  for (const step of steps) {
    remainingDependencies.set(step.id, step.dependsOn.length);
    for (const dependency of step.dependsOn) {
      const list = dependents.get(dependency) ?? [];
      list.push(step.id);
      dependents.set(dependency, list);
    }
  }

  const queue: string[] = steps
    .filter((step) => step.dependsOn.length === 0)
    .map((step) => step.id);
  const ordered: AgentPlanStep[] = [];

  while (queue.length > 0) {
    const id = queue.shift();
    if (id === undefined) {
      break;
    }
    const step = byId.get(id);
    if (step !== undefined) {
      ordered.push(step);
    }
    for (const dependent of dependents.get(id) ?? []) {
      const remaining = (remainingDependencies.get(dependent) ?? 0) - 1;
      remainingDependencies.set(dependent, remaining);
      if (remaining === 0) {
        queue.push(dependent);
      }
    }
  }

  if (ordered.length !== steps.length) {
    throw planError('plan contains a dependency cycle');
  }
  return ordered;
}
