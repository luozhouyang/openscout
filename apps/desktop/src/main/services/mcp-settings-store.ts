import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import {
  McpServerConfigSchema,
  type McpServerConfig,
  type McpServerSummary,
  type McpServerUpsert,
  type McpTransport,
} from '@openscout/contracts';
import { AppError } from '@openscout/shared';

/**
 * Persisted MCP server metadata (architecture §17.4).
 *
 * Only non-secret fields live here. Header values and URL query credentials are
 * stored by `SecretStore` under `secretKeyFor(serverId, header)` and any
 * `secrets` key on an upsert is dropped before it can reach this file.
 *
 * The on-disk shape mirrors the portable export document so a user can copy it
 * between machines:
 *
 * ```json
 * {
 *   "version": 1,
 *   "mcpServers": {
 *     "sellersprite": {
 *       "type": "streamableHttp",
 *       "url": "https://mcp.sellersprite.com/mcp",
 *       "headers": { "X-Product": "pi" },
 *       "x-openscout": { "id": "sellersprite", "name": "...", ... }
 *     }
 *   }
 * }
 * ```
 *
 * Updates merge the RAW upsert input over the RAW stored record and only then
 * validate. Persisting the parsed-and-defaulted object instead would make a
 * name-only save silently reset a user's timeouts and toggles back to defaults.
 *
 * The file is `<userData>/mcp-servers.json` and is written atomically with mode
 * `0600`. A missing file reads as an empty list; a malformed file raises a
 * sanitized error so a parse bug cannot silently erase the user's servers.
 * Mutations are serialized through a promise queue so concurrent saves cannot
 * lose each other's entry.
 */

/** The subset of `node:fs/promises` this store uses (injectable for tests). */
export interface McpSettingsFileSystem {
  readFile(path: string, encoding: 'utf8'): Promise<string>;
  writeFile(path: string, data: string, options: { mode: number }): Promise<void>;
  rename(source: string, destination: string): Promise<void>;
  chmod(path: string, mode: number): Promise<void>;
  mkdir(path: string, options: { recursive: true }): Promise<string | undefined>;
  unlink(path: string): Promise<void>;
}

export interface McpSettingsStoreOptions {
  /** Usually `<userData>/mcp-servers.json`. */
  filePath: string;
  /** Defaults to `crypto.randomUUID`. */
  createId?: (() => string) | undefined;
  fs?: McpSettingsFileSystem | undefined;
}

/** On-disk record; secrets are never part of it. */
interface PersistedMcpServer {
  type: string;
  url: string;
  headers: Record<string, string>;
  'x-openscout': Record<string, unknown>;
}

interface PersistedMcpDocument {
  version: 1;
  mcpServers: Record<string, PersistedMcpServer>;
}

const FILE_VERSION = 1;

const FILE_MODE = 0o600;

const nodeFileSystem: McpSettingsFileSystem = {
  readFile: (path, encoding) => readFile(path, encoding),
  writeFile: (path, data, options) => writeFile(path, data, options),
  rename: (source, destination) => rename(source, destination),
  chmod: (path, mode) => chmod(path, mode),
  mkdir: async (path, options) => mkdir(path, options),
  unlink: (path) => unlink(path),
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}

function unreadable(): AppError {
  return new AppError('INTERNAL_ERROR', 'Unable to read MCP server settings');
}

function unwritable(): AppError {
  return new AppError('INTERNAL_ERROR', 'Unable to store MCP server settings');
}

function invalidInput(): AppError {
  // Never embed the Zod issue list: the raw input may contain a secret value.
  return new AppError('INVALID_INPUT', 'Invalid MCP server settings');
}

function isDocument(value: unknown): value is PersistedMcpDocument {
  if (!isPlainObject(value)) {
    return false;
  }
  if (value['version'] !== FILE_VERSION || !isPlainObject(value['mcpServers'])) {
    return false;
  }
  return Object.values(value['mcpServers']).every(isPlainObject);
}

