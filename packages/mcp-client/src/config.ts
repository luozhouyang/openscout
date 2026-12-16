import {
  McpServerConfigSchema,
  type McpServerConfig,
  type McpTransport,
} from '@openscout/contracts';

/** Non-secret defaults, applied when a field is absent from the file. */
export const DEFAULT_MCP_SERVER_CONFIG = {
  enabled: true,
  approvalMode: 'manual',
  maxExposedTools: 20,
  connectTimeoutMs: 5000,
  toolTimeoutMs: 30000,
  maxCallsPerRun: 20,
  requestsPerMinute: 40,
} as const;

/**
 * Header/query names whose values are secrets.
 *
 * Substring matching, not an exact set: real-world servers use `access_token`,
 * `api_key`, `X-Api-Key`, `Authorization`, `secret-key`, `client_secret`,
 * `x-auth-token`, ... An exact list silently persisted those in plaintext.
 * The cost is a false positive on harmless names like `key-type`; keeping a
 * value in the encrypted store is the safe direction to err in.
 */
const SENSITIVE_NAME_PATTERN =
  /(secret|token|api[-_]?key|auth|credential|passw|signature|session|bearer)/i;

function isSensitiveName(name: string): boolean {
  return SENSITIVE_NAME_PATTERN.test(name);
}

export interface RawMcpServerEntry {
  type?: string;
  url?: string;
  headers?: Record<string, string>;
  command?: string;
  args?: string[];
  'x-openscout'?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface ParsedServerEntry {
  config: McpServerConfig | undefined;
  secrets: Record<string, string>;
  needsSecret: Array<{ serverId: string; header: string }>;
  warnings: string[];
}

export interface McpImportPayload {
  servers: McpServerConfig[];
  secrets: Record<string, Record<string, string>>;
  needsSecret: Array<{ serverId: string; header: string }>;
  skipped: Array<{ id: string; reason: string }>;
}

const ENV_PLACEHOLDER = /^\$\{([A-Za-z0-9_]+)\}$/;

/** Resolves a `${NAME}` placeholder, or returns undefined when it is one and cannot be resolved. */
function resolvePlaceholder(
  text: string,
  env: Record<string, string | undefined>,
): { isPlaceholder: boolean; value: string | undefined } {
  const placeholder = ENV_PLACEHOLDER.exec(text);
  if (placeholder === null) {
    return { isPlaceholder: false, value: text };
  }

  const name = placeholder[1] ?? '';
  // Only own properties count: `${constructor}` or `${toString}` must not resolve
  // to Object.prototype members.
  if (!Object.hasOwn(env, name)) {
    return { isPlaceholder: true, value: undefined };
  }

  return { isPlaceholder: true, value: env[name] };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function headersOf(entry: Record<string, unknown>): Record<string, unknown> {
  const headers = entry['headers'];
  if (!isPlainObject(headers)) {
    return {};
  }

  const result: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value !== null && value !== undefined) {
      result[name] = value;
    }
  }
  return result;
}

/** Describes an arbitrary untrusted value for a warning message without throwing. */
function describeValue(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }

  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function resolveTransport(raw: unknown): McpTransport | undefined {
  if (raw !== undefined && typeof raw !== 'string') {
    return undefined;
  }

  switch ((raw ?? 'http').toLowerCase()) {
    case 'http':
    case 'streamablehttp':
    case 'streamable-http':
      return 'http';
    case 'sse':
      return 'sse';
    default:
      return undefined;
  }
}

function withScheme(url: string): string {
  return /^[a-z]+:\/\//i.test(url) ? url : `https://${url}`;
}

/** Extracts `?secret-key=` style credentials and returns them separately. */
function splitUrlSecrets(
  url: string,
  env: Record<string, string | undefined>,
): {
  url: string;
  secrets: Record<string, string>;
  needsSecret: string[];
  hasCredentials: boolean;
} {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { url, secrets: {}, needsSecret: [], hasCredentials: false };
  }

  const hasCredentials = parsed.username !== '' || parsed.password !== '';
  const secrets: Record<string, string> = {};
  const needsSecret: string[] = [];

  // Snapshot the keys: deleting from searchParams while iterating its iterator
  // skips entries, which would leave later secrets in the persisted url.
  const sensitiveKeys = [...parsed.searchParams.keys()].filter((key) => isSensitiveName(key));

  for (const key of sensitiveKeys) {
    const value = parsed.searchParams.get(key);
    if (value === null || value.length === 0) {
      continue;
    }

    const resolved = resolvePlaceholder(value, env);
    if (resolved.isPlaceholder && (resolved.value === undefined || resolved.value === '')) {
      needsSecret.push(key);
    } else {
      secrets[key] = resolved.value ?? value;
    }
  }

  for (const key of sensitiveKeys) {
    parsed.searchParams.delete(key);
  }

  const search = parsed.searchParams.toString();
  return {
    url: `${parsed.origin}${parsed.pathname}${search.length === 0 ? '' : `?${search}`}`,
    secrets,
    needsSecret,
    hasCredentials,
  };
}

