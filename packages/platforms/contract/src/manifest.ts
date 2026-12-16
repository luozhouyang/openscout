import type { PlatformId, PlatformKind } from './platform-id.ts';
import type { PlatformOperation } from './operations.ts';

export type PlatformTransport = 'http' | 'page';

export interface RouteRule {
  transport: PlatformTransport;
  priority: number;
  fallback?: boolean;
}

export interface PlatformManifest {
  id: PlatformId;
  name: string;
  kind: PlatformKind;
  hosts: string[];
  matches: string[];
  pageKinds?: string[];
  capabilities: Partial<Record<PlatformOperation, boolean>>;
  routes: Partial<Record<PlatformOperation, RouteRule[]>>;
  extractorVersion: string;
}

export function resolveRoute(
  manifest: PlatformManifest,
  operation: PlatformOperation,
  requested?: PlatformTransport | 'auto',
): PlatformTransport | undefined {
  const rules = manifest.routes[operation] ?? [];
  if (requested && requested !== 'auto') {
    return rules.some((rule) => rule.transport === requested) ? requested : undefined;
  }
  const sorted = [...rules].sort((a, b) => a.priority - b.priority);
  return sorted[0]?.transport;
}
