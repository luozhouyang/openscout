import type { McpServerConfig } from '@openscout/contracts';

import { classifyToolName, type ToolClassification } from './approval.ts';

/** Total external tools exposed across every server in one run. */
export const GLOBAL_EXTERNAL_TOOL_BUDGET = 40;

export interface ExposureCatalogEntry {
  serverId: string;
  toolNames: readonly string[];
}

export type ExclusionReason = 'denylist' | 'allowlist' | 'budget' | 'server-disabled';

export interface ExposureEntry {
  serverId: string;
  originalName: string;
  classification: ToolClassification;
}

export interface ExcludedEntry extends ExposureEntry {
  reason: ExclusionReason;
}

export interface ExposurePlan {
  entries: ExposureEntry[];
  excluded: ExcludedEntry[];
  /** True when at least one tool was cut by the global budget. */
  overBudget: boolean;
}

/**
 * `unknown` ranks last: it is the least predictable bucket, so a name the
 * engine cannot classify should not displace a tool we are sure about.
 */
const CLASSIFICATION_RANK: Record<ToolClassification, number> = {
  'read-only': 0,
  mutating: 1,
  unknown: 2,
};

/**
 * Chooses which external tools are exposed to the model.
 *
 * Ordering: denylist, then a non-empty allowlist, then classification rank,
 * then server id and name. This keeps the default subset read-only and stable,
 * so the model's tool list does not churn between runs.
 */
export function planExposure(
  servers: readonly McpServerConfig[],
  catalog: readonly ExposureCatalogEntry[],
  globalBudget: number = GLOBAL_EXTERNAL_TOOL_BUDGET,
): ExposurePlan {
  const byId = new Map(servers.map((server) => [server.id, server]));
  const candidates: ExposureEntry[] = [];
  const excluded: ExcludedEntry[] = [];
  let overBudget = false;

  for (const entry of catalog) {
    const server = byId.get(entry.serverId);
    if (server === undefined || !server.enabled) {
      for (const originalName of entry.toolNames) {
        excluded.push({
          serverId: entry.serverId,
          originalName,
          classification: classifyToolName(originalName),
          reason: 'server-disabled',
        });
      }
      continue;
    }

    const allowed = new Set(server.toolAllowlist);
    const denied = new Set(server.toolDenylist);

    for (const originalName of entry.toolNames) {
      const classification = classifyToolName(originalName);

      if (denied.has(originalName)) {
        excluded.push({ serverId: server.id, originalName, classification, reason: 'denylist' });
        continue;
      }
      if (allowed.size > 0 && !allowed.has(originalName)) {
        excluded.push({ serverId: server.id, originalName, classification, reason: 'allowlist' });
        continue;
      }
      candidates.push({ serverId: server.id, originalName, classification });
    }
  }

  candidates.sort((left, right) => {
    const rank =
      CLASSIFICATION_RANK[left.classification] - CLASSIFICATION_RANK[right.classification];
    if (rank !== 0) return rank;
    if (left.serverId !== right.serverId) return left.serverId.localeCompare(right.serverId);
    return left.originalName.localeCompare(right.originalName);
  });

  const entries: ExposureEntry[] = [];
  const perServerCount = new Map<string, number>();

  for (const candidate of candidates) {
    const server = byId.get(candidate.serverId);
    const used = perServerCount.get(candidate.serverId) ?? 0;
    const perServerLimit = server?.maxExposedTools ?? 20;

    if (entries.length >= globalBudget) {
      overBudget = true;
      excluded.push({ ...candidate, reason: 'budget' });
      continue;
    }
    if (used >= perServerLimit) {
      excluded.push({ ...candidate, reason: 'budget' });
      continue;
    }

    entries.push(candidate);
    perServerCount.set(candidate.serverId, used + 1);
  }

  return { entries, excluded, overBudget };
}
