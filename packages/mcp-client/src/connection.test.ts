import type { McpServerConfig } from '@openscout/contracts';
import type { ToolSet } from 'ai';
import { describe, expect, it, vi } from 'vitest';

import { McpConnectionManager, type McpClientFactory, type McpClientHandle } from './connection.ts';
import { secretKeyFor } from './secrets.ts';

function server(overrides: Partial<McpServerConfig> = {}): McpServerConfig {
  return {
    id: 'ss',
    name: 'SellerSprite',
    enabled: true,
    transport: 'http',
    url: 'https://mcp.sellersprite.com/mcp',
    headers: {},
    secretHeaders: ['secret-key'],
    toolAllowlist: [],
    toolDenylist: [],
    toolPolicies: {},
    approvalMode: 'manual',
    maxExposedTools: 20,
    connectTimeoutMs: 5000,
    toolTimeoutMs: 30000,
    maxCallsPerRun: 20,
    requestsPerMinute: 40,
    ...overrides,
  };
}

function handle(
  tools: Array<{ name: string; description?: string; readOnlyHint?: boolean }>,
  on: { close?: () => void } = {},
): McpClientHandle {
  return {
    listTools: vi.fn(async () => ({
      tools: tools.map((tool) => ({
        name: tool.name,
        description: tool.description ?? `${tool.name} description`,
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        ...(tool.readOnlyHint === undefined
          ? {}
          : { annotations: { readOnlyHint: tool.readOnlyHint } }),
      })),
    })),
    tools: vi.fn(async () => ({}) as unknown as ToolSet),
    callTool: vi.fn(async () => ({ content: [] })),
    close: async () => {
      on.close?.();
    },
  };
}

const SECRETS = { ss: { 'secret-key': 'super-secret-value' } };

