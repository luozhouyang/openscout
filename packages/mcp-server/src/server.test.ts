import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';

import { createResearchMcpServer, type ResearchMcpServer } from './server.ts';
import { EXPECTED_TOOL_NAMES, createFakeServices, testTask } from './testing.ts';

function textOf(content: { text?: string; blob?: string } | undefined): string {
  return content !== undefined && 'text' in content ? (content.text ?? '') : '';
}

async function connect(): Promise<{
  client: Client;
  researchServer: ResearchMcpServer;
  close: () => Promise<void>;
}> {
  const researchServer = createResearchMcpServer({ services: createFakeServices() });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await researchServer.start(serverTransport);
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  await client.connect(clientTransport);
  return {
    client,
    researchServer,
    close: async () => {
      await client.close();
      await researchServer.close();
    },
  };
}

describe('research MCP server', () => {
  let cleanup: (() => Promise<void>) | undefined;

  afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
  });

  it('lists all 42 tools over an MCP transport', async () => {
    const connection = await connect();
    cleanup = connection.close;

    const result = await connection.client.listTools();
    const names = result.tools.map((tool) => tool.name).sort();
    expect(names).toEqual([...EXPECTED_TOOL_NAMES].sort());
  });

  it('calls a read-only tool and returns structured content', async () => {
    const connection = await connect();
    cleanup = connection.close;

    const result = await connection.client.callTool({
      name: 'search_marketplace_products',
      arguments: { query: 'wall art' },
    });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ status: 'ok' });
  });

  it('rejects an unconfirmed mutating tool over MCP', async () => {
    const connection = await connect();
    cleanup = connection.close;

    const denied = await connection.client.callTool({
      name: 'create_research_task',
      arguments: { goal: 'find wall art', platforms: ['etsy'] },
    });
    expect(denied.isError).toBe(true);

    const confirmed = await connection.client.callTool({
      name: 'create_research_task',
      arguments: { goal: 'find wall art', platforms: ['etsy'], confirmed: true },
    });
    expect(confirmed.isError).toBeFalsy();
    expect(confirmed.structuredContent).toMatchObject({ status: 'ok' });
  });

  it('reads the research task resource', async () => {
    const connection = await connect();
    cleanup = connection.close;

    const result = await connection.client.readResource({ uri: 'research://tasks/rt-1' });
    const content = result.contents[0];
    expect(content?.mimeType).toBe('application/json');
    expect(JSON.parse(textOf(content) || '{}')).toMatchObject({
      task: { id: testTask.id },
    });
  });

  it('reads the opportunity and report resources', async () => {
    const connection = await connect();
    cleanup = connection.close;

    const opportunity = await connection.client.readResource({ uri: 'opportunity://op-1' });
    expect(JSON.parse(textOf(opportunity.contents[0]) || '{}')).toMatchObject({
      opportunity: { id: 'op-1' },
    });

    const report = await connection.client.readResource({ uri: 'report://rp-1' });
    expect(JSON.parse(textOf(report.contents[0]) || '{}')).toMatchObject({
      report: { id: 'rp-1' },
    });
  });
});
