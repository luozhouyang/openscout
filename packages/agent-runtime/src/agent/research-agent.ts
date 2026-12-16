import { ToolLoopAgent, isStepCount } from 'ai';
import type { LanguageModel, ToolLoopAgentSettings, ToolSet } from 'ai';

import type { ReasoningEffort } from '@openscout/contracts';

import { researchFinalized, tokenBudgetStop } from './stop-conditions.ts';

/**
 * Tool approval configuration accepted by the underlying AI SDK agent.
 *
 * Derived from the installed `ToolLoopAgentSettings` because
 * `ToolApprovalConfiguration` takes a second, non-defaulted runtime-context
 * type argument in the installed AI SDK version.
 */
export type ResearchAgentToolApproval = NonNullable<
  ToolLoopAgentSettings<never, ToolSet>['toolApproval']
>;

export interface ResearchAgentOptions {
  model: LanguageModel;
  tools: ToolSet;
  instructions: string;
  maxSteps?: number;
  maxTokens?: number;
  toolApproval?: ResearchAgentToolApproval;
  /**
   * Portable AI SDK reasoning level. Omitted leaves the provider default in
   * place; never set the equivalent `providerOptions` at the same time.
   */
  reasoning?: ReasoningEffort;
}

/**
 * Builds the native AI SDK tool-loop agent used for research runs.
 *
 * The loop is bounded three ways: the step count (default 12), a successful
 * publish (or an explicit inconclusive publish), and the optional token budget.
 */
export function createResearchAgent(options: ResearchAgentOptions): ToolLoopAgent<never, ToolSet> {
  return new ToolLoopAgent({
    model: options.model,
    instructions: options.instructions,
    tools: options.tools,
    stopWhen: [
      isStepCount(Math.max(1, options.maxSteps ?? 12)),
      researchFinalized,
      tokenBudgetStop(options.maxTokens),
    ],
    toolCallConcurrency: 1,
    ...(options.toolApproval != null ? { toolApproval: options.toolApproval } : {}),
    ...(options.reasoning === undefined ? {} : { reasoning: options.reasoning }),
  });
}