describe('McpConnectionManager', () => {
  it('connects enabled servers in parallel and reports their tools', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const factory: McpClientFactory = vi.fn(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 10));
      inFlight -= 1;
      return handle([{ name: 'asin_detail' }, { name: 'delete_all' }]);
    });
    const manager = new McpConnectionManager({ createClient: factory });

    await manager.connectAll([server({ id: 'a' }), server({ id: 'b' }), server({ id: 'c' })], {
      a: { 'secret-key': 'a-value' },
      b: { 'secret-key': 'b-value' },
      c: { 'secret-key': 'c-value' },
    });

    expect(factory).toHaveBeenCalledTimes(3);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(
      manager
        .getToolCatalog()
        .map((entry) => entry.serverId)
        .sort(),
    ).toEqual(['a', 'b', 'c']);
    expect(manager.getStatus('a')).toBe('connected');
  });

  it('passes resolved secret headers to the factory and never exposes them', async () => {
    const factory = vi.fn<McpClientFactory>(async () => handle([]));
    const manager = new McpConnectionManager({ createClient: factory });

    await manager.connectAll([server()], SECRETS);

    const call = factory.mock.calls[0]?.[0];
    expect(call?.headers['secret-key']).toBe('super-secret-value');
    expect(JSON.stringify(manager.getStatuses())).not.toContain('super-secret-value');
    expect(manager.getStatuses()).toEqual([{ serverId: 'ss', status: 'connected', toolCount: 0 }]);
  });

  it('accepts the stable secret-store key as well as the plain header name', async () => {
    const factory = vi.fn<McpClientFactory>(async () => handle([]));
    const manager = new McpConnectionManager({ createClient: factory });

    await manager.connectAll([server()], {
      ss: { [secretKeyFor('ss', 'secret-key')]: 'super-secret-value' },
    });

    expect(factory).toHaveBeenCalledTimes(1);
    expect(manager.getStatus('ss')).toBe('connected');
    expect(factory.mock.calls[0]?.[0].headers['secret-key']).toBe('super-secret-value');
  });

  it('rejects a missing credential without calling the factory', async () => {
    const factory = vi.fn<McpClientFactory>(async () => handle([]));
    const manager = new McpConnectionManager({ createClient: factory });

    await manager.connectAll([server()], {});

    expect(factory).not.toHaveBeenCalled();
    expect(manager.getStatus('ss')).toBe('error');
    expect(manager.getLastError('ss')).toContain('credential');
  });

  it('isolates a failing server without rejecting the whole run', async () => {
    const factory: McpClientFactory = vi.fn(async (input) => {
      if (input.config.id === 'broken') throw new Error('boom');
      return handle([{ name: 'asin_detail' }]);
    });
    const manager = new McpConnectionManager({ createClient: factory });

    await expect(
      manager.connectAll([server({ id: 'good' }), server({ id: 'broken' })], {
        good: { 'secret-key': 'good-value' },
        broken: { 'secret-key': 'broken-value' },
      }),
    ).resolves.toBeUndefined();

    expect(manager.getStatus('good')).toBe('connected');
    expect(manager.getStatus('broken')).toBe('error');
    expect(manager.getToolCatalog()).toEqual([{ serverId: 'good', toolNames: ['asin_detail'] }]);
  });

  it('bounds a slow connect by connectTimeoutMs', async () => {
    const factory: McpClientFactory = () =>
      new Promise((_, reject) => {
        setTimeout(() => reject(new Error('too late')), 10_000);
      });
    const manager = new McpConnectionManager({ createClient: factory });

    const started = Date.now();
    await manager.connectAll([server({ connectTimeoutMs: 20 })], SECRETS);

    expect(Date.now() - started).toBeLessThan(2000);
    expect(manager.getStatus('ss')).toBe('error');
  });

  it('caches a failure and does not retry within failureTtlMs', async () => {
    const factory = vi.fn<McpClientFactory>(async () => {
      throw new Error('boom');
    });
    const manager = new McpConnectionManager({ createClient: factory, now: () => 1000 });

    await manager.connectAll([server()], SECRETS);
    await manager.connectAll([server()], SECRETS);

    expect(factory).toHaveBeenCalledTimes(1);
  });

  it('retries after the failure cache expires', async () => {
    let now = 1000;
    const factory = vi.fn<McpClientFactory>(async () => {
      throw new Error('boom');
    });
    const manager = new McpConnectionManager({ createClient: factory, now: () => now });

    await manager.connectAll([server()], SECRETS);
    now = 1000 + 61_000;
    await manager.connectAll([server()], SECRETS);

    expect(factory).toHaveBeenCalledTimes(2);
  });

  it('skips a healthy connection within ttlMs', async () => {
    const factory = vi.fn<McpClientFactory>(async () => handle([{ name: 'asin_detail' }]));
    const manager = new McpConnectionManager({ createClient: factory, now: () => 1000 });

    await manager.connectAll([server()], SECRETS);
    await manager.connectAll([server()], SECRETS);

    expect(factory).toHaveBeenCalledTimes(1);
  });

  it('reconnects after ttlMs elapses', async () => {
    let now = 1000;
    const factory = vi.fn<McpClientFactory>(async () => handle([{ name: 'asin_detail' }]));
    const manager = new McpConnectionManager({ createClient: factory, now: () => now });

    await manager.connectAll([server()], SECRETS);
    now = 1000 + 11 * 60_000;
    await manager.connectAll([server()], SECRETS);

    expect(factory).toHaveBeenCalledTimes(2);
  });

  it('invalidate forces a reconnect and closes the client', async () => {
    const close = vi.fn();
    const created = handle([{ name: 'asin_detail' }], { close });
    const factory = vi.fn<McpClientFactory>(async () => created);
    const manager = new McpConnectionManager({ createClient: factory });

    await manager.connectAll([server()], SECRETS);
    manager.invalidate('ss');

    expect(close).toHaveBeenCalledTimes(1);
    expect(manager.getStatus('ss')).toBe('unknown');

    await manager.connectAll([server()], SECRETS);
    expect(factory).toHaveBeenCalledTimes(2);
  });

  it('dedupes concurrent connectAll calls for the same server', async () => {
    const factory = vi.fn<McpClientFactory>(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return handle([{ name: 'asin_detail' }]);
    });
    const manager = new McpConnectionManager({ createClient: factory });

    await Promise.all([
      manager.connectAll([server()], SECRETS),
      manager.connectAll([server()], SECRETS),
    ]);

    expect(factory).toHaveBeenCalledTimes(1);
  });

  it('skips disabled servers entirely', async () => {
    const factory = vi.fn<McpClientFactory>(async () => handle([]));
    const manager = new McpConnectionManager({ createClient: factory });

    await manager.connectAll([server({ enabled: false })], SECRETS);

    expect(factory).not.toHaveBeenCalled();
    expect(manager.getStatus('ss')).toBe('unknown');
  });

  it('exposes a one-off test() result with latency and tool names', async () => {
    const factory = vi.fn<McpClientFactory>(async () =>
      handle([{ name: 'asin_detail' }, { name: 'keyword_list' }]),
    );
    const manager = new McpConnectionManager({ createClient: factory, now: () => 500 });

    const result = await manager.test(server(), SECRETS);

    expect(result.ok).toBe(true);
    expect(result.toolCount).toBe(2);
    expect(result.tools).toEqual(['asin_detail', 'keyword_list']);
    expect(result.error).toBeUndefined();
  });

  it('test() reports a missing credential without calling the factory', async () => {
    const factory = vi.fn<McpClientFactory>(async () => handle([]));
    const manager = new McpConnectionManager({ createClient: factory });

    const result = await manager.test(server(), {});

    expect(result.ok).toBe(false);
    expect(result.error).toContain('credential');
    expect(factory).not.toHaveBeenCalled();
  });

  it('redacts secret values that leak into an error message', async () => {
    const factory: McpClientFactory = async () => {
      throw new Error('auth failed for super-secret-value');
    };
    const manager = new McpConnectionManager({ createClient: factory });

    await manager.connectAll([server()], SECRETS);

    expect(manager.getLastError('ss')).not.toContain('super-secret-value');
    expect(manager.getLastError('ss')).toContain('[REDACTED]');
  });

  it('closes every client on closeAll and clears caches', async () => {
    const firstClose = vi.fn();
    const secondClose = vi.fn();
    const first = handle([{ name: 'a' }], { close: firstClose });
    const second = handle([{ name: 'b' }], { close: secondClose });
    const manager = new McpConnectionManager({
      createClient: async (input) => (input.config.id === 'a' ? first : second),
    });

    await manager.connectAll([server({ id: 'a' }), server({ id: 'b' })], {
      a: { 'secret-key': 'a-value' },
      b: { 'secret-key': 'b-value' },
    });
    await manager.closeAll();

    expect(firstClose).toHaveBeenCalledTimes(1);
    expect(secondClose).toHaveBeenCalledTimes(1);
    expect(manager.getStatuses()).toEqual([]);
    expect(manager.getToolCatalog()).toEqual([]);
  });

  it('returns tool definitions for the catalog merge', async () => {
    const factory: McpClientFactory = async () => handle([{ name: 'asin_detail' }]);
    const manager = new McpConnectionManager({ createClient: factory });

    await manager.connectAll([server()], SECRETS);

    expect(manager.getToolDefinition('ss', 'asin_detail')).toMatchObject({
      name: 'asin_detail',
      description: 'asin_detail description',
    });
    expect(manager.getToolDefinition('ss', 'missing')).toBeUndefined();
  });
});
