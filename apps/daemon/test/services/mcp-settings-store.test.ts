import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { McpSettingsStore, toMcpServerSummary } from '../../src/services/mcp-settings-store.ts';

let directory: string;
let filePath: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'pi-mcp-servers-'));
  filePath = join(directory, 'mcp-servers.json');
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

function createStore(createId?: () => string): McpSettingsStore {
  return new McpSettingsStore({
    filePath,
    createId: createId ?? (() => 'generated-id'),
  });
}

const BASE = {
  name: 'SellerSprite',
  transport: 'http' as const,
  url: 'https://mcp.sellersprite.com/mcp',
};

describe('McpSettingsStore', () => {
  it('lists an empty set when the file does not exist', async () => {
    const store = createStore();

    await expect(store.list()).resolves.toEqual([]);
    await expect(store.get('missing')).resolves.toBeUndefined();
  });

  it('creates a server with schema defaults and a generated id', async () => {
    const store = createStore();

    const saved = await store.save(BASE);

    expect(saved).toEqual({
      id: 'generated-id',
      name: 'SellerSprite',
      transport: 'http',
      url: 'https://mcp.sellersprite.com/mcp',
      enabled: true,
      headers: {},
      secretHeaders: [],
      toolAllowlist: [],
      toolDenylist: [],
      toolPolicies: {},
      approvalMode: 'manual',
      maxExposedTools: 20,
      connectTimeoutMs: 5000,
      toolTimeoutMs: 30000,
      maxCallsPerRun: 20,
      requestsPerMinute: 40,
    });
    await expect(store.list()).resolves.toEqual([saved]);
    await expect(store.get('generated-id')).resolves.toEqual(saved);
  });

  it('merges a partial update over the stored raw record', async () => {
    const store = createStore();
    await store.save({
      id: 'ss',
      ...BASE,
      enabled: false,
      maxExposedTools: 5,
      toolTimeoutMs: 12000,
    });

    // A name-only save must not clobber the user's toggles and timeouts.
    const updated = await store.save({ id: 'ss', name: 'SellerSprite (renamed)' });

    expect(updated).toMatchObject({
      id: 'ss',
      name: 'SellerSprite (renamed)',
      enabled: false,
      maxExposedTools: 5,
      toolTimeoutMs: 12000,
      url: 'https://mcp.sellersprite.com/mcp',
    });
    await expect(store.get('ss')).resolves.toMatchObject({
      enabled: false,
      maxExposedTools: 5,
      toolTimeoutMs: 12000,
    });
  });

  it('deletes a server idempotently', async () => {
    const store = createStore();
    await store.save({ id: 'a', ...BASE });
    await store.save({ id: 'b', ...BASE, name: 'Other' });

    await expect(store.delete('a')).resolves.toBe(true);
    await expect(store.get('a')).resolves.toBeUndefined();
    await expect(createStore().list()).resolves.toMatchObject([{ id: 'b' }]);

    await expect(store.delete('a')).resolves.toBe(false);
    await expect(store.delete('missing')).resolves.toBe(false);
  });

  it('never writes a secret header value and has version 1', async () => {
    const store = createStore();

    await store.save({
      id: 'ss',
      ...BASE,
      headers: { 'X-Product': 'pi' },
      secretHeaders: ['secret-key'],
      secrets: { 'secret-key': 'value-never-persisted' },
    });

    const raw = await readFile(filePath, 'utf8');
    expect(raw).not.toContain('value-never-persisted');
    const document = JSON.parse(raw) as { version: number };
    expect(document.version).toBe(1);
    expect(JSON.parse(raw)).toMatchObject({
      mcpServers: {
        ss: {
          type: 'streamableHttp',
          url: 'https://mcp.sellersprite.com/mcp',
          headers: { 'X-Product': 'pi' },
        },
      },
    });
  });

  it('drops a secret header value even when the caller forgets secretHeaders', async () => {
    const store = createStore();

    const saved = await store.save({
      id: 'ss',
      ...BASE,
      headers: { Authorization: 'Bearer sk-must-not-appear' },
      secrets: { Authorization: 'Bearer sk-must-not-appear' },
    });

    expect(saved.headers).toEqual({});
    expect(await readFile(filePath, 'utf8')).not.toContain('sk-must-not-appear');
  });

  it('persists metadata across store instances', async () => {
    const first = createStore();
    await first.save({ id: 'ss', ...BASE, headers: { 'X-Product': 'pi' } });

    await expect(createStore().get('ss')).resolves.toMatchObject({
      id: 'ss',
      name: 'SellerSprite',
      headers: { 'X-Product': 'pi' },
    });
  });

  it('rejects invalid input without exposing the payload', async () => {
    const store = createStore();

    const error = await store
      .save({ id: 'ss', name: '', transport: 'http', url: 'https://example.com' })
      .catch((thrown: unknown) => thrown);

    expect(error).toMatchObject({ code: 'INVALID_INPUT', message: 'Invalid MCP server settings' });
  });

  it('rejects a non-https endpoint', async () => {
    const store = createStore();

    await expect(
      store.save({ id: 'ss', name: 'Local', transport: 'http', url: 'http://x' }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('refuses to read a corrupt file and never overwrites it', async () => {
    await writeFile(filePath, '{ broken', 'utf8');
    const store = createStore();

    await expect(store.list()).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
      message: 'Unable to read MCP server settings',
    });
    await expect(store.save({ id: 'ss', ...BASE })).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
    });
    await expect(readFile(filePath, 'utf8')).resolves.toBe('{ broken');
  });

  it('writes the metadata file with mode 0600 where the platform supports it', async () => {
    if (process.platform === 'win32') {
      return;
    }
    const store = createStore();

    await store.save({ id: 'ss', ...BASE });

    const info = await stat(filePath);
    expect(info.mode & 0o777).toBe(0o600);
  });

  it('serializes concurrent saves so no server is lost', async () => {
    const store = createStore();
    const ids = Array.from({ length: 10 }, (_, index) => `s${index}`);

    await Promise.all(ids.map((id) => store.save({ id, ...BASE, name: id })));

    const servers = await store.list();
    expect(servers.map((server) => server.id).sort()).toEqual([...ids].sort());
  });
});

describe('toMcpServerSummary', () => {
  it('reports secret presence as booleans, never values', async () => {
    const store = createStore();
    const config = await store.save({ id: 'ss', ...BASE });

    const summary = toMcpServerSummary(config, {
      hasSecret: { 'secret-key': true },
      toolCount: 3,
      exposedCount: 2,
      status: 'connected',
    });

    expect(summary).toMatchObject({
      id: 'ss',
      hasSecret: { 'secret-key': true },
      toolCount: 3,
      exposedCount: 2,
      status: 'connected',
    });
    expect(JSON.stringify(summary)).not.toContain('sk-');
  });

  it('defaults extras when none are given', async () => {
    const store = createStore();
    const config = await store.save({ id: 'ss', ...BASE });

    expect(toMcpServerSummary(config)).toMatchObject({
      hasSecret: {},
      toolCount: 0,
      exposedCount: 0,
      status: 'unknown',
    });
  });
});