export function normalizeServerEntry(
  slug: string,
  entry: RawMcpServerEntry,
  options: { env?: Record<string, string | undefined> } = {},
): ParsedServerEntry {
  const warnings: string[] = [];
  const secrets: Record<string, string> = {};
  const needsSecret: Array<{ serverId: string; header: string }> = [];
  const neededSecrets = new Set<string>();
  const addNeedsSecret = (header: string): void => {
    const key = `${slug}\u0000${header}`;
    if (neededSecrets.has(key)) {
      return;
    }
    neededSecrets.add(key);
    needsSecret.push({ serverId: slug, header });
  };

  if (!isPlainObject(entry)) {
    warnings.push('server entry is not an object');
    return { config: undefined, secrets, needsSecret, warnings };
  }

  if (entry.command !== undefined) {
    warnings.push('stdio servers are not supported; only remote http/sse servers can be added');
    return { config: undefined, secrets, needsSecret, warnings };
  }

  const transport = resolveTransport(entry.type);
  if (transport === undefined) {
    warnings.push(`unsupported transport "${describeValue(entry.type)}"; use http or sse`);
    return { config: undefined, secrets, needsSecret, warnings };
  }

  if (typeof entry.url !== 'string' || entry.url.trim() === '') {
    warnings.push('server is missing a url');
    return { config: undefined, secrets, needsSecret, warnings };
  }

  const rawUrl = withScheme(entry.url.trim());
  let isHttps = false;
  try {
    isHttps = new URL(rawUrl).protocol === 'https:';
  } catch {
    isHttps = false;
  }
  if (!isHttps) {
    warnings.push('MCP endpoints must use https');
    return { config: undefined, secrets, needsSecret, warnings };
  }

  const env = options.env ?? process.env;
  const split = splitUrlSecrets(rawUrl, env);
  Object.assign(secrets, split.secrets);
  for (const header of split.needsSecret) {
    addNeedsSecret(header);
  }
  if (split.hasCredentials) {
    warnings.push(
      'credentials embedded in the url are not supported; supply them as a secret header instead',
    );
  }

  const headers: Record<string, string> = {};
  const secretHeaders = new Set<string>([...Object.keys(split.secrets), ...split.needsSecret]);

  for (const [name, value] of Object.entries(headersOf(entry))) {
    const text = typeof value === 'string' ? value : String(value);
    const resolved = resolvePlaceholder(text, env);

    if (!isSensitiveName(name)) {
      headers[name] = text;
      continue;
    }

    if (resolved.isPlaceholder && (resolved.value === undefined || resolved.value === '')) {
      addNeedsSecret(name);
      secretHeaders.add(name);
      continue;
    }

    secrets[name] = resolved.value ?? text;
    secretHeaders.add(name);
  }

  const product = isPlainObject(entry['x-openscout']) ? entry['x-openscout'] : {};

  // Import must never be able to grant automatic execution. A pasted
  // `mcpServers` document is untrusted input: whatever it says about
  // `approvalMode`/`toolPolicies`, the server starts in `manual` and every tool
  // override resets to `approval`. The user opts in later, in the UI, after
  // reviewing the classification list.
  const importedPolicies = isPlainObject(product['toolPolicies'])
    ? Object.entries(product['toolPolicies'])
    : [];
  const importedAutoPolicies = importedPolicies
    .filter(([, policy]) => policy === 'auto')
    .map(([toolName]) => toolName);

  if (typeof product['approvalMode'] === 'string' && product['approvalMode'] !== 'manual') {
    warnings.push(
      `approvalMode "${product['approvalMode']}" was ignored on import; the server starts in manual mode`,
    );
  }
  if (importedAutoPolicies.length > 0) {
    warnings.push(
      `automatic execution for ${importedAutoPolicies.length} tool(s) was ignored on import; opt in from the settings page`,
    );
  }

  const candidate = {
    ...DEFAULT_MCP_SERVER_CONFIG,
    ...(typeof product['maxExposedTools'] === 'number'
      ? { maxExposedTools: product['maxExposedTools'] }
      : {}),
    ...(typeof product['connectTimeoutMs'] === 'number'
      ? { connectTimeoutMs: product['connectTimeoutMs'] }
      : {}),
    ...(typeof product['toolTimeoutMs'] === 'number'
      ? { toolTimeoutMs: product['toolTimeoutMs'] }
      : {}),
    ...(typeof product['maxCallsPerRun'] === 'number'
      ? { maxCallsPerRun: product['maxCallsPerRun'] }
      : {}),
    ...(typeof product['requestsPerMinute'] === 'number'
      ? { requestsPerMinute: product['requestsPerMinute'] }
      : {}),
    id: slug,
    name:
      typeof product['name'] === 'string' && product['name'].length > 0 ? product['name'] : slug,
    enabled: typeof product['enabled'] === 'boolean' ? product['enabled'] : true,
    transport,
    url: split.url,
    headers,
    secretHeaders: [...secretHeaders],
    toolAllowlist: Array.isArray(product['toolAllowlist']) ? product['toolAllowlist'] : [],
    toolDenylist: Array.isArray(product['toolDenylist']) ? product['toolDenylist'] : [],
    toolPolicies: Object.fromEntries(importedPolicies.map(([toolName]) => [toolName, 'approval'])),
    approvalMode: 'manual' as const,
  };

  const parsed = McpServerConfigSchema.safeParse(candidate);
  if (!parsed.success) {
    warnings.push(`invalid server configuration: ${parsed.error.issues[0]?.message ?? 'unknown'}`);
    return { config: undefined, secrets: {}, needsSecret, warnings };
  }

  return { config: parsed.data, secrets, needsSecret, warnings };
}