function transportFromType(type: unknown): McpTransport {
  return type === 'sse' ? 'sse' : 'http';
}

/**
 * Drops secret header values from the config before it is stored or returned.
 *
 * Both the declared `secretHeaders` and any header named in the write-only
 * `secrets` input count as secret, so a caller that forgets to declare the
 * header cannot leak its value into the metadata file.
 */
function withoutSecretHeaderValues(
  config: McpServerConfig,
  extraSecretHeaders: Iterable<string> = [],
): McpServerConfig {
  const secretHeaders = new Set(config.secretHeaders.map((header) => header.toLowerCase()));
  for (const header of extraSecretHeaders) {
    secretHeaders.add(header.toLowerCase());
  }
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(config.headers)) {
    if (!secretHeaders.has(name.toLowerCase())) {
      headers[name] = value;
    }
  }
  return { ...config, headers };
}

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

/**
 * Rehydrates the merge base from a raw stored record. Deliberately works on the
 * raw record (not a parsed config) so an update never inherits defaults that
 * were never persisted.
 */
function candidateFromRecord(id: string, record: PersistedMcpServer): Record<string, unknown> {
  const product = isPlainObject(record['x-openscout']) ? record['x-openscout'] : {};
  return {
    ...product,
    id,
    transport:
      typeof product['transport'] === 'string'
        ? product['transport']
        : transportFromType(record['type']),
    url: record['url'],
    headers: isPlainObject(record['headers']) ? record['headers'] : {},
  };
}

function parseRecord(id: string, record: PersistedMcpServer): McpServerConfig | undefined {
  const parsed = McpServerConfigSchema.safeParse(candidateFromRecord(id, record));
  return parsed.success ? withoutSecretHeaderValues(parsed.data) : undefined;
}

/** Strips write-only secrets and explicit `undefined` keys from an upsert. */
function sanitizedUpsert(input: McpServerUpsert): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (key === 'secrets' || value === undefined) {
      continue;
    }
    result[key] = value;
  }
  return result;
}

function toPersisted(config: McpServerConfig): PersistedMcpServer {
  return {
    type: config.transport === 'http' ? 'streamableHttp' : 'sse',
    url: config.url,
    headers: { ...config.headers },
    'x-openscout': {
      id: config.id,
      name: config.name,
      enabled: config.enabled,
      transport: config.transport,
      secretHeaders: [...config.secretHeaders],
      toolAllowlist: [...config.toolAllowlist],
      toolDenylist: [...config.toolDenylist],
      toolPolicies: { ...config.toolPolicies },
      approvalMode: config.approvalMode,
      maxExposedTools: config.maxExposedTools,
      connectTimeoutMs: config.connectTimeoutMs,
      toolTimeoutMs: config.toolTimeoutMs,
      maxCallsPerRun: config.maxCallsPerRun,
      requestsPerMinute: config.requestsPerMinute,
    },
  };
}

export interface McpServerSummaryExtras {
  hasSecret?: Record<string, boolean>;
  toolCount?: number;
  exposedCount?: number;
  status?: 'unknown' | 'connected' | 'error';
  lastError?: string;
}

