import { desc } from 'drizzle-orm';

import type { DiscoveryRunSummary } from '@product-scout/contracts';

import type { DatabaseClient } from '../client.ts';
import { discoveryRuns } from '../schema/index.ts';
import { parseJson } from './json.ts';

/** Persistence for manual discovery run summaries; latest wins by time then id. */
export class DiscoveryRunRepository {
  constructor(private readonly db: DatabaseClient) {}

  save(input: DiscoveryRunSummary): void {
    this.db
      .insert(discoveryRuns)
      .values({
        id: input.runId,
        discoveredAt: input.discoveredAt,
        scopeJson: JSON.stringify(input.scope),
        statsJson: JSON.stringify(input.stats),
        warningsJson: JSON.stringify(input.warnings),
        nicheIdsJson: JSON.stringify(input.nicheIds),
        createdAt: new Date().toISOString(),
      })
      .onConflictDoNothing()
      .run();
  }

  findLatest(): DiscoveryRunSummary | undefined {
    const row = this.db
      .select()
      .from(discoveryRuns)
      .orderBy(desc(discoveryRuns.discoveredAt), desc(discoveryRuns.id))
      .limit(1)
      .get();
    if (row === undefined) return undefined;
    return {
      runId: row.id,
      discoveredAt: row.discoveredAt,
      scope: parseJson(row.scopeJson, {
        listingCount: 0,
        evidenceCoverage: 0,
        localCorpusOnly: true,
      }),
      stats: parseJson(row.statsJson, {
        listingsScanned: 0,
        listingsWithEvidence: 0,
        clusters: 0,
        productLinksAdded: 0,
      }),
      warnings: parseJson<string[]>(row.warningsJson, []),
      nicheIds: parseJson<string[]>(row.nicheIdsJson, []),
    };
  }
}
