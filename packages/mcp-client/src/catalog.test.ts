import type { McpServerConfig } from '@openscout/contracts';
import { tool } from 'ai';
import type { ToolSet } from 'ai';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { buildExternalTools } from './catalog.ts';
import type { McpClientHandle } from './connection.ts';
import { McpConnectionManager } from './connection.ts';
import { RateLimiter } from './ratelimit.ts';

function server(overrides: Partial<McpServerConfig> = {}): McpServerConfig {
  return {
    id: 'ss',
    name: 'SellerSprite',
    enabled: true,
    transport: 'http',
    url: 'https://mcp.sellersprite.com/mcp',
    headers: {},
    secretHeaders: [],
    toolAllowlist: [],
    toolDenylist: [],
    toolPolicies: {},
    approvalMode: 'manual',
    maxExposedTools: 2,
    connectTimeoutMs: 5000,
    toolTimeoutMs: 30000,
    maxCallsPerRun: 2,
    requestsPerMinute: 0,
    ...overrides,
  };
}

/** A fake handle whose `tools()` returns real AI SDK tools. */
function handle(
  names: string[],
  onCall: (name: string) => void = () => undefined,
): McpClientHandle {
  const toolSet: ToolSet = Object.fromEntries(
    names.map((name) => [
      name,
      tool({
        description: `${name} description`,
        inputSchema: z.object({}),
        execute: async () => {
          onCall(name);
          return { content: [{ type: 'text', text: 'ok' }] };
        },
      }),
    ]),
  );

  return {
    listTools: async () => ({
      tools: names.map((name) => ({
        name,
        description: `${name} description`,
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      })),
    }),
    tools: async () => toolSet,
    callTool: vi.fn(async () => ({ content: [{ type: 'text', text: 'ok' }] })),
    close: async () => undefined,
  };
}

async function connected(
  names: string[],
  overrides: Partial<McpServerConfig> = {},
  onCall?: (name: string) => void,
) {
  const manager = new McpConnectionManager({
    createClient: async () => handle(names, onCall),
  });
  const config = server(overrides);
  await manager.connectAll([config], {});
  return { manager, config };
}

function options(manager: McpConnectionManager, config: McpServerConfig, globalBudget?: number) {
  return {
    servers: [config],
    manager,
    rateLimiterFor: () => new RateLimiter({ requestsPerMinute: 0 }),
    ...(globalBudget === undefined ? {} : { globalBudget }),
  };
}

const EXECUTE_OPTIONS = { toolCallId: 't', messages: [] } as never;

