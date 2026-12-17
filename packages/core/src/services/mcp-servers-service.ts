import { McpServerUpsertSchema } from '@openscout/contracts';
import type {
  ExternalToolPolicy,
  McpImportResult,
  McpServerConfig,
  McpServerSummary,
  McpServerUpsert,
  McpTestResult,
  McpTool,
} from '@openscout/contracts';
import { AppError, newId } from '@openscout/shared';

function cloneConfig(config: McpServerConfig): McpServerConfig {
  return {
    ...config,
    headers: { ...config.headers },
    secretHeaders: [...config.secretHeaders],
    toolAllowlist: [...config.toolAllowlist],
    toolDenylist: [...config.toolDenylist],
    toolPolicies: { ...config.toolPolicies },
  };
}

function toMcpServerSummary(
  config: McpServerConfig,
  extras: {
    hasSecret?: Record<string, boolean>;
    toolCount?: number;
    exposedCount?: number;
    status?: 'unknown' | 'connected' | 'error';
    lastError?: string;
  } = {},
): McpServerSummary {
  return {
    ...cloneConfig(config),
    hasSecret: extras.hasSecret ?? {},
    toolCount: extras.toolCount ?? 0,
    exposedCount: extras.exposedCount ?? 0,
    status: extras.status ?? 'unknown',
    ...(extras.lastError === undefined ? {} : { lastError: extras.lastError }),
  };
}

export interface McpImportPayloadLike {
  servers: McpServerConfig[];
  secrets: Record<string, Record<string, string>>;
  needsSecret: Array<{ serverId: string; header: string }>;
  skipped: Array<{ id: string; reason: string }>;
}

export interface McpClientPort {
  secretKeyFor(serverId: string, header: string): string;
  secretKeysFor(server: { id: string; secretHeaders: readonly string[] }): string[];
  namespaceToolName(serverSlug: string, toolName: string): string;
  parseImportDocument(input: unknown): McpImportPayloadLike;
  resolveToolPolicy(server: McpServerConfig, toolName: string): ExternalToolPolicy;
  toExportDocument(servers: readonly McpServerConfig[]): unknown;
  assertMcpUrlIsSafe(url: string): Promise<'safe' | 'unverified'>;
}

export interface McpSettingsPort {
  list(): Promise<McpServerConfig[]>;
  get(id: string): Promise<McpServerConfig | undefined>;
  save(input: McpServerUpsert): Promise<McpServerConfig>;
  delete(id: string): Promise<boolean>;
}

