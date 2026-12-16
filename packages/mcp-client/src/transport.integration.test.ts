import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { McpServerConfig } from '@openscout/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { buildExternalTools } from './catalog.ts';
import { McpConnectionManager } from './connection.ts';
import { RateLimiter } from './ratelimit.ts';
import { createHandleFromMcpClient } from './transport.ts';

/**
 * Exercises a real MCP client/server pair over linked in-memory transports:
 * no sockets, no network.
 */
async function createFixture() {
  const server = new McpServer({ name: 'fixture', version: '1.0.0' });

  server.registerTool(
    'get_asin_detail',
    {
      description: 'Return a fake ASIN detail',
      inputSchema: { asin: z.string() },
      annotations: { readOnlyHint: true },
    },
    async ({ asin }) => ({
      content: [{ type: 'text', text: `detail:${asin}` }],
    }),
  );

  server.registerTool(
    'delete_data',
    {
      description: 'Pretend to delete data',
      inputSchema: {},
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async () => ({ content: [{ type: 'text', text: 'deleted' }] }),
  );

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);

  const client = new Client({ name: 'test-client', version: '1.0.0' });
  await client.connect(clientTransport);

  return { client, server };
}

function fixtureConfig(overrides: Partial<McpServerConfig> = {}): McpServerConfig {
  return {
    id: 'fixture',
    name: 'Fixture',
    enabled: true,
    transport: 'http',
    url: 'https://fixture.invalid/mcp',
    headers: {},
    secretHeaders: [],
    toolAllowlist: [],
    toolDenylist: [],
    toolPolicies: {},
    approvalMode: 'manual',
    maxExposedTools: 5,
    connectTimeoutMs: 2000,
    toolTimeoutMs: 2000,
    maxCallsPerRun: 5,
    requestsPerMinute: 0,
    ...overrides,
  };
}

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

describe('MCP integration over InMemoryTransport', () => {
  it('lists and calls tools through the connection manager and catalog', async () => {
    const { client } = await createFixture();
    closers.push(() => client.close());

    const manager = new McpConnectionManager({
      createClient: async () => createHandleFromMcpClient(client),
    });
    const config = fixtureConfig();

    await manager.connectAll([config], {});
    expect(manager.getStatus('fixture')).toBe('connected');
    expect(manager.getToolCatalog()).toEqual([
      { serverId: 'fixture', toolNames: ['get_asin_detail', 'delete_data'] },
    ]);

    const built = await buildExternalTools({
      servers: [config],
      manager,
      rateLimiterFor: () => new RateLimiter({ requestsPerMinute: 0 }),
    });

    expect(Object.keys(built.tools).sort()).toEqual([
      'mcp__fixture__delete_data',
      'mcp__fixture__get_asin_detail',
    ]);
    expect(built.mapping.get('mcp__fixture__delete_data')).toEqual({
      serverId: 'fixture',
      originalName: 'delete_data',
    });

    // Manual mode asks for every tool; the destructive one is never auto.
    expect(built.approval['mcp__fixture__get_asin_detail']).toBe('user-approval');
    expect(built.approval['mcp__fixture__delete_data']).toBe('user-approval');

    const output = await built.tools['mcp__fixture__get_asin_detail']?.execute?.({ asin: 'B000' }, {
      toolCallId: 't1',
      messages: [],
    } as never);
    expect(JSON.stringify(output)).toContain('detail:B000');
  });

  it('runs read-only tools without approval in read-only-auto mode', async () => {
    const { client } = await createFixture();
    closers.push(() => client.close());

    const manager = new McpConnectionManager({
      createClient: async () => createHandleFromMcpClient(client),
    });
    const config = fixtureConfig({ approvalMode: 'read-only-auto' });

    await manager.connectAll([config], {});

    const built = await buildExternalTools({
      servers: [config],
      manager,
      rateLimiterFor: () => new RateLimiter({ requestsPerMinute: 0 }),
    });

    expect(built.approval['mcp__fixture__get_asin_detail']).toBeUndefined();
    expect(built.approval['mcp__fixture__delete_data']).toBe('user-approval');
  });
});
