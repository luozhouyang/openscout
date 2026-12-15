/**
 * Agent runtime package (spec §13.1–13.2, §13.5).
 *
 * The runtime wires four injected pieces together: a model-backed research
 * planner, a bounded plan executor running the AI SDK tool loop, resumable
 * session memory, and a tool provider (the MCP in-process client in the desktop
 * app). Nothing here reads environment variables, opens a database, or calls a
 * network API on its own.
 */

export { mapStreamToAgentEvents, type MapStreamOptions } from './agent/events.ts';
export {
  createResearchAgent,
  type ResearchAgentOptions,
  type ResearchAgentToolApproval,
} from './agent/research-agent.ts';
export { FINAL_TOOL, researchFinalized, tokenBudgetStop } from './agent/stop-conditions.ts';
export { createAgentTools, guardToolSet } from './agent/tools.ts';
export {
  resolveStepInput,
  runPlanSteps,
  type PlanStepExecution,
  type RunPlanOptions,
} from './executor/plan-runner.ts';
export {
  EntryContentGenerator,
  type EntryContentDraft,
  type EntryContentInput,
  type EntryContentModelCall,
  type EntryContentModelOutput,
} from './entry/entry-content-generator.ts';
export {
  AgentExecutor,
  DEFAULT_TOOL_TIMEOUT_MS,
  type AgentExecutorOptions,
  type AgentRunOptions,
  type ToolCallContext,
  type ToolDefinition,
  type ToolProvider,
} from './executor/task-executor.ts';
export {
  InMemoryAgentMemoryStore,
  SessionMemory,
  type AgentMemoryStore,
  type AppendMessageOptions,
  type FinishToolCallInput,
  type RecordToolCallInput,
  type SessionMemoryOptions,
  type SessionSnapshot,
} from './memory/session-memory.ts';
export { modelError, normalizeModelError, type ModelErrorOptions } from './model/errors.ts';
export type { AiModelConfig, AiProviderKind } from './model/provider-config.ts';
export { createLanguageModel } from './model/registry.ts';
export {
  addModelUsage,
  EMPTY_MODEL_USAGE,
  toModelUsage,
  totalModelTokens,
  type ModelUsage,
} from './model/usage.ts';
export {
  effectiveStepLimit,
  MAX_PLAN_STEPS,
  normalizePlan,
  planError,
  sanitizeInteger,
  sanitizeNonNegative,
  topologicalOrder,
  type NormalizePlanOptions,
  type PlanInput,
  type PlanStepInput,
} from './planner/plan.ts';
export {
  DEFAULT_PLANNER_TIMEOUT_MS,
  ResearchPlanner,
  type PlannerCallOptions,
  type PlannerResult,
  type ResearchPlannerOptions,
  type ResearchPlannerPort,
} from './planner/research-planner.ts';
export {
  buildPlannerSystemPrompt,
  RESEARCH_AGENT_SYSTEM_PROMPT,
  RESEARCH_PLANNER_SYSTEM_PROMPT,
  type PlannerPromptOptions,
} from './prompts/system.ts';
export {
  AgentRuntime,
  type AgentRunRequest,
  type AgentRuntimeOptions,
  type PlanExecutorPort,
} from './runtime.ts';
export {
  BUILTIN_SKILLS,
  DEFAULT_KNOWN_TOOLS,
  parseSkill,
  SkillLoader,
  type ParseSkillOptions,
  type Skill,
  type SkillLoaderOptions,
} from './skills/loader.ts';
export { CORE_SKILL_NAMES, PLATFORM_SKILL_NAMES, SkillRegistry } from './skills/registry.ts';
export {
  safeValidateAgentOutput,
  validateAgentOutput,
  type AgentOutputIssue,
  type SafeAgentOutputResult,
  type ValidateAgentOutputOptions,
} from './safety/output-validator.ts';
export { createToolApprovalPolicy, type ToolPolicyEntry } from './safety/tool-approval.ts';
export {
  assertToolAllowed,
  HIGH_RISK_TOOLS,
  isHighRiskTool,
  ToolPolicy,
  type ConfirmationSource,
  type ToolCallOrigin,
  type ToolPolicyContext,
  type ToolPolicyOptions,
} from './safety/tool-policy.ts';
export {
  UNTRUSTED_CONTENT_LIMITS,
  wrapUntrustedContent,
  type UntrustedContentKind,
  type WrapUntrustedContentOptions,
} from './safety/untrusted-content.ts';
export {
  cancellationError,
  createAbortScope,
  isAborted,
  settleWithTimeout,
  sleepWithSignal,
  type AbortScope,
} from './utils/abort.ts';
export { buildSkillCatalogPrompt, type SkillCandidate, type SkillSource } from './skills/prompt.ts';
export {
  createLoadSkillTool,
  MAX_SKILL_BODY_BYTES,
  type LoadSkillResult,
} from './skills/load-tool.ts';
