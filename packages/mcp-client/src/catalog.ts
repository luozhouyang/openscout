import type { McpServerConfig } from '@openscout/contracts';
import { AppError } from '@openscout/shared';
import { jsonSchema, tool as aiTool } from 'ai';
import type { ToolSet } from 'ai';

import { approvalMapFor, resolveToolPolicy } from './approval.ts';
import { toMcpAppError } from './errors.ts';

/** A timed-out call carries its code, so classification never reads the text. */
class TimeoutError extends Error {
  readonly code = 'ETIMEDOUT';
  constructor(message: string) {
    super(message);
    this.name = 'TimeoutError';
  }
}
import type { McpConnectionManager, McpToolDefinition } from './connection.ts';
import { planExposure, type ExcludedEntry } from './exposure.ts';
import { toServerSlug, ToolNameRegistry, type ToolNameMapping } from './naming.ts';
import type { RateLimiter } from './ratelimit.ts';

export type RejectedToolReason = 'duplicate' | 'missing-definition';

export interface RejectedTool {
  serverId: string;
  originalName: string;
  reason: RejectedToolReason;
}

export interface ExternalToolBuildResult {
  tools: ToolSet;
  mapping: Map<string, ToolNameMapping>;
  approval: Record<string, 'user-approval' | undefined>;
  excluded: ExcludedEntry[];
  rejected: RejectedTool[];
}

export interface BuildExternalToolsOptions {
  servers: readonly McpServerConfig[];
  manager: McpConnectionManager;
  /**
   * Builds the limiter for one server. Called once per server per build, so a
   * server's `requestsPerMinute` is honored instead of a global 40/min.
   */
  rateLimiterFor: (server: McpServerConfig) => RateLimiter;
  /** Overridable for tests. Defaults to the spec's 40-tool cap. */
  globalBudget?: number;
}

const EMPTY_INPUT_SCHEMA = {
  type: 'object',
  properties: {},
  additionalProperties: false,
} as const;

type ExecuteOptions = { toolCallId?: string; abortSignal?: AbortSignal; messages?: unknown[] };

/**
 * Turns exposed MCP tools into AI SDK tools.
 *
 * Everything a caller relies on lives here: namespacing, the per-run call
 * budget, the approval map and the `namespacedName -> (serverId, originalName)`
 * mapping used for persistence.
 *
 * Tool results are NOT fenced here. The caller applies `guardToolSet` to the
 * merged internal+external set so one policy covers every result.
 */
export async function buildExternalTools(
  options: BuildExternalToolsOptions,
): Promise<ExternalToolBuildResult> {
  const { servers, manager } = options;
  const plan = planExposure(servers, manager.getToolCatalog(), options.globalBudget);
  const byId = new Map(servers.map((server) => [server.id, server]));

  const registry = new ToolNameRegistry();
  const rejected: RejectedTool[] = [];
  const tools: ToolSet = {};
  const names: Array<{ name: string; serverId: string; originalName: string }> = [];

  // Fetch one tool set per server, not per tool: `tools()` is a protocol call.
  const toolSets = new Map<string, ToolSet>();
  for (const serverId of new Set(plan.entries.map((entry) => entry.serverId))) {
    const toolSet = await manager.getToolSet(serverId);
    if (toolSet !== undefined) toolSets.set(serverId, toolSet);
  }

  // One budget counter and one limiter per server, reset for every build.
  const callsUsed = new Map<string, number>();
  const limiters = new Map<string, RateLimiter>();

  for (const entry of plan.entries) {
    const server = byId.get(entry.serverId);
    if (server === undefined) continue;

    const definition: McpToolDefinition | undefined = manager.getToolDefinition(
      server.id,
      entry.originalName,
    );
    const source = toolSets.get(server.id)?.[entry.originalName];

    if (definition === undefined || source === undefined) {
      rejected.push({
        serverId: server.id,
        originalName: entry.originalName,
        reason: 'missing-definition',
      });
      continue;
    }

    const name = registry.register(toServerSlug(server.id), entry.originalName, server.id);
    if (name === undefined) {
      rejected.push({
        serverId: server.id,
        originalName: entry.originalName,
        reason: 'duplicate',
      });
      continue;
    }

    names.push({ name, serverId: server.id, originalName: entry.originalName });

    const maxCalls = server.maxCallsPerRun;
    const inputSchema = definition.inputSchema ?? EMPTY_INPUT_SCHEMA;

    const execute = async (
      input: unknown,
      executeOptions: ExecuteOptions = {},
    ): Promise<unknown> => {
      const used = (callsUsed.get(server.id) ?? 0) + 1;
      callsUsed.set(server.id, used);
      if (used > maxCalls) {
        throw new AppError(
          'MCP_RATE_LIMITED',
          `Tool call budget of ${maxCalls} exhausted for MCP server "${server.name}"`,
          { retryable: false, context: { serverId: server.id, maxCallsPerRun: maxCalls } },
        );
      }

      let limiter = limiters.get(server.id);
      if (limiter === undefined) {
        limiter = options.rateLimiterFor(server);
        limiters.set(server.id, limiter);
      }
      await limiter.acquire(server.id);

      // `toolTimeoutMs` bounds ONE call (spec §5.3). On timeout we abort the
      // underlying request through a derived signal: rejecting the race alone
      // would leave a paid call running after the run already reported a
      // failure, burning quota and a socket.
      const timeoutMs = server.toolTimeoutMs;
      const controller = timeoutMs > 0 ? new AbortController() : undefined;
      const forwardAbort = (): void => controller?.abort();
      const outerSignal = executeOptions.abortSignal;
      outerSignal?.addEventListener('abort', forwardAbort, { once: true });

      const run = (): Promise<unknown> =>
        Promise.resolve(
          source.execute?.(
            input as never,
            {
              ...executeOptions,
              ...(controller === undefined ? {} : { abortSignal: controller.signal }),
            } as never,
          ),
        );

      try {
        if (timeoutMs <= 0) {
          return await run();
        }

        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            controller?.abort();
            reject(new TimeoutError(`tool call timed out after ${timeoutMs}ms`));
          }, timeoutMs);
          timer.unref?.();
        });
        try {
          return await Promise.race([run(), timeout]);
        } finally {
          if (timer !== undefined) clearTimeout(timer);
        }
      } catch (error) {
        throw toMcpAppError(error, { serverId: server.id, tool: entry.originalName });
      } finally {
        outerSignal?.removeEventListener('abort', forwardAbort);
      }
    };

    tools[name] = aiTool({
      description: definition.description ?? entry.originalName,
      inputSchema: jsonSchema(inputSchema as never),
      execute,
    });
  }

  return {
    tools,
    mapping: registry.mapping,
    approval: approvalMapFor(servers, names),
    excluded: plan.excluded,
    rejected,
  };
}

/** Exposed for callers that only need one server's effective policy. */
export function policyFor(server: McpServerConfig, toolName: string) {
  return resolveToolPolicy(server, toolName);
}
