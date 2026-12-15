import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCoreContainer } from '@product-scout/core';
import { afterEach, describe, expect, it } from 'vitest';

let tempDir: string | undefined;
afterEach(() => {
  if (tempDir !== undefined) rmSync(tempDir, { recursive: true, force: true });
  tempDir = undefined;
});

describe('trend data phase 1 integration', () => {
  it('imports JSON into evidence-backed storage and exposes it through core + market view', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'product-scout-trend-'));
    const core = createCoreContainer({ databasePath: join(tempDir, 'app.db') });
    try {
      const result = core.keywordTrendService.importDocument({
        format: 'json',
        source: { id: 'manual', type: 'user_provided', methodology: 'integration fixture' },
        content: JSON.stringify({
          version: 1,
          series: [
            {
              kind: 'period',
              keyword: 'ceramic mug',
              marketId: 'US',
              points: [
                {
                  periodStart: '2026-01-01T00:00:00.000Z',
                  periodEnd: '2026-01-07T00:00:00.000Z',
                  value: 40,
                },
                {
                  periodStart: '2026-02-01T00:00:00.000Z',
                  periodEnd: '2026-02-07T00:00:00.000Z',
                  value: 80,
                },
              ],
            },
          ],
        }),
      });
      expect(result.status).toBe('ok');
      expect(result.trendObservations.inserted).toBe(2);
      const view = core.keywordTrendService.getMarketView({ marketId: 'US' });
      expect(view.status).toBe('ok');
      expect(view.series).toHaveLength(1);
      const trends = core.keywordTrendService.getKeywordTrends({
        keyword: 'ceramic mug',
        marketId: 'US',
      });
      expect(trends.directions[0]).toMatchObject({
        sourceId: 'manual',
        direction: 'rising',
        unit: 'trendIndex',
      });
      expect(trends.consensus.agreement).toBe('insufficient_data');
      expect(
        core.keywordTrendService.getSeasonality({ keyword: 'ceramic mug', marketId: 'US' }).status,
      ).toBe('insufficient_data');
      expect(core.repositories.keywords.summarizeTrendSources()).toEqual([
        expect.objectContaining({ sourceId: 'manual', pointCount: 2, units: ['trendIndex'] }),
      ]);
    } finally {
      core.close();
    }
  });
});
