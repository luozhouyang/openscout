import type { McpServerConfig, McpTestResult } from '@openscout/contracts';
import type { ToolSet } from 'ai';

import { toMcpAppError } from './errors.ts';
import { secretKeyFor } from './secrets.ts';

/**
 * Only the annotation this package consumes. MCP sends more hints, but they
 * are untrusted metadata and never drive approval (see `resolveToolPolicy`).
 */
export interface McpToolAnnotations {
  readOnlyHint?: boolean;
}

export interface McpToolDefinition {
  name: string;
  description?: string;
  inputSchema?: unknown;
  annotations?: McpToolAnnotations;
}

export interface McpListToolsResult {
  tools: McpToolDefinition[];
}

/**
 * Minimal client surface this package needs.
 *
 * Defined structurally so tests can inject a fake and this module never imports
 * a transport at module scope. `createAiSdkMcpClient` is the only place that
 * opens a socket.
 */
export interface McpClientHandle {
  listTools(): Promise<McpListToolsResult>;
  tools(): Promise<ToolSet>;
  callTool(args: { name: string; arguments?: Record<string, unknown> }): Promise<unknown>;
  close(): Promise<void>;
}

export type McpClientFactory = (input: {
  config: McpServerConfig;
  headers: Record<string, string>;
}) => Promise<McpClientHandle>;

/** Resolved secret values keyed by server id, then by header name. */
export type ResolvedSecrets = Record<string, Record<string, string>>;

export type ServerStatus = 'unknown' | 'connected' | 'error';

export interface ServerRuntimeStatus {
  serverId: string;
  status: ServerStatus;
  toolCount: number;
  lastError?: string;
}

export interface ToolCatalogEntry {
  serverId: string;
  toolNames: string[];
}

export interface McpConnectionManagerOptions {
  createClient: McpClientFactory;
  /** Injectable clock for TTL and failure-cache tests. Defaults to `Date.now`. */
  now?: () => number;
  /** How long a healthy connection is reused. Defaults to 10 minutes. */
  ttlMs?: number;
  /** How long a failure is remembered before a new attempt. Defaults to 60 s. */
  failureTtlMs?: number;
}

interface ConnectionEntry {
  handle: McpClientHandle;
  tools: McpListToolsResult;
  createdAt: number;
}

interface FailureEntry {
  message: string;
  failedAt: number;
}

interface ResolvedHeaders {
  headers: Record<string, string>;
  secretValues: string[];
}

const DEFAULT_TTL_MS = 10 * 60_000;
const DEFAULT_FAILURE_TTL_MS = 60_000;
const DEFAULT_CONNECT_TIMEOUT_MS = 5_000;
const MAX_ERROR_LENGTH = 200;
const REDACTED = '[REDACTED]';
/** Short secrets would shred ordinary words in an error message. */
const MIN_REDACTABLE_SECRET_LENGTH = 4;

function errorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const normalized = raw.replace(/\s+/g, ' ').trim();
  if (normalized.length === 0) return 'MCP server unavailable';
  return normalized.slice(0, MAX_ERROR_LENGTH);
}

/** Identifies a timeout without relying on the message text. */
class TimeoutError extends Error {
  readonly code = 'ETIMEDOUT';
  constructor(message: string) {
    super(message);
    this.name = 'TimeoutError';
  }
}

/** A transport error can echo request headers; never let a stored value escape. */
function redactValues(message: string, values: readonly string[]): string {
  let result = message;
  for (const value of values) {
    if (value.length < MIN_REDACTABLE_SECRET_LENGTH) continue;
    result = result.split(value).join(REDACTED);
  }
  return result;
}

function runWithTimeout<T>(promise: Promise<T>, timeoutMs: number, label = 'MCP call'): Promise<T> {
  if (timeoutMs <= 0) {
    return promise;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      // A real error object carries its own `name: 'TimeoutError'`, so
      // `classifyMcpFailure` maps it to MCP_TIMEOUT instead of guessing from
      // the message.
      () => reject(new TimeoutError(`${label} timed out after ${timeoutMs}ms`)),
      timeoutMs,
    );
    timer.unref?.();
  });

  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

/**
 * Owns MCP client lifecycles.
 *
 * Rules that matter:
 * - `connectAll` never rejects: one dead server is reported, not thrown.
 * - connections and failures are cached, so a dead server cannot make every
 *   chat turn wait for its timeout.
 * - every server starts in parallel and each attempt is bounded by that
 *   server's own `connectTimeoutMs`.
 */
export class McpConnectionManager {
  private readonly createClient: McpClientFactory;
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly failureTtlMs: number;
  private readonly connections = new Map<string, ConnectionEntry>();
  private readonly failures = new Map<string, FailureEntry>();
  private readonly pending = new Map<string, Promise<void>>();

  constructor(options: McpConnectionManagerOptions) {
    this.createClient = options.createClient;
    this.now = options.now ?? (() => Date.now());
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.failureTtlMs = options.failureTtlMs ?? DEFAULT_FAILURE_TTL_MS;
  }

  getStatus(serverId: string): ServerStatus {
    if (this.connections.has(serverId)) return 'connected';
    if (this.failures.has(serverId)) return 'error';
    return 'unknown';
  }

  getLastError(serverId: string): string | undefined {
    return this.failures.get(serverId)?.message;
  }

  getStatuses(): ServerRuntimeStatus[] {
    const ids = new Set([...this.connections.keys(), ...this.failures.keys()]);
    return [...ids].map((serverId) => {
      const lastError = this.failures.get(serverId)?.message;
      return {
        serverId,
        status: this.getStatus(serverId),
        toolCount: this.connections.get(serverId)?.tools.tools.length ?? 0,
        ...(lastError === undefined ? {} : { lastError }),
      };
    });
  }

