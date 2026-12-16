import type { ExternalToolPolicy, McpServerConfig } from '@openscout/contracts';

export type ToolClassification = 'mutating' | 'read-only' | 'unknown';

/**
 * Mutating verbs are checked first. They are generic English verbs; no vendor
 * vocabulary lives here, so a name only auto-approves when it is recognisably
 * a read.
 */
const MUTATING_VERBS = [
  'create',
  'update',
  'delete',
  'remove',
  'set',
  'save',
  'export',
  'purchase',
  'buy',
  'order',
  'pay',
  'charge',
  'upload',
  'import',
  'write',
  'submit',
  'send',
  'publish',
  'archive',
  'add',
  'edit',
  'modify',
  'replace',
  'insert',
  'move',
  'mark',
  'toggle',
  'sync',
  'push',
  'pull',
  'reply',
  'clear',
  'reset',
  'cancel',
  'refund',
  'revoke',
  'grant',
  'ban',
  'approve',
  'reject',
  'sign',
  'login',
  'post',
  'put',
  'patch',
  'upsert',
  'assign',
  'attach',
  'detach',
  'enable',
  'disable',
  // `bsr_refresh` is in the ruling's required-mutating set: a refresh can
  // trigger an upstream re-fetch/rebuild, so it is not provably a read.
  'refresh',
];

/** Unambiguously read-only verbs. */
const READ_ONLY_VERBS = [
  'get',
  'list',
  'search',
  'query',
  'describe',
  'read',
  'find',
  'stats',
  'stat',
  'analyze',
  'predict',
  'count',
  'check',
  'verify',
  'estimate',
];

/**
 * Opaque execution verbs. A name like `run_query` contains `query`, but the
 * call may still write or execute arbitrary SQL, so opaque verbs are never
 * trusted as read-only.
 */
const OPAQUE_VERBS = ['run', 'execute', 'start', 'stop', 'trigger'];

/*
 * Decision record (§5.6 of the design spec, review finding M1).
 *
 * The spec used to list `lookup`/`detail`/`trend` as read-only verbs and
 * vendor nouns (`asin`, `keyword`, `keepa`, ...) as read-only candidates. Both
 * lists are deliberately gone: one was vendor vocabulary, the other too loose
 * to prove a tool cannot write. The engine keeps only generic read/mutate/
 * opaque verbs and treats everything else as `unknown`, which always requires
 * approval — deny-by-default beats a clever guess.
 */

function tokens(toolName: string): string[] {
  return toolName
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0);
}

function containsVerb(tokensInName: readonly string[], verbs: readonly string[]): boolean {
  return tokensInName.some((token) => verbs.includes(token));
}

export function classifyToolName(toolName: string): ToolClassification {
  const parts = tokens(toolName);

  if (containsVerb(parts, MUTATING_VERBS)) {
    return 'mutating';
  }
  if (containsVerb(parts, OPAQUE_VERBS)) {
    return 'unknown';
  }
  if (containsVerb(parts, READ_ONLY_VERBS)) {
    return 'read-only';
  }
  return 'unknown';
}

/**
 * Resolves the effective policy for one tool.
 *
 * `manual` is the default and always asks. `read-only-auto` trusts the
 * classifier and auto-runs **only** names classified `read-only`; `unknown`
 * and `mutating` still ask. `auto` trusts the server, which the user must have
 * confirmed in the add/edit dialog.
 *
 * Deliberately ignores MCP `readOnlyHint` annotations: they come from the
 * remote server, which is untrusted, and must never authorize automatic
 * execution on their own. Only a user's explicit server mode or per-tool
 * override can do that.
 *
 * `toolPolicies` is user-supplied JSON, so lookups use an own-property guard:
 * a bare `server.toolPolicies[toolName]` would return inherited members for
 * names such as `constructor` or `toString` and treat them as a policy.
 */
export function resolveToolPolicy(server: McpServerConfig, toolName: string): ExternalToolPolicy {
  const override = Object.hasOwn(server.toolPolicies, toolName)
    ? server.toolPolicies[toolName]
    : undefined;
  if (override !== undefined) {
    return override;
  }

  switch (server.approvalMode) {
    case 'auto':
      return 'auto';
    case 'read-only-auto':
      return classifyToolName(toolName) === 'read-only' ? 'auto' : 'approval';
    case 'manual':
    default:
      return 'approval';
  }
}

/**
 * Resolves each tool's policy. Preserves input order and does not deduplicate.
 */
export function buildToolPolicies(
  server: McpServerConfig,
  toolNames: readonly string[],
): Array<{ originalName: string; policy: ExternalToolPolicy }> {
  return toolNames.map((originalName) => ({
    originalName,
    policy: resolveToolPolicy(server, originalName),
  }));
}

/**
 * Builds the AI SDK `toolApproval` object for namespaced external tools.
 *
 * External tools have no `mutates` metadata, so the resolved policy is the only
 * input. Internal tools keep their existing approval policy and are merged by
 * the caller. An unknown `serverId` fails closed: the tool is never trusted.
 *
 * Invariant: the map covers exactly the tools in `tools`. A tool absent from
 * the returned object falls through to the SDK default, which is
 * not-applicable (no approval), so the caller must rebuild this map whenever
 * the exposed tool set changes — not only when server settings change.
 */
export function approvalMapFor(
  servers: readonly McpServerConfig[],
  tools: ReadonlyArray<{ name: string; serverId: string; originalName: string }>,
): Record<string, 'user-approval' | undefined> {
  const byId = new Map(servers.map((server) => [server.id, server]));
  const result: Record<string, 'user-approval' | undefined> = {};

  for (const tool of tools) {
    const server = byId.get(tool.serverId);
    if (server === undefined) {
      result[tool.name] = 'user-approval';
      continue;
    }
    result[tool.name] =
      resolveToolPolicy(server, tool.originalName) === 'auto' ? undefined : 'user-approval';
  }

  return result;
}