/** The encrypted secret surface these handlers need. */
export interface McpSecretPort {
  get(key: string): Promise<string | undefined>;
  has(key: string): Promise<boolean>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

/** The live connection surface these handlers need. */
export interface McpConnectionPort {
  test(
    server: McpServerConfig,
    secrets: Record<string, Record<string, string>>,
  ): Promise<McpTestResult>;
  getStatus(serverId: string): 'unknown' | 'connected' | 'error';
  getLastError(serverId: string): string | undefined;
  invalidate(serverId: string): void;
  getToolCatalog(): Array<{ serverId: string; toolNames: string[] }>;
  /** Optional metadata used by `mcp.listTools`; absent only in minimal fakes. */
  getToolDefinition?(
    serverId: string,
    toolName: string,
  ): { description?: string; annotations?: { readOnlyHint?: boolean } } | undefined;
}

export interface McpServersDependencies {
  store: McpSettingsPort;
  secretStore: McpSecretPort;
  connection: McpConnectionPort;
  client: McpClientPort;
  /**
   * Reads the plaintext secrets for one server (header -> value). Defaults to
   * reading every declared `secretHeaders` entry from `secretStore`.
   */
  resolveSecrets?: ((server: McpServerConfig) => Promise<Record<string, string>>) | undefined;
  /** Defaults to `crypto.randomUUID`; used when a new server has no id. */
  createId?: (() => string) | undefined;
  /**
   * Save-time SSRF pre-flight (spec §5.8). Defaults to the real
   * `assertMcpUrlIsSafe`; inject a no-op in tests so they never hit DNS.
   */
  assertUrlSafe?: ((url: string) => Promise<'safe' | 'unverified'>) | undefined;
}

export interface McpServersServiceHandlers {
  listServers(): Promise<McpServerSummary[]>;
  saveServer(input: McpServerUpsert): Promise<McpServerSummary>;
  deleteServer(input: { id: string }): Promise<{ deleted: boolean }>;
  importServers(input: { document: unknown }): Promise<McpImportResult>;
  exportServers(): Promise<unknown>;
  testServer(input: { id: string }): Promise<McpTestResult>;
  listTools(): Promise<McpTool[]>;
  setToolExposed(input: { serverId: string; toolName: string; exposed: boolean }): Promise<void>;
}

/** A tool is exposed unless a deny/allow list excludes it. */
function isToolExposed(server: McpServerConfig, toolName: string): boolean {
  if (server.toolDenylist.includes(toolName)) {
    return false;
  }
  return server.toolAllowlist.length === 0 || server.toolAllowlist.includes(toolName);
}

function mergedSecretHeaders(
  existing: McpServerConfig | undefined,
  input: McpServerUpsert,
): string[] | undefined {
  const incomingSecrets = Object.keys(input.secrets ?? {});
  if (input.secretHeaders === undefined && incomingSecrets.length === 0) {
    return undefined;
  }
  return [
    ...new Set([
      ...(existing?.secretHeaders ?? []),
      ...(input.secretHeaders ?? []),
      ...incomingSecrets,
    ]),
  ];
}

function buildMcpServersService(dependencies: McpServersDependencies): McpServersServiceHandlers {
  const { store, secretStore, connection, client } = dependencies;
  const createId = dependencies.createId ?? newId;
  const resolveSecrets = dependencies.resolveSecrets ?? readStoredSecrets;
  const assertUrlSafe =
    dependencies.assertUrlSafe ?? ((url: string) => client.assertMcpUrlIsSafe(url));

  async function readStoredSecrets(server: McpServerConfig): Promise<Record<string, string>> {
    const values: Record<string, string> = {};
    for (const header of server.secretHeaders) {
      const value = await secretStore.get(client.secretKeyFor(server.id, header));
      if (value !== undefined) {
        values[header] = value;
      }
    }
    return values;
  }

  async function writeSecrets(
    serverId: string,
    secrets: Record<string, string> | undefined,
  ): Promise<void> {
    for (const [header, value] of Object.entries(secrets ?? {})) {
      if (value.length === 0) {
        continue;
      }
      await secretStore.set(client.secretKeyFor(serverId, header), value);
    }
  }

  async function hasSecretMap(server: McpServerConfig): Promise<Record<string, boolean>> {
    const result: Record<string, boolean> = {};
    for (const header of server.secretHeaders) {
      result[header] = await secretStore.has(client.secretKeyFor(server.id, header));
    }
    return result;
  }

  async function summarize(server: McpServerConfig): Promise<McpServerSummary> {
    const catalog = connection.getToolCatalog().find((entry) => entry.serverId === server.id);
    const toolCount = catalog?.toolNames.length ?? 0;
    const exposedCount =
      catalog?.toolNames.filter((toolName) => isToolExposed(server, toolName)).length ?? 0;
    const lastError = connection.getLastError(server.id);
    return toMcpServerSummary(server, {
      hasSecret: await hasSecretMap(server),
      toolCount,
      exposedCount,
      status: connection.getStatus(server.id),
      ...(lastError === undefined ? {} : { lastError }),
    });
  }

  /**
   * Pre-flight SSRF check for a configured endpoint (spec §5.8).
   *
   * Rejects a private/loopback/credential-bearing host at save time with an
   * opaque message, instead of letting the first connect fail much later. A DNS
   * lookup failure is NOT a rejection: refusing the save would strand a user
   * who is offline while configuring, and `guarded-fetch` re-validates the
   * resolved address on every connect.
   *
   * @returns `'unverified'` when DNS could not answer, so the caller can warn.
   */
  async function assertEndpointSafe(url: string): Promise<'safe' | 'unverified'> {
    try {
      return await assertUrlSafe(url);
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      throw new AppError(
        'INVALID_INPUT',
        typeof code === 'string'
          ? `MCP endpoint was rejected (${code}); check the URL`
          : 'MCP endpoint was rejected; check the URL',
      );
    }
  }

  async function saveServer(input: McpServerUpsert): Promise<McpServerSummary> {
    const id = input.id ?? createId();
    const existing = await store.get(id);
    const secretHeaders = mergedSecretHeaders(existing, input);

    if (input.url !== undefined) {
      await assertEndpointSafe(input.url);
    }

    const saved = await store.save({
      ...input,
      id,
      ...(secretHeaders === undefined ? {} : { secretHeaders }),
    });
    await writeSecrets(id, input.secrets);
    connection.invalidate(id);
    return summarize(saved);
  }

  return {
    async listServers(): Promise<McpServerSummary[]> {
      const servers = await store.list();
      const summaries: McpServerSummary[] = [];
      for (const server of servers) {
        summaries.push(await summarize(server));
      }
      return summaries;
    },

    saveServer,

    async deleteServer(input: { id: string }): Promise<{ deleted: boolean }> {
      const existing = await store.get(input.id);
      const deleted = await store.delete(input.id);
      if (existing !== undefined) {
        for (const key of client.secretKeysFor(existing)) {
          await secretStore.delete(key);
        }
      }
      connection.invalidate(input.id);
      return { deleted };
    },

    async importServers(input: { document: unknown }): Promise<McpImportResult> {
      let payload: McpImportPayloadLike;
      try {
        payload = client.parseImportDocument(input.document);
      } catch (error) {
        throw new AppError(
          'INVALID_INPUT',
          error instanceof Error ? error.message : 'Invalid MCP import document',
        );
      }

      const imported: string[] = [];
      for (const server of payload.servers) {
        await assertEndpointSafe(server.url);
        await store.save(server);
        await writeSecrets(server.id, payload.secrets[server.id]);
        connection.invalidate(server.id);
        imported.push(server.id);
      }

      return { imported, skipped: payload.skipped, needsSecret: payload.needsSecret };
    },

    async exportServers(): Promise<unknown> {
      return client.toExportDocument(await store.list());
    },

    async testServer(input: { id: string }): Promise<McpTestResult> {
      const server = await store.get(input.id);
      if (server === undefined) {
        throw new AppError('INVALID_INPUT', `MCP server "${input.id}" does not exist`);
      }
      const values = await resolveSecrets(server);
      return connection.test(server, { [server.id]: values });
    },

    async listTools(): Promise<McpTool[]> {
      const servers = await store.list();
      const byId = new Map(servers.map((server) => [server.id, server]));
      const tools: McpTool[] = [];

      for (const entry of connection.getToolCatalog()) {
        const server = byId.get(entry.serverId);
        if (server === undefined) {
          continue;
        }
        for (const toolName of entry.toolNames) {
          const definition = connection.getToolDefinition?.(server.id, toolName);
          const readOnlyHint = definition?.annotations?.readOnlyHint;
          tools.push({
            name: client.namespaceToolName(server.id, toolName),
            originalName: toolName,
            serverId: server.id,
            description: definition?.description ?? '',
            approval: client.resolveToolPolicy(server, toolName),
            exposed: isToolExposed(server, toolName),
            // Display-only: the server is untrusted and the hint must never
            // change the approval decision.
            ...(readOnlyHint === undefined ? {} : { readOnlyHint }),
          });
        }
      }
      return tools;
    },

    async setToolExposed(input: {
      serverId: string;
      toolName: string;
      exposed: boolean;
    }): Promise<void> {
      const server = await store.get(input.serverId);
      if (server === undefined) {
        throw new AppError('INVALID_INPUT', `MCP server "${input.serverId}" does not exist`);
      }

      const catalog =
        connection.getToolCatalog().find((entry) => entry.serverId === input.serverId)?.toolNames ??
        [];
      const known = new Set([...catalog, input.toolName]);
      const exposed = new Set([...known].filter((toolName) => isToolExposed(server, toolName)));
      if (input.exposed) {
        exposed.add(input.toolName);
      } else {
        exposed.delete(input.toolName);
      }

      const allExposed = [...known].every((toolName) => exposed.has(toolName));
      const toolAllowlist = allExposed ? [] : [...exposed];
      const saved = await store.save({ id: input.serverId, toolAllowlist });
      connection.invalidate(saved.id);
    },
  };
}

export class McpServersService {
  constructor(dependencies: McpServersDependencies) {
    const impl = buildMcpServersService(dependencies);
    this.listServers = impl.listServers;
    this.saveServer = impl.saveServer;
    this.deleteServer = impl.deleteServer;
    this.importServers = impl.importServers;
    this.exportServers = impl.exportServers;
    this.testServer = impl.testServer;
    this.listTools = impl.listTools;
    this.setToolExposed = impl.setToolExposed;
  }
  readonly listServers: () => Promise<McpServerSummary[]>;
  readonly saveServer: (input: McpServerUpsert) => Promise<McpServerSummary>;
  readonly deleteServer: (input: { id: string }) => Promise<{ deleted: boolean }>;
  readonly importServers: (input: { document: unknown }) => Promise<McpImportResult>;
  readonly exportServers: () => Promise<unknown>;
  readonly testServer: (input: { id: string }) => Promise<McpTestResult>;
  readonly listTools: () => Promise<McpTool[]>;
  readonly setToolExposed: (input: {
    serverId: string;
    toolName: string;
    exposed: boolean;
  }) => Promise<void>;
}