export function parseImportDocument(
  input: unknown,
  options: { env?: Record<string, string | undefined> } = {},
): McpImportPayload {
  let document: unknown;
  if (typeof input === 'string') {
    try {
      document = JSON.parse(input);
    } catch {
      throw new Error('import document is not valid JSON');
    }
  } else {
    document = input;
  }

  if (typeof document !== 'object' || document === null || Array.isArray(document)) {
    throw new Error('import document must be an object');
  }

  const mcpServers = (document as { mcpServers?: unknown }).mcpServers;
  if (typeof mcpServers !== 'object' || mcpServers === null || Array.isArray(mcpServers)) {
    throw new Error('import document must contain an "mcpServers" object');
  }

  const payload: McpImportPayload = { servers: [], secrets: {}, needsSecret: [], skipped: [] };

  for (const [slug, entry] of Object.entries(mcpServers as Record<string, unknown>)) {
    if (!isPlainObject(entry)) {
      payload.skipped.push({ id: slug, reason: 'entry is not an object' });
      continue;
    }

    const parsed = normalizeServerEntry(slug, entry as RawMcpServerEntry, options);
    if (parsed.config === undefined) {
      const reason = parsed.warnings.join('; ');
      payload.skipped.push({ id: slug, reason: reason === '' ? 'invalid entry' : reason });
      continue;
    }

    payload.servers.push(parsed.config);
    if (Object.keys(parsed.secrets).length > 0) {
      payload.secrets[parsed.config.id] = parsed.secrets;
    }
    payload.needsSecret.push(...parsed.needsSecret);
  }

  return payload;
}

export interface ExportDocument {
  version: 1;
  mcpServers: Record<
    string,
    {
      type: string;
      url: string;
      headers: Record<string, string>;
      'x-openscout': Record<string, unknown>;
    }
  >;
}

/** Export never contains secret values or the names of secret headers. */
export function toExportDocument(servers: readonly McpServerConfig[]): ExportDocument {
  const mcpServers: ExportDocument['mcpServers'] = {};

  for (const server of servers) {
    const secretHeaders = new Set(server.secretHeaders);
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(server.headers)) {
      if (!secretHeaders.has(name) && !isSensitiveName(name)) {
        headers[name] = value;
      }
    }

    mcpServers[server.id] = {
      type: server.transport === 'http' ? 'streamableHttp' : 'sse',
      url: splitUrlSecrets(server.url, {}).url,
      headers,
      'x-openscout': {
        id: server.id,
        name: server.name,
        enabled: server.enabled,
        toolAllowlist: server.toolAllowlist,
        toolDenylist: server.toolDenylist,
        toolPolicies: server.toolPolicies,
        approvalMode: server.approvalMode,
        maxExposedTools: server.maxExposedTools,
        connectTimeoutMs: server.connectTimeoutMs,
        toolTimeoutMs: server.toolTimeoutMs,
        maxCallsPerRun: server.maxCallsPerRun,
        requestsPerMinute: server.requestsPerMinute,
      },
    };
  }

  return { version: 1, mcpServers };
}
