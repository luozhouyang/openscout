import { describe, expect, it } from 'vitest';

import {
  normalizeServerEntry,
  parseImportDocument,
  toExportDocument,
  type RawMcpServerEntry,
} from './config.ts';

/** Untrusted import JSON bypasses the type, so tests cast to exercise runtime guards. */
function raw(entry: Record<string, unknown>): RawMcpServerEntry {
  return entry as unknown as RawMcpServerEntry;
}

describe('normalizeServerEntry', () => {
  it('accepts streamableHttp and normalizes the transport', () => {
    const parsed = normalizeServerEntry('sellersprite', {
      type: 'streamableHttp',
      url: 'https://mcp.sellersprite.com/mcp',
      headers: {},
    });

    expect(parsed.config!.transport).toBe('http');
    expect(parsed.config!.approvalMode).toBe('manual');
    expect(parsed.warnings).toEqual([]);
  });

  it('accepts an sse server and a scheme-less url', () => {
    const parsed = normalizeServerEntry('ss', {
      type: 'sse',
      url: 'mcp.sellersprite.com/sse',
    });

    expect(parsed.config!.transport).toBe('sse');
    expect(parsed.config!.url).toBe('https://mcp.sellersprite.com/sse');
  });

  it('moves a quick-integration secret-key query param into secrets', () => {
    const parsed = normalizeServerEntry('ss', {
      type: 'http',
      url: 'https://mcp.sellersprite.com/mcp?secret-key=abc123',
    });

    expect(parsed.config!.url).toBe('https://mcp.sellersprite.com/mcp');
    expect(parsed.config!.secretHeaders).toContain('secret-key');
    expect(parsed.secrets).toEqual({ 'secret-key': 'abc123' });
  });

  it('moves sensitive headers into secrets and leaves them out of headers', () => {
    const parsed = normalizeServerEntry('ss', {
      type: 'http',
      url: 'https://mcp.sellersprite.com/mcp',
      headers: { 'secret-key': 'abc', 'x-trace': 'on' },
    });

    expect(parsed.secrets).toEqual({ 'secret-key': 'abc' });
    expect(parsed.config!.headers).toEqual({ 'x-trace': 'on' });
    expect(parsed.config!.secretHeaders).toEqual(['secret-key']);
  });

  it('reports an unresolved ${ENV_VAR} placeholder instead of storing it', () => {
    const parsed = normalizeServerEntry(
      'ss',
      {
        type: 'http',
        url: 'https://mcp.sellersprite.com/mcp',
        headers: { 'secret-key': '${SELLERSPRITE_KEY}' },
      },
      { env: {} },
    );

    expect(parsed.secrets).toEqual({});
    expect(parsed.needsSecret).toEqual([{ serverId: 'ss', header: 'secret-key' }]);
  });

  it('resolves an ${ENV_VAR} placeholder when the env value exists', () => {
    const parsed = normalizeServerEntry(
      'ss',
      {
        type: 'http',
        url: 'https://mcp.sellersprite.com/mcp',
        headers: { 'secret-key': '${SELLERSPRITE_KEY}' },
      },
      { env: { SELLERSPRITE_KEY: 'from-env' } },
    );

    expect(parsed.secrets).toEqual({ 'secret-key': 'from-env' });
    expect(parsed.needsSecret).toEqual([]);
  });

  it('rejects a non-https endpoint with a warning instead of an exception', () => {
    const parsed = normalizeServerEntry('bad', {
      type: 'http',
      url: 'http://example.com/mcp',
    });

    expect(parsed.config).toBeUndefined();
    expect(parsed.warnings[0]).toContain('https');
  });

  it('rejects a stdio entry because local servers are out of scope', () => {
    const parsed = normalizeServerEntry('local', {
      command: 'npx',
      args: ['-y', 'some-server'],
    });

    expect(parsed.config).toBeUndefined();
    expect(parsed.warnings[0]).toContain('stdio');
  });

  it('treats a non-string command of any type as stdio (C1)', () => {
    const parsed = normalizeServerEntry('s', raw({ command: 5, url: 'https://a.com/mcp' }));

    expect(parsed.config).toBeUndefined();
    expect(parsed.warnings[0]).toContain('stdio');
  });

  it('does not throw when the transport type is not a string (C1)', () => {
    const parsed = normalizeServerEntry('s', raw({ type: 5, url: 'https://a.com/mcp' }));

    expect(parsed.config).toBeUndefined();
    expect(parsed.warnings).toContain('unsupported transport "5"; use http or sse');
  });

  it('does not throw on a numeric transport type during import (C1)', () => {
    const result = parseImportDocument({
      mcpServers: { x: { type: 1, url: 'https://a.com/mcp' } },
    });

    expect(result.servers).toEqual([]);
    expect(result.skipped.map((entry) => entry.id)).toEqual(['x']);
  });

  it('reports an unresolved ${ENV_VAR} query param instead of storing it (I1)', () => {
    const parsed = normalizeServerEntry(
      'ss',
      {
        type: 'http',
        url: 'https://a.com/mcp?secret-key=${SELLERSPRITE_KEY}',
      },
      { env: {} },
    );

    expect(parsed.secrets).toEqual({});
    expect(parsed.needsSecret).toEqual([{ serverId: 'ss', header: 'secret-key' }]);
  });

  it('treats lowercase placeholders like ${seller_key} as placeholders (I3)', () => {
    const parsed = normalizeServerEntry(
      'ss',
      {
        type: 'http',
        url: 'https://a.com/mcp',
        headers: { 'secret-key': '${seller_key}' },
      },
      { env: {} },
    );

    expect(parsed.secrets).toEqual({});
    expect(parsed.needsSecret).toEqual([{ serverId: 'ss', header: 'secret-key' }]);
  });

  it('accepts an uppercase HTTPS scheme (M1)', () => {
    const parsed = normalizeServerEntry('ss', {
      type: 'http',
      url: 'HTTPS://example.com/mcp',
    });

    expect(parsed.config!.transport).toBe('http');
  });

  it('warns when the url embeds credentials that are dropped (M3)', () => {
    const parsed = normalizeServerEntry('ss', {
      type: 'http',
      url: 'https://user:pw@example.com/mcp',
    });

    expect(parsed.warnings.some((warning) => warning.includes('credentials'))).toBe(true);
  });

  it('round-trips timeout and rate-limit settings through export/import (I2)', () => {
    const document = toExportDocument([
      {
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
        maxExposedTools: 20,
        connectTimeoutMs: 1234,
        toolTimeoutMs: 5678,
        maxCallsPerRun: 7,
        requestsPerMinute: 11,
      },
    ]);

    const imported = parseImportDocument(document);
    const server = imported.servers[0]!;

    expect(server.connectTimeoutMs).toBe(1234);
    expect(server.toolTimeoutMs).toBe(5678);
    expect(server.maxCallsPerRun).toBe(7);
    expect(server.requestsPerMinute).toBe(11);
  });

  it('moves every sensitive query param into secrets, leaving none in the stored url (round 2)', () => {
    const parsed = normalizeServerEntry('ss', {
      type: 'http',
      url: 'https://a.com/mcp?secret-key=abc&authorization=xyz',
    });

    expect(parsed.secrets).toEqual({ 'secret-key': 'abc', authorization: 'xyz' });
    expect(parsed.config!.url).toBe('https://a.com/mcp');
    expect(parsed.config!.url).not.toContain('abc');
    expect(parsed.config!.url).not.toContain('xyz');
    expect(parsed.config!.url).not.toContain('secret-key');
    expect(parsed.config!.url).not.toContain('authorization');
  });

  it('does not resolve prototype-chain names like ${constructor} (round 2)', () => {
    const parsed = normalizeServerEntry(
      'ss',
      {
        type: 'http',
        url: 'https://a.com/mcp',
        headers: { 'secret-key': '${constructor}' },
      },
      { env: {} },
    );

    expect(parsed.secrets).toEqual({});
    expect(parsed.needsSecret).toEqual([{ serverId: 'ss', header: 'secret-key' }]);
  });

  it('reports a url param and header naming the same secret only once (round 2)', () => {
    const parsed = normalizeServerEntry(
      'ss',
      {
        type: 'http',
        url: 'https://a.com/mcp?secret-key=${SELLERSPRITE_KEY}',
        headers: { 'secret-key': '${SELLERSPRITE_KEY}' },
      },
      { env: {} },
    );

    expect(parsed.secrets).toEqual({});
    expect(parsed.needsSecret).toEqual([{ serverId: 'ss', header: 'secret-key' }]);
  });

  it('reads product fields from x-openscout', () => {
    const parsed = normalizeServerEntry('ss', {
      type: 'http',
      url: 'https://mcp.sellersprite.com/mcp',
      'x-openscout': {
        name: 'SellerSprite',
        maxExposedTools: 8,
      },
    });

    expect(parsed.config!.name).toBe('SellerSprite');
    expect(parsed.config!.maxExposedTools).toBe(8);
  });

  it('never grants automatic execution from an imported document', () => {
    const parsed = normalizeServerEntry('ss', {
      type: 'http',
      url: 'https://mcp.sellersprite.com/mcp',
      'x-openscout': {
        approvalMode: 'auto',
        toolPolicies: { delete_everything: 'auto', get_listing: 'approval' },
      },
    });

    // Deny-by-default survives import: the mode is forced to manual and every
    // imported per-tool override resets to approval.
    expect(parsed.config!.approvalMode).toBe('manual');
    expect(parsed.config!.toolPolicies).toEqual({
      delete_everything: 'approval',
      get_listing: 'approval',
    });
    expect(parsed.warnings.join(' ')).toContain('approvalMode');
    expect(parsed.warnings.join(' ')).toContain('automatic execution');
  });

  it('treats real-world credentialed header names as secrets', () => {
    const parsed = normalizeServerEntry('ss', {
      type: 'http',
      url: 'https://mcp.sellersprite.com/mcp',
      headers: {
        'X-Api-Key': 'literal-value',
        access_token: 'literal-value',
        'client-secret': 'literal-value',
        'X-Product': 'openscout',
      },
    });

    // None of the credential names may reach `headers` (that object is
    // persisted in plaintext); all three move to the encrypted secret store.
    expect(parsed.config!.headers).toEqual({ 'X-Product': 'openscout' });
    expect(Object.keys(parsed.secrets).sort()).toEqual([
      'X-Api-Key',
      'access_token',
      'client-secret',
    ]);
    expect(parsed.config!.secretHeaders).toEqual(
      expect.arrayContaining(['X-Api-Key', 'access_token', 'client-secret']),
    );
  });
});

