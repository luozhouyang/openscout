import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { AppError } from '@product-scout/shared';
import { z } from 'zod';

import { registerResources } from './resources.ts';
import type { McpServices } from './services.ts';
import type { McpToolDefinition } from './tool-registry.ts';
import { createToolRegistry, type ToolRegistry } from './tools/index.ts';
import type { ToolsetName } from './toolset.ts';

export const MCP_SERVER_NAME = 'product-intelligence-research';
export const MCP_SERVER_VERSION = '0.1.0';

export interface ResearchMcpServerOptions {
  services: McpServices;
  name?: string;
  version?: string;
  /** Which tool-surface budget to advertise; defaults to the full 37-tool set. */
  toolset?: ToolsetName;
}

export interface ResearchMcpServer {
  readonly server: McpServer;
  readonly registry: ToolRegistry;
  /** Connects the server to stdio by default, or to an injected transport in tests. */
  start(transport?: Transport): Promise<void>;
  close(): Promise<void>;
}

function toolResult(result: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(result) }],
    structuredContent: result as Record<string, unknown>,
  };
}

/** MCP error result without a stack, cause, request body or credential. */
function toolError(error: unknown) {
  const message =
    error instanceof AppError
      ? `${error.code}: ${error.message}`
      : error instanceof Error
        ? error.message
        : 'tool call failed';
  return {
    isError: true,
    content: [{ type: 'text' as const, text: message }],
  };
}

function mcpInputSchema(definition: McpToolDefinition): z.ZodType {
  if (!definition.mutates) {
    return definition.input;
  }
  if (!(definition.input instanceof z.ZodObject)) {
    throw new Error(`mutating tool "${definition.name}" must use an object input schema`);
  }
  return definition.input.extend({
    confirmed: z.boolean().optional().describe('Set true to confirm this state-changing action.'),
  });
}

/**
 * Builds the stdio-capable MCP server.
 *
 * Tools come from the same `ToolRegistry` used by the in-process client, so the
 * external MCP surface and the embedded agent cannot drift. Mutating tools
 * advertise an extra `confirmed` argument; the registry still enforces it.
 */
export function createResearchMcpServer(options: ResearchMcpServerOptions): ResearchMcpServer {
  const registry = createToolRegistry(
    options.services,
    options.toolset === undefined ? {} : { toolset: options.toolset },
  );
  const server = new McpServer({
    name: options.name ?? MCP_SERVER_NAME,
    version: options.version ?? MCP_SERVER_VERSION,
  });

  for (const definition of registry.definitions) {
    server.registerTool(
      definition.name,
      {
        description: definition.description,
        inputSchema: mcpInputSchema(definition) as z.ZodObject,
        outputSchema: definition.output,
        annotations: {
          readOnlyHint: !definition.mutates,
          destructiveHint: definition.mutates,
        },
      },
      async (input: unknown) => {
        try {
          const record =
            input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {};
          const { confirmed, ...argumentsWithoutConfirmation } = record;
          const result = await registry.call(
            definition.name,
            argumentsWithoutConfirmation,
            definition.mutates ? { confirmed: confirmed === true } : {},
          );
          return toolResult(result);
        } catch (error) {
          return toolError(error);
        }
      },
    );
  }

  registerResources(server, options.services);

  return {
    server,
    registry,
    async start(transport?: Transport): Promise<void> {
      await server.connect(transport ?? new StdioServerTransport());
    },
    async close(): Promise<void> {
      await server.close();
    },
  };
}

/** Connects the research server to stdio (used by `--mcp-server` style entrypoints). */
export async function startStdioServer(
  options: ResearchMcpServerOptions,
): Promise<ResearchMcpServer> {
  const researchServer = createResearchMcpServer(options);
  await researchServer.start();
  return researchServer;
}
