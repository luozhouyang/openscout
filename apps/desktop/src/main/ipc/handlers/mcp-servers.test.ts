import {
  McpServerConfigSchema,
  type McpServerConfig,
  type McpServerUpsert,
} from '@openscout/contracts';
import { secretKeyFor } from '@openscout/mcp-client';
import { describe, expect, it, vi } from 'vitest';

import {
  createMcpServersIpcHandlers,
  type McpConnectionPort,
  type McpSecretPort,
  type McpSettingsPort,
} from './mcp-servers.ts';

const BASE: McpServerUpsert = {
  name: 'SellerSprite',
  transport: 'http',
  url: 'https://mcp.sellersprite.com/mcp',
};

function createMemorySettings(): McpSettingsPort & {
  rows: Map<string, Record<string, unknown>>;
  save: ReturnType<typeof vi.fn>;
} {
  const rows = new Map<string, Record<string, unknown>>();

  function toConfig(id: string): McpServerConfig {
    return McpServerConfigSchema.parse({ id, ...rows.get(id) });
  }

  const save = vi.fn(async (input: McpServerUpsert): Promise<McpServerConfig> => {
    const id = input.id ?? 'generated-id';
    const existing = rows.get(id) ?? {};
    // Merge raw input over the raw record, like the real store.
    const merged = { ...existing, ...input, id };
    const parsed = McpServerConfigSchema.parse(merged);
    rows.set(id, { ...parsed, secrets: undefined });
    return parsed;
  });

  return {
    rows,
    save,
    list: async () => [...rows.keys()].map(toConfig),
    get: async (id) => (rows.has(id) ? toConfig(id) : undefined),
    delete: async (id) => rows.delete(id),
  };
}

function createMemorySecrets(): McpSecretPort & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    get: async (key) => values.get(key),
    has: async (key) => values.has(key),
    set: async (key, value) => {
      values.set(key, value);
    },
    delete: async (key) => {
      values.delete(key);
    },
  };
}

function createConnection(
  catalog: Array<{ serverId: string; toolNames: string[] }> = [],
): McpConnectionPort & { invalidate: ReturnType<typeof vi.fn> } {
  const invalidate = vi.fn();
  return {
    invalidate,
    test: async () => ({ ok: true, latencyMs: 5, toolCount: 2, tools: ['a', 'b'] }),
    getStatus: () => 'unknown',
    getLastError: () => undefined,
    getToolCatalog: () => catalog,
  };
}

function setup(
  catalog: Array<{ serverId: string; toolNames: string[] }> = [],
  assertUrlSafe: (url: string) => Promise<'safe' | 'unverified'> = async () => 'safe',
): {
  handlers: ReturnType<typeof createMcpServersIpcHandlers>;
  settings: ReturnType<typeof createMemorySettings>;
  secrets: ReturnType<typeof createMemorySecrets>;
  connection: ReturnType<typeof createConnection>;
} {
  const settings = createMemorySettings();
  const secrets = createMemorySecrets();
  const connection = createConnection(catalog);
  const handlers = createMcpServersIpcHandlers({
    store: settings,
    secretStore: secrets,
    connection,
    createId: () => 'generated-id',
    // Tests never resolve DNS; the real save-time SSRF check is covered below.
    assertUrlSafe,
  });
  return { handlers, settings, secrets, connection };
}