describe('parseImportDocument', () => {
  it('reads a standard mcpServers document and skips bad entries', () => {
    const result = parseImportDocument({
      mcpServers: {
        sellersprite: { type: 'http', url: 'https://mcp.sellersprite.com/mcp' },
        broken: { type: 'http', url: 'http://insecure.example.com/mcp' },
      },
    });

    expect(result.servers.map((server) => server.id)).toEqual(['sellersprite']);
    expect(result.skipped).toEqual([{ id: 'broken', reason: expect.stringContaining('https') }]);
  });

  it('rejects a document without an mcpServers object', () => {
    expect(() => parseImportDocument({})).toThrow('mcpServers');
  });

  it('accepts a raw string document', () => {
    const result = parseImportDocument(
      '{"mcpServers":{"ss":{"type":"http","url":"https://mcp.sellersprite.com/mcp"}}}',
    );
    expect(result.servers).toHaveLength(1);
  });
});

describe('toExportDocument', () => {
  it('never exports secret values or secret header names', () => {
    const doc = toExportDocument([
      {
        id: 'ss',
        name: 'SellerSprite',
        enabled: true,
        transport: 'http',
        url: 'https://mcp.sellersprite.com/mcp',
        headers: { 'x-trace': 'on' },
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
      },
    ]);

    expect(doc.mcpServers['ss']?.headers).toEqual({ 'x-trace': 'on' });
    expect(JSON.stringify(doc)).not.toContain('secret-key');
    expect(doc.mcpServers['ss']?.['x-openscout']?.enabled).toBe(true);
  });
});