describe('buildExternalTools', () => {
  it('namespaces tools and keeps the original-name mapping', async () => {
    const { manager, config } = await connected(['asin_detail', 'keyword_list'], {
      maxExposedTools: 5,
    });

    const result = await buildExternalTools(options(manager, config));

    expect(Object.keys(result.tools).sort()).toEqual([
      'mcp__ss__asin_detail',
      'mcp__ss__keyword_list',
    ]);
    expect(result.mapping.get('mcp__ss__asin_detail')).toEqual({
      serverId: 'ss',
      originalName: 'asin_detail',
    });
  });

  it('fetches the tool set once per server, not per tool', async () => {
    const toolsSpy = vi.fn(async () => handle(['get_a', 'get_b', 'get_c']).tools());
    const base = handle(['get_a', 'get_b', 'get_c']);
    const manager = new McpConnectionManager({
      createClient: async () => ({ ...base, tools: toolsSpy }),
    });
    const config = server({ maxExposedTools: 5 });
    await manager.connectAll([config], {});

    await buildExternalTools(options(manager, config));

    expect(toolsSpy).toHaveBeenCalledTimes(1);
  });

  it('exposes only the planned subset and reports the rest as excluded', async () => {
    const { manager, config } = await connected(['asin_detail', 'keyword_list', 'zzz_unknown'], {
      maxExposedTools: 2,
    });

    const result = await buildExternalTools(options(manager, config));

    expect(Object.keys(result.tools)).toHaveLength(2);
    expect(result.excluded).toContainEqual(
      expect.objectContaining({ originalName: 'zzz_unknown', reason: 'budget' }),
    );
  });

  it('reports denylisted tools with the denylist reason', async () => {
    const { manager, config } = await connected(['asin_detail', 'delete_all'], {
      maxExposedTools: 5,
      toolDenylist: ['delete_all'],
    });

    const result = await buildExternalTools(options(manager, config));

    expect(Object.keys(result.tools)).toEqual(['mcp__ss__asin_detail']);
    expect(result.excluded).toContainEqual(
      expect.objectContaining({ originalName: 'delete_all', reason: 'denylist' }),
    );
  });

  it('enforces the per-run call budget', async () => {
    const { manager, config } = await connected(['asin_detail'], { maxCallsPerRun: 2 });

    const result = await buildExternalTools(options(manager, config));
    const execute = result.tools['mcp__ss__asin_detail']?.execute;
    if (execute === undefined) throw new Error('tool missing');

    await expect(execute({}, EXECUTE_OPTIONS)).resolves.toBeDefined();
    await expect(execute({}, EXECUTE_OPTIONS)).resolves.toBeDefined();
    await expect(execute({}, EXECUTE_OPTIONS)).rejects.toThrow('budget');
    await expect(execute({}, EXECUTE_OPTIONS)).rejects.toMatchObject({ code: 'MCP_RATE_LIMITED' });
  });

  it('resets the budget counter on each build', async () => {
    const { manager, config } = await connected(['asin_detail'], { maxCallsPerRun: 1 });

    const first = await buildExternalTools(options(manager, config));
    await first.tools['mcp__ss__asin_detail']?.execute?.({}, EXECUTE_OPTIONS);

    const second = await buildExternalTools(options(manager, config));
    await expect(
      second.tools['mcp__ss__asin_detail']?.execute?.({}, EXECUTE_OPTIONS),
    ).resolves.toBeDefined();
  });

  it('acquires the rate limiter before calling the underlying tool', async () => {
    const calls: string[] = [];
    const { manager, config } = await connected(['asin_detail'], { maxCallsPerRun: 5 }, (name) => {
      calls.push(name);
    });
    const result = await buildExternalTools({
      servers: [config],
      manager,
      rateLimiterFor: () => new RateLimiter({ requestsPerMinute: 1 }),
    });
    const execute = result.tools['mcp__ss__asin_detail']?.execute;
    if (execute === undefined) throw new Error('tool missing');

    await execute({}, EXECUTE_OPTIONS);
    // Second call is blocked by the rate limiter before the tool runs.
    await expect(execute({}, EXECUTE_OPTIONS)).rejects.toMatchObject({
      code: 'MCP_RATE_LIMITED',
    });
    expect(calls).toEqual(['asin_detail']);
  });

  it('marks mutating tools as approval-required in manual mode', async () => {
    const { manager, config } = await connected(['delete_all'], { maxExposedTools: 5 });

    const result = await buildExternalTools(options(manager, config));

    expect(result.approval['mcp__ss__delete_all']).toBe('user-approval');
  });

  it('leaves read-only tools unset in read-only-auto mode', async () => {
    const { manager, config } = await connected(['get_asin_detail'], {
      maxExposedTools: 5,
      approvalMode: 'read-only-auto',
    });

    const result = await buildExternalTools(options(manager, config));

    expect(result.approval['mcp__ss__get_asin_detail']).toBeUndefined();
  });

  it('records missing definitions instead of throwing', async () => {
    const manager = new McpConnectionManager({
      createClient: async () => {
        const base = handle(['asin_detail']);
        return {
          ...base,
          // Tool is listed but absent from the materialized tool set.
          tools: async () => ({}),
        };
      },
    });
    const config = server({ maxExposedTools: 5 });
    await manager.connectAll([config], {});

    const result = await buildExternalTools(options(manager, config));

    expect(Object.keys(result.tools)).toEqual([]);
    expect(result.rejected).toEqual([
      { serverId: 'ss', originalName: 'asin_detail', reason: 'missing-definition' },
    ]);
  });

  it('keeps two long names distinct rather than overwriting one', async () => {
    const shared = 'y'.repeat(200);
    const { manager, config } = await connected([`${shared}_alpha`, `${shared}_beta`], {
      maxExposedTools: 5,
    });

    const result = await buildExternalTools(options(manager, config));

    expect(Object.keys(result.tools)).toHaveLength(2);
    expect(result.rejected).toEqual([]);
  });

  it('reports a duplicate namespaced name', async () => {
    // A tool literally named with illegal characters that sanitize to the same
    // segment as another, so the second registration collides.
    const { manager, config } = await connected(['get a', 'get_a'], { maxExposedTools: 5 });

    const result = await buildExternalTools(options(manager, config));

    expect(Object.keys(result.tools)).toEqual(['mcp__ss__get_a']);
    expect(result.rejected).toContainEqual(
      expect.objectContaining({ originalName: 'get_a', reason: 'duplicate' }),
    );
  });

  it('respects the global budget across servers', async () => {
    const manager = new McpConnectionManager({
      createClient: async (input) =>
        handle(input.config.id === 'a' ? ['get_a1', 'get_a2'] : ['get_b1', 'get_b2']),
    });
    const servers = [
      server({ id: 'a', maxExposedTools: 5 }),
      server({ id: 'b', maxExposedTools: 5 }),
    ];
    await manager.connectAll(servers, {});

    const result = await buildExternalTools({
      servers,
      manager,
      rateLimiterFor: () => new RateLimiter({ requestsPerMinute: 0 }),
      globalBudget: 3,
    });

    expect(Object.keys(result.tools)).toHaveLength(3);
    expect(result.excluded.filter((entry) => entry.reason === 'budget')).toHaveLength(1);
  });
  it('bounds a single tool call with the server toolTimeoutMs', async () => {
    const manager = new McpConnectionManager({
      createClient: async () =>
        ({
          listTools: async () => ({
            tools: [
              {
                name: 'slow_tool',
                description: 'slow',
                inputSchema: { type: 'object', properties: {}, additionalProperties: false },
              },
            ],
          }),
          tools: async () => ({
            slow_tool: tool({
              description: 'slow',
              inputSchema: z.object({}),
              execute: async () => new Promise((resolve) => setTimeout(resolve, 5_000)),
            }),
          }),
          callTool: vi.fn(),
          close: async () => undefined,
        }) as McpClientHandle,
    });
    const config = server({ maxExposedTools: 1, toolTimeoutMs: 10 });
    await manager.connectAll([config], {});

    const result = await buildExternalTools({
      servers: [config],
      manager,
      rateLimiterFor: () => new RateLimiter({ requestsPerMinute: 0 }),
    });
    const execute = result.tools['mcp__ss__slow_tool']?.execute;
    if (execute === undefined) throw new Error('tool missing');

    await expect(execute({}, EXECUTE_OPTIONS)).rejects.toMatchObject({ code: 'MCP_TIMEOUT' });
  });
  it('aborts the underlying call when toolTimeoutMs elapses', async () => {
    let aborted = false;
    const manager = new McpConnectionManager({
      createClient: async () =>
        ({
          listTools: async () => ({
            tools: [
              {
                name: 'slow_tool',
                description: 'slow',
                inputSchema: { type: 'object', properties: {}, additionalProperties: false },
              },
            ],
          }),
          tools: async () => ({
            slow_tool: tool({
              description: 'slow',
              inputSchema: z.object({}),
              execute: async (_input: unknown, options: { abortSignal?: AbortSignal }) => {
                options.abortSignal?.addEventListener('abort', () => {
                  aborted = true;
                });
                return new Promise((resolve) => setTimeout(resolve, 5_000));
              },
            }),
          }),
          callTool: vi.fn(),
          close: async () => undefined,
        }) as McpClientHandle,
    });
    const config = server({ maxExposedTools: 1, toolTimeoutMs: 10 });
    await manager.connectAll([config], {});

    const result = await buildExternalTools({
      servers: [config],
      manager,
      rateLimiterFor: () => new RateLimiter({ requestsPerMinute: 0 }),
    });
    const execute = result.tools['mcp__ss__slow_tool']?.execute;
    if (execute === undefined) throw new Error('tool missing');

    await expect(execute({}, EXECUTE_OPTIONS)).rejects.toMatchObject({ code: 'MCP_TIMEOUT' });
    // The participant is signalled, so the paid request does not outlive the run.
    expect(aborted).toBe(true);
  });
});
