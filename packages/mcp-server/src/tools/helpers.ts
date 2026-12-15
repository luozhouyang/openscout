import type { ResearchArtifact, ResearchArtifactKind } from '@product-scout/contracts';
import type { ListingRecord } from '@product-scout/core';
import { z } from 'zod';

import type { McpServices } from '../services.ts';

export type ToolStatus = 'ok' | 'unsupported' | 'not_found' | 'insufficient_data';

export interface ToolBaseResult {
  status: ToolStatus;
  warnings: string[];
  evidenceIds: string[];
}

/** Base output every research tool returns (§13.3 evidence-first contract). */
export function resultSchema<T extends z.ZodRawShape>(shape: T) {
  return z.object({
    status: z.enum(['ok', 'unsupported', 'not_found', 'insufficient_data']),
    warnings: z.array(z.string()),
    evidenceIds: z.array(z.string().min(1)),
    ...shape,
  });
}

export const baseResultSchema = resultSchema({});

export function unsupported(warnings: string[]): ToolBaseResult {
  return { status: 'unsupported', warnings, evidenceIds: [] };
}

export function notFound(message: string): ToolBaseResult {
  return { status: 'not_found', warnings: [message], evidenceIds: [] };
}

export function uniqueStrings(values: Iterable<string | undefined>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed === undefined || trimmed.length === 0 || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

export interface ListingSummary {
  id: string;
  platformId: string;
  externalId: string;
  title: string;
  url: string;
  lastSeenAt: string;
  price?: number;
  currency?: string;
  sellerId?: string;
  category?: string;
}

export function toListingSummary(record: ListingRecord): ListingSummary {
  return {
    id: record.id,
    platformId: record.platformId,
    externalId: record.externalId,
    title: record.title,
    url: record.url,
    lastSeenAt: record.lastSeenAt,
    ...(record.price === undefined ? {} : { price: record.price }),
    ...(record.currency === undefined ? {} : { currency: record.currency }),
    ...(record.sellerId === undefined ? {} : { sellerId: record.sellerId }),
    ...(record.category === undefined ? {} : { category: record.category }),
  };
}

/**
 * Evidence attached to a listing's observation history. Listing rows do not
 * carry evidence themselves; observations are the provenance link.
 */
export function listingEvidenceIds(services: McpServices, listingId: string): string[] {
  return uniqueStrings(
    services.observations.listByListing(listingId).map((observation) => observation.evidenceId),
  );
}

export function listingsEvidenceIds(
  services: McpServices,
  listingIds: readonly string[],
): string[] {
  return uniqueStrings(listingIds.flatMap((listingId) => listingEvidenceIds(services, listingId)));
}

/**
 * Recursively collects `evidenceIds` arrays from a plain analysis result. The
 * engines already attach evidence at every measured value; this keeps the
 * tool-level union complete without re-deriving provenance.
 */
export function collectEvidenceIds(value: unknown, depth = 0): string[] {
  if (depth > 8 || value === null || typeof value !== 'object') {
    return [];
  }
  if (Array.isArray(value)) {
    return uniqueStrings(value.flatMap((entry) => collectEvidenceIds(entry, depth + 1)));
  }
  const record = value as Record<string, unknown>;
  const direct = Array.isArray(record['evidenceIds'])
    ? uniqueStrings(
        record['evidenceIds'].filter((entry): entry is string => typeof entry === 'string'),
      )
    : [];
  return uniqueStrings([
    ...direct,
    ...Object.entries(record).flatMap(([key, entry]) =>
      key === 'evidenceIds' ? [] : collectEvidenceIds(entry, depth + 1),
    ),
  ]);
}

/**
 * Persists a tool's analysis output as a research artifact when the caller
 * supplies a research id and the output carries evidence. Without a research
 * id the tool stays a pure read; evidence-free output is not recorded because
 * the critic would flag every such artifact as an unsupported claim, which can
 * block conclusive publish.
 */
export async function recordArtifact(
  services: McpServices,
  researchId: string | undefined,
  tool: string,
  kind: ResearchArtifactKind,
  scope: Record<string, unknown>,
  output: unknown,
): Promise<ResearchArtifact | undefined> {
  if (researchId === undefined) {
    return undefined;
  }
  const evidenceIds = collectEvidenceIds(output);
  if (evidenceIds.length === 0) {
    return undefined;
  }
  return services.runs.recordArtifact({
    researchId,
    kind,
    // The tool name scopes staleness: a newer read from one tool must not
    // invalidate a different read tool's artifact of the same kind.
    scope: { tool, ...scope },
    output,
    evidenceIds,
    // Missing-data notes are first-class unknowns so the next agent turn
    // sees what the tool could not read, not only coverage-derived gaps.
    unknowns: outputWarnings(output),
  });
}

/** Warning strings a tool attached to its output, used as artifact unknowns. */
export function outputWarnings(output: unknown): string[] {
  if (output === null || typeof output !== 'object' || Array.isArray(output)) {
    return [];
  }
  const warnings = (output as Record<string, unknown>)['warnings'];
  if (!Array.isArray(warnings)) {
    return [];
  }
  return uniqueStrings(
    warnings.filter((warning): warning is string => typeof warning === 'string'),
  );
}

/** Case-insensitive substring match used by local supplier/listing filters. */
export function containsText(value: string | undefined, query: string): boolean {
  if (value === undefined) {
    return false;
  }
  return value.toLowerCase().includes(query.toLowerCase());
}

export function clampLimit(value: number | undefined, fallback: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(max, Math.max(1, Math.floor(value)));
}
