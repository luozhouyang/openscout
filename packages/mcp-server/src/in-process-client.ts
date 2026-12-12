import { createHash } from 'node:crypto';

import { tool } from 'ai';
import type { ToolSet } from 'ai';

import type { McpServices } from './services.ts';
import type { McpToolDefinition, ToolExecutionContext } from './tool-registry.ts';
import { createToolRegistry } from './tools/index.ts';
import type { ToolsetName } from './toolset.ts';

export interface InProcessMcpClientOptions {
  /** Which tool-surface budget to expose; defaults to the full 37-tool set. */
  toolset?: ToolsetName;
}

export interface InProcessMcpClient {
  /** Materializes the one and only AI SDK tool set. */
  tools(): Promise<ToolSet>;
  definitions: McpToolDefinition[];
  close(): Promise<void>;
}

/** Research-event outcome for one tool call (§7). */
type ResearchEventOutcome = 'ok' | 'refused' | 'error';

function sha256(value: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(value) ?? '')
    .digest('hex');
}

function readResearchId(value: unknown): string | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const researchId = (value as Record<string, unknown>)['researchId'];
  return typeof researchId === 'string' && researchId.length > 0 ? researchId : undefined;
}

function readEvidenceIds(value: unknown): string[] {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return [];
  }
  const ids = (value as Record<string, unknown>)['evidenceIds'];
  if (!Array.isArray(ids)) {
    return [];
  }
  return [...new Set(ids.filter((id): id is string => typeof id === 'string' && id.length > 0))];
}

const REFUSED_STATUSES: ReadonlySet<string> = new Set(['unsupported', 'not_found', 'refused']);

function outcomeOf(result: unknown): ResearchEventOutcome {
  if (result === null || typeof result !== 'object' || Array.isArray(result)) {
    return 'ok';
  }
  const status = (result as Record<string, unknown>)['status'];
  return typeof status === 'string' && REFUSED_STATUSES.has(status) ? 'refused' : 'ok';
}

/**
 * Appends one research event for a tool call that belongs to a run.
 *
 * Evidence-bearing reads and writes are counted the same way as collection
 * calls: the run budget (§5.4, ≤60 calls) must include `get_research_context`
 * and `check_research`, otherwise an agent could inspect the blackboard for
 * free. A missing run or a recorder failure never changes the tool result.
 */
function recordEvent(
  services: McpServices,
  tool: string,
  input: unknown,
  result: unknown,
  outcome: ResearchEventOutcome,
  durationMs: number,
): void {
  const researchId = readResearchId(result) ?? readResearchId(input);
  if (researchId === undefined || services.runs === undefined) {
    return;
  }
  try {
    services.runs.recordEvent({
      researchId,
      tool,
      inputHash: sha256(input),
      outcome,
      durationMs,
      evidenceIds: readEvidenceIds(result),
    });
  } catch {
    // A research event is diagnostic; never let it mask a tool result or the
    // original failure the caller is about to receive.
  }
}

function toToolSet(
  registry: ReturnType<typeof createToolRegistry>,
  services: McpServices,
): ToolSet {
  const entries = registry.definitions.map((definition) => {
    const execute = async (
      input: unknown,
      options: { abortSignal?: AbortSignal; toolCallId?: string },
    ): Promise<unknown> => {
      const context: ToolExecutionContext = {
        // The AI SDK approval policy derived from these same definitions is
        // the user-facing gate for mutating tools. Reaching `execute` means the
        // call was approved, so the registry may treat it as confirmed.
        ...(definition.mutates ? { confirmed: true } : {}),
        ...(options.abortSignal === undefined ? {} : { signal: options.abortSignal }),
        ...(options.toolCallId === undefined ? {} : { toolCallId: options.toolCallId }),
        ...(definition.timeoutMs === undefined ? {} : { timeoutMs: definition.timeoutMs }),
      };

      const startedAt = Date.now();
      try {
        const result = await registry.call(definition.name, input, context);
        recordEvent(
          services,
          definition.name,
          input,
          result,
          outcomeOf(result),
          Date.now() - startedAt,
        );
        return result;
      } catch (error) {
        recordEvent(services, definition.name, input, undefined, 'error', Date.now() - startedAt);
        throw error;
      }
    };

    return [
      definition.name,
      tool({
        description: definition.description,
        inputSchema: definition.input,
        execute,
      }),
    ] as const;
  });

  return Object.fromEntries(entries) as ToolSet;
}

/**
 * In-process MCP client used by the desktop composition root.
 *
 * It does not open a socket or a child process: the same `ToolRegistry` that
 * backs the stdio server is adapted directly into an AI SDK `ToolSet`. The
 * returned `definitions` array is the source for the tool-approval policy, so
 * the runtime never keeps a second, drifting definition set.
 */
export async function createInProcessClient(
  services: McpServices,
  options: InProcessMcpClientOptions = {},
): Promise<InProcessMcpClient> {
  const registry = createToolRegistry(services, options);
  const toolSet = toToolSet(registry, services);
  return {
    definitions: registry.definitions,
    tools: async () => toolSet,
    close: async () => undefined,
  };
}