  getToolCatalog(): ToolCatalogEntry[] {
    return [...this.connections.entries()].map(([serverId, entry]) => ({
      serverId,
      toolNames: entry.tools.tools.map((tool) => tool.name),
    }));
  }

  getToolDefinition(serverId: string, toolName: string): McpToolDefinition | undefined {
    return this.connections.get(serverId)?.tools.tools.find((tool) => tool.name === toolName);
  }

  async getToolSet(serverId: string): Promise<ToolSet | undefined> {
    return this.connections.get(serverId)?.handle.tools();
  }

  /**
   * Connects every enabled server that is neither healthy nor recently failed.
   *
   * Never throws. A server missing a stored credential is reported as `error`
   * before any transport is opened.
   */
  async connectAll(servers: readonly McpServerConfig[], secrets: ResolvedSecrets): Promise<void> {
    const timestamp = this.now();

    for (const server of servers) {
      if (!server.enabled) continue;

      const existing = this.connections.get(server.id);
      if (existing !== undefined && timestamp - existing.createdAt < this.ttlMs) {
        continue;
      }

      const failure = this.failures.get(server.id);
      if (failure !== undefined && timestamp - failure.failedAt < this.failureTtlMs) {
        continue;
      }

      // A second concurrent call for the same server joins the in-flight one.
      const inFlight = this.pending.get(server.id);
      if (inFlight !== undefined) {
        await inFlight;
        continue;
      }

      const resolved = this.resolveHeaders(server, secrets);
      if (resolved === undefined) continue;

      const task = this.connectOne(server, resolved).finally(() => {
        this.pending.delete(server.id);
      });
      this.pending.set(server.id, task);
    }

    await Promise.all(this.pending.values());
  }

  /** One-off connection check for the settings page. Never cached, never throws. */
  async test(server: McpServerConfig, secrets: ResolvedSecrets): Promise<McpTestResult> {
    const resolved = this.resolveHeaders(server, secrets);
    if (resolved === undefined) {
      return {
        ok: false,
        latencyMs: 0,
        toolCount: 0,
        tools: [],
        error: 'missing credential',
      };
    }

    const startedAt = this.now();
    let handle: McpClientHandle | undefined;
    try {
      handle = await runWithTimeout(
        this.createClient({ config: server, headers: resolved.headers }),
        server.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS,
      );
      const tools = await runWithTimeout(
        handle.listTools(),
        server.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS,
      );
      const latencyMs = Math.max(0, Math.round(this.now() - startedAt));
      return {
        ok: true,
        latencyMs,
        toolCount: tools.tools.length,
        tools: tools.tools.map((tool) => tool.name),
      };
    } catch (error) {
      return {
        ok: false,
        latencyMs: Math.max(0, Math.round(this.now() - startedAt)),
        toolCount: 0,
        tools: [],
        error: redactValues(errorMessage(error), resolved.secretValues),
      };
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  /** Drops the cached connection and failure, and closes the client. */
  invalidate(serverId: string): void {
    const entry = this.connections.get(serverId);
    this.connections.delete(serverId);
    this.failures.delete(serverId);
    if (entry !== undefined) {
      void entry.handle.close().catch(() => undefined);
    }
  }

  /** Closes every cached client and clears all caches. */
  async closeAll(): Promise<void> {
    const entries = [...this.connections.values()];
    this.connections.clear();
    this.failures.clear();
    this.pending.clear();
    await Promise.all(entries.map((entry) => entry.handle.close().catch(() => undefined)));
  }

  private resolveHeaders(
    server: McpServerConfig,
    secrets: ResolvedSecrets,
  ): ResolvedHeaders | undefined {
    const headers: Record<string, string> = { ...server.headers };
    const store = secrets[server.id] ?? {};
    const secretValues: string[] = [];

    for (const header of server.secretHeaders) {
      // Accept either the plain header or the stable secret-store key, so a
      // caller that persisted the latter still resolves.
      const value = store[header] ?? store[secretKeyFor(server.id, header)];
      if (value === undefined || value.length === 0) {
        this.failures.set(server.id, {
          message: `MCP server "${server.id}" is missing a stored credential for header "${header}"`,
          failedAt: this.now(),
        });
        return undefined;
      }
      headers[header] = value;
      secretValues.push(value);
    }

    return { headers, secretValues };
  }

  private async connectOne(server: McpServerConfig, resolved: ResolvedHeaders): Promise<void> {
    const timeoutMs = server.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    const handlePromise = this.createClient({
      config: server,
      headers: resolved.headers,
    });
    let handle: McpClientHandle | undefined;

    try {
      handle = await runWithTimeout(handlePromise, timeoutMs);
      const tools = await runWithTimeout(handle.listTools(), timeoutMs);
      const previous = this.connections.get(server.id);
      this.connections.set(server.id, { handle, tools, createdAt: this.now() });
      this.failures.delete(server.id);
      if (previous !== undefined && previous.handle !== handle) {
        void previous.handle.close().catch(() => undefined);
      }
    } catch (error) {
      this.connections.delete(server.id);
      // Keep the stable code so the UI can distinguish timeout/auth from a
      // generic failure; the server's own text is redacted, never trusted.
      let classified: string;
      try {
        classified = toMcpAppError(error).code;
      } catch {
        classified = 'MCP_SERVER_UNAVAILABLE';
      }
      this.failures.set(server.id, {
        message: `${classified}: ${redactValues(errorMessage(error), resolved.secretValues)}`,
        failedAt: this.now(),
      });
      if (handle !== undefined) {
        void handle.close().catch(() => undefined);
      } else {
        // The attempt may still resolve after the timeout; close it when it does.
        void handlePromise
          .then((late) => late.close().catch(() => undefined))
          .catch(() => undefined);
      }
    }
  }
}