/** Safe-to-serialize view of a server; secrets are reduced to booleans. */
export function toMcpServerSummary(
  config: McpServerConfig,
  extras: McpServerSummaryExtras = {},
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

export class McpSettingsStore {
  readonly #filePath: string;
  readonly #createId: () => string;
  readonly #fs: McpSettingsFileSystem;
  /** Tail of the mutation queue; always settles, so a failure cannot wedge it. */
  #mutationQueue: Promise<void> = Promise.resolve();

  constructor(options: McpSettingsStoreOptions) {
    this.#filePath = options.filePath;
    this.#createId = options.createId ?? (() => randomUUID());
    this.#fs = options.fs ?? nodeFileSystem;
  }

  /** Returns every configured server, in file order. */
  async list(): Promise<McpServerConfig[]> {
    const records = await this.#loadRaw();
    return Object.entries(records).map(([id, record]) => {
      const config = parseRecord(id, record);
      if (config === undefined) {
        throw unreadable();
      }
      return cloneConfig(config);
    });
  }

  /** Returns one server or `undefined`; never exposes a stored secret. */
  async get(id: string): Promise<McpServerConfig | undefined> {
    const records = await this.#loadRaw();
    const record = records[id];
    if (record === undefined) {
      return undefined;
    }
    const config = parseRecord(id, record);
    if (config === undefined) {
      throw unreadable();
    }
    return cloneConfig(config);
  }

  /**
   * Inserts or updates server metadata.
   *
   * Partial updates merge the raw input over the raw stored record, so an
   * omitted `enabled`, timeout or allowlist keeps the stored value instead of
   * reverting to the schema default. A missing `id` is generated. The
   * write-only `secrets` key is dropped.
   *
   * @throws AppError('INVALID_INPUT') when the merged candidate is invalid.
   */
  async save(input: McpServerUpsert): Promise<McpServerConfig> {
    if (input.id !== undefined && input.id.trim().length === 0) {
      throw invalidInput();
    }
    return this.#withMutation(() => this.#save(input));
  }

  /** Deletes a server's metadata; `false` when the id is unknown. */
  async delete(id: string): Promise<boolean> {
    return this.#withMutation(() => this.#delete(id));
  }

  async #save(input: McpServerUpsert): Promise<McpServerConfig> {
    const records = await this.#loadRaw();
    const id = input.id ?? this.#createId();
    const existing = records[id];
    const base = existing === undefined ? {} : candidateFromRecord(id, existing);
    const merged = { ...base, ...sanitizedUpsert(input), id };

    const parsed = McpServerConfigSchema.safeParse(merged);
    if (!parsed.success) {
      throw invalidInput();
    }
    const secretNames = Object.keys(input.secrets ?? {});
    const config = withoutSecretHeaderValues(parsed.data, secretNames);

    await this.#persist({ ...records, [id]: toPersisted(config) });
    return cloneConfig(config);
  }

  async #delete(id: string): Promise<boolean> {
    const records = await this.#loadRaw();
    if (records[id] === undefined) {
      return false;
    }
    const next: Record<string, PersistedMcpServer> = {};
    for (const [key, record] of Object.entries(records)) {
      if (key !== id) {
        next[key] = record;
      }
    }
    await this.#persist(next);
    return true;
  }

  /**
   * Serializes a read-modify-write mutation. Without this, two concurrent
   * `save` calls could load the same document and the last atomic rename would
   * silently drop the other server.
   */
  async #withMutation<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#mutationQueue.then(operation);
    this.#mutationQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async #loadRaw(): Promise<Record<string, PersistedMcpServer>> {
    let raw: string;
    try {
      raw = await this.#fs.readFile(this.#filePath, 'utf8');
    } catch (error) {
      if (isEnoent(error)) {
        return {};
      }
      throw unreadable();
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw unreadable();
    }
    if (!isDocument(parsed)) {
      throw unreadable();
    }
    return parsed.mcpServers;
  }

  async #persist(mcpServers: Record<string, PersistedMcpServer>): Promise<void> {
    const document: PersistedMcpDocument = { version: FILE_VERSION, mcpServers };
    const directory = dirname(this.#filePath);
    try {
      await this.#fs.mkdir(directory, { recursive: true });
    } catch {
      throw unwritable();
    }

    const temporaryPath = `${this.#filePath}.${randomUUID()}.tmp`;
    try {
      await this.#fs.writeFile(temporaryPath, JSON.stringify(document), {
        mode: FILE_MODE,
      });
      await this.#fs.chmod(temporaryPath, FILE_MODE);
      await this.#fs.rename(temporaryPath, this.#filePath);
      await this.#fs.chmod(this.#filePath, FILE_MODE);
    } catch {
      await this.#fs.unlink(temporaryPath).catch(() => undefined);
      throw unwritable();
    }
  }
}