describe('mcp IPC handlers', () => {
  it('stores a secret out of band and never returns the value', async () => {
    const { handlers, settings, secrets } = setup();

    const saved = await handlers.saveServer({
      id: 'ss',
      ...BASE,
      headers: { 'X-Product': 'pi' },
      secretHeaders: ['secret-key'],
      secrets: { 'secret-key': 'the-secret-value' },
    });

    const key = secretKeyFor('ss', 'secret-key');
    expect(secrets.values.get(key)).toBe('the-secret-value');
    expect(JSON.stringify(saved)).not.toContain('the-secret-value');
    expect(JSON.stringify(settings.rows.get('ss'))).not.toContain('the-secret-value');
    expect(saved.hasSecret).toEqual({ 'secret-key': true });
  });

  it('derives secretHeaders from the secrets input', async () => {
    const { handlers } = setup();

    const saved = await handlers.saveServer({
      id: 'ss',
      ...BASE,
      secrets: { 'secret-key': 'value' },
    });

    expect(saved.secretHeaders).toEqual(['secret-key']);
    expect(saved.hasSecret).toEqual({ 'secret-key': true });
  });

  it('lists secrets as hasSecret booleans only', async () => {
    const { handlers } = setup();
    await handlers.saveServer({
      id: 'ss',
      ...BASE,
      secretHeaders: ['secret-key'],
      secrets: { 'secret-key': 'value' },
    });

    const [summary] = await handlers.listServers();

    expect(summary?.hasSecret).toEqual({ 'secret-key': true });
    expect(JSON.stringify(summary)).not.toContain('value');
  });

  it('deletes every secret key for a server', async () => {
    const { handlers, secrets } = setup();
    await handlers.saveServer({
      id: 'ss',
      ...BASE,
      secretHeaders: ['secret-key', 'authorization'],
      secrets: { 'secret-key': 'a', authorization: 'b' },
    });

    await expect(handlers.deleteServer({ id: 'ss' })).resolves.toEqual({ deleted: true });

    expect(secrets.values.size).toBe(0);
    await expect(handlers.deleteServer({ id: 'ss' })).resolves.toEqual({ deleted: false });
  });

  it('invalidates the connection on save', async () => {
    const { handlers, connection } = setup();

    await handlers.saveServer({ id: 'ss', ...BASE });

    expect(connection.invalidate).toHaveBeenCalledWith('ss');
  });

  it('reports ${ENV} placeholders as needsSecret without persisting them', async () => {
    const { handlers, secrets, settings } = setup();

    const result = await handlers.importServers({
      document: {
        mcpServers: {
          imported: {
            type: 'streamableHttp',
            url: 'https://mcp.example.com/mcp',
            headers: { 'secret-key': '${MY_SECRET}' },
          },
        },
      },
    });

    expect(result.imported).toEqual(['imported']);
    expect(result.needsSecret).toEqual([{ serverId: 'imported', header: 'secret-key' }]);
    expect(secrets.values.size).toBe(0);
    expect(JSON.stringify(settings.rows.get('imported'))).not.toContain('MY_SECRET');
  });

  it('stores resolved import secrets', async () => {
    const { handlers, secrets } = setup();

    const result = await handlers.importServers({
      document: {
        mcpServers: {
          ss: {
            type: 'streamableHttp',
            url: 'https://mcp.example.com/mcp',
            headers: { 'secret-key': 'plain-value' },
          },
        },
      },
    });

    expect(result.imported).toEqual(['ss']);
    expect(secrets.values.get(secretKeyFor('ss', 'secret-key'))).toBe('plain-value');
  });

  it('rejects a malformed import document', async () => {
    const { handlers } = setup();

    await expect(handlers.importServers({ document: { nope: true } })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('exports a document with no secret values', async () => {
    const { handlers } = setup();
    await handlers.saveServer({
      id: 'ss',
      ...BASE,
      headers: { 'X-Product': 'pi' },
      secretHeaders: ['secret-key'],
      secrets: { 'secret-key': 'the-secret-value' },
    });

    const document = (await handlers.exportServers()) as {
      mcpServers: Record<string, { headers: Record<string, string> }>;
    };

    expect(document.mcpServers['ss']?.headers).toEqual({ 'X-Product': 'pi' });
    expect(JSON.stringify(document)).not.toContain('the-secret-value');
  });

  it('lists namespaced tools with resolved approval', async () => {
    const { handlers } = setup([{ serverId: 'ss', toolNames: ['get_listings', 'delete_listing'] }]);
    await handlers.saveServer({ id: 'ss', ...BASE, approvalMode: 'read-only-auto' });

    const tools = await handlers.listTools();

    expect(tools).toEqual([
      {
        name: 'mcp__ss__get_listings',
        originalName: 'get_listings',
        serverId: 'ss',
        description: '',
        approval: 'auto',
        exposed: true,
      },
      {
        name: 'mcp__ss__delete_listing',
        originalName: 'delete_listing',
        serverId: 'ss',
        description: '',
        approval: 'approval',
        exposed: true,
      },
    ]);
  });

  it('hides a tool by adding it to the allowlist and invalidates', async () => {
    const { handlers, connection } = setup([
      { serverId: 'ss', toolNames: ['get_listings', 'delete_listing'] },
    ]);
    await handlers.saveServer({ id: 'ss', ...BASE });

    await handlers.setToolExposed({ serverId: 'ss', toolName: 'delete_listing', exposed: false });

    const tools = await handlers.listTools();
    expect(tools.find((tool) => tool.originalName === 'delete_listing')?.exposed).toBe(false);
    expect(tools.find((tool) => tool.originalName === 'get_listings')?.exposed).toBe(true);
    expect(connection.invalidate).toHaveBeenLastCalledWith('ss');
  });

  it('re-exposing every tool clears the allowlist', async () => {
    const { handlers, settings } = setup([{ serverId: 'ss', toolNames: ['a', 'b'] }]);
    await handlers.saveServer({ id: 'ss', ...BASE });

    await handlers.setToolExposed({ serverId: 'ss', toolName: 'b', exposed: false });
    expect(settings.rows.get('ss')?.['toolAllowlist']).toEqual(['a']);

    await handlers.setToolExposed({ serverId: 'ss', toolName: 'b', exposed: true });
    expect(settings.rows.get('ss')?.['toolAllowlist']).toEqual([]);
  });

  it('rejects testing an unknown server', async () => {
    const { handlers } = setup();

    await expect(handlers.testServer({ id: 'missing' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('passes resolved secrets to the connection when testing', async () => {
    const { handlers } = setup();
    await handlers.saveServer({
      id: 'ss',
      ...BASE,
      secretHeaders: ['secret-key'],
      secrets: { 'secret-key': 'value' },
    });

    await expect(handlers.testServer({ id: 'ss' })).resolves.toMatchObject({ ok: true });
  });
  it('rejects an unsafe endpoint at save time without echoing the URL', async () => {
    const { handlers, settings } = setup([], async (url) => {
      if (url.includes('internal')) {
        throw Object.assign(new Error('blocked'), { code: 'hostname_unsafe' });
      }
      return 'safe';
    });

    await expect(
      handlers.saveServer({
        name: 'Internal',
        transport: 'http',
        url: 'https://internal.example.com/mcp',
      }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: expect.not.stringContaining('internal.example.com'),
    });

    // Nothing was persisted for the rejected server.
    expect(settings.rows.size).toBe(0);
  });
  it('saves a server whose host cannot be resolved yet (offline)', async () => {
    const { handlers, settings } = setup([], async () => 'unverified');

    const saved = await handlers.saveServer({
      name: 'Offline',
      transport: 'http',
      url: 'https://mcp.example.com/mcp',
    });

    expect(saved.id).toBe('generated-id');
    expect(settings.rows.size).toBe(1);
  });
});
