import { CollectResultPayloadSchema } from '@product-scout/contracts';
import type { ProductBackfillKeywordsResult, ResearchTask } from '@product-scout/contracts';
import type { CollectionChunkRecord } from '@product-scout/database';

import type { CollectedKeywordLinkResult } from './product-service.ts';

export interface KeywordBackfillServiceDeps {
  research: { listSearchTasks(): ResearchTask[] };
  chunks: { listByTaskPrefix(taskId: string): CollectionChunkRecord[] };
  products: {
    linkCollectedListings(input: {
      term: string;
      marketId?: string;
      platform: string;
      listingExternalIds: readonly string[];
      dryRun?: boolean;
    }): CollectedKeywordLinkResult;
  };
}

function recordExternalId(record: unknown): string | undefined {
  if (record === null || typeof record !== 'object') return undefined;
  const externalId = (record as { externalId?: unknown }).externalId;
  return typeof externalId === 'string' && externalId.trim().length > 0
    ? externalId.trim()
    : undefined;
}

/**
 * Backfills derived keyword links from historical search collection chunks.
 *
 * Only search-mode tasks are sources; quick/session/review tasks are ignored.
 * The dry-run path performs the same extraction and delegates to the product
 * service with `dryRun: true`, which guarantees nothing is written.
 */
export class KeywordBackfillService {
  constructor(private readonly deps: KeywordBackfillServiceDeps) {}

  backfill(input: { dryRun?: boolean | undefined } = {}): ProductBackfillKeywordsResult {
    const dryRun = input.dryRun === true;
    const tasks = this.deps.research
      .listSearchTasks()
      .filter(
        (task) =>
          task.input.mode === 'search' &&
          !task.id.startsWith('quick:') &&
          !task.id.startsWith('session:'),
      );
    const warnings = new Set<string>();
    const seenListings = new Set<string>();
    const countedKeywordScopes = new Set<string>();
    const totals = {
      tasksScanned: tasks.length,
      tasksWithChunks: 0,
      listingsScanned: 0,
      keywordsCreated: 0,
      linksCreated: 0,
      linksConfirmed: 0,
      linksProposed: 0,
    };

    for (const task of tasks) {
      const taskChunks = this.deps.chunks.listByTaskPrefix(task.id);
      if (taskChunks.length === 0) continue;
      totals.tasksWithChunks += 1;

      const term = task.input.goal.trim();
      if (term.length === 0) {
        warnings.add('empty_search_goal');
        continue;
      }
      const byPlatform = new Map<string, Set<string>>();
      for (const chunk of taskChunks) {
        const parsed = CollectResultPayloadSchema.safeParse(chunk.payload);
        if (!parsed.success) {
          warnings.add('invalid_chunk_payload');
          continue;
        }
        if (parsed.data.action === 'reviews') continue;
        const platform = parsed.data.platform.trim().toLowerCase();
        if (platform.length === 0) {
          warnings.add('missing_platform');
          continue;
        }
        const ids = byPlatform.get(platform) ?? new Set<string>();
        for (const record of parsed.data.records) {
          const externalId = recordExternalId(record);
          if (externalId === undefined) continue;
          ids.add(externalId);
          const key = `${platform}\0${externalId}`;
          if (!seenListings.has(key)) {
            seenListings.add(key);
            totals.listingsScanned += 1;
          }
        }
        byPlatform.set(platform, ids);
      }

      const keywordScope = `${term.replace(/\s+/gu, ' ').toLowerCase()}\0${task.input.marketId?.trim() ?? ''}`;
      for (const [platform, ids] of byPlatform) {
        if (ids.size === 0) continue;
        const stats = this.deps.products.linkCollectedListings({
          term,
          ...(task.input.marketId === undefined ? {} : { marketId: task.input.marketId }),
          platform,
          listingExternalIds: [...ids],
          ...(dryRun ? { dryRun: true } : {}),
        });
        if (stats.keywordsCreated > 0 && !countedKeywordScopes.has(keywordScope)) {
          countedKeywordScopes.add(keywordScope);
          totals.keywordsCreated += 1;
        }
        totals.linksCreated += stats.linksCreated;
        totals.linksConfirmed += stats.linksConfirmed;
        totals.linksProposed += stats.linksProposed;
      }
    }

    return { ...totals, warnings: [...warnings] };
  }
}
