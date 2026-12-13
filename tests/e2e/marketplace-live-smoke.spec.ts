import { expect, test } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import {
  MarketplaceChainUnavailableError,
  startMarketplaceChainHarness,
  type CapturedPage,
  type DbSnapshot,
  type MarketplaceChainHarness,
  type SearchTaskRun,
} from './marketplace-chain-harness.ts';
import { externalIdsOf } from './marketplace-fixture-ids.ts';
import type { FixturePlatform } from './fixtures-server.ts';

/**
 * Live Etsy/Temu smoke test.
 *
 * This is the only spec that reaches the real marketplaces. It stays opt-in so
 * the default suite remains offline: it runs only with
 * `PI_LIVE_MARKETPLACE=1`. It collects exactly one search page through the real
 * CollectionService/extension chain and writes HTML/JSON failure artifacts to
 * `artifacts/live-smoke/` so a layout change or login wall can be inspected.
 *
 * Required environment:
 *   PI_LIVE_MARKETPLACE=1
 *   PI_LIVE_PLATFORM=etsy|temu|both   (defaults to both)
 *   PI_LIVE_QUERY=<search terms>      (optional)
 */

const LIVE_ENABLED = process.env['PI_LIVE_MARKETPLACE'] === '1';
const LIVE_QUERY = process.env['PI_LIVE_QUERY']?.trim();
const DEFAULT_QUERIES: Record<FixturePlatform, string> = {
  etsy: 'wall art print',
  temu: 'ceramic mug',
  // Amazon is not selectable in this live smoke yet; the key keeps the map
  // total until the reviews login gate is lifted.
  amazon: 'ceramic mug',
};

interface PlatformSelection {
  platforms: FixturePlatform[];
  error?: string;
}

function parsePlatformSelection(raw: string | undefined): PlatformSelection {
  const value = (raw ?? 'both').trim().toLowerCase();
  if (value === '' || value === 'both') {
    return { platforms: ['etsy', 'temu'] };
  }
  if (value === 'etsy' || value === 'temu') {
    return { platforms: [value] };
  }
  return {
    platforms: [],
    error: `PI_LIVE_PLATFORM must be etsy, temu or both (received "${raw ?? ''}")`,
  };
}

const selection = parsePlatformSelection(process.env['PI_LIVE_PLATFORM']);

let harness: MarketplaceChainHarness | undefined;
let unavailable: string | undefined;

test.describe('marketplace live smoke', () => {
  test.describe.configure({ mode: 'serial', timeout: 180_000 });
  test.skip(
    !LIVE_ENABLED,
    'Live marketplace smoke is opt-in. Set PI_LIVE_MARKETPLACE=1 (and optionally PI_LIVE_PLATFORM/PI_LIVE_QUERY) to run it; the default suite stays offline.',
  );

  test.beforeAll(async () => {
    if (!LIVE_ENABLED) {
      return;
    }
    try {
      harness = await startMarketplaceChainHarness({ fixtureRouting: false });
    } catch (error) {
      if (error instanceof MarketplaceChainUnavailableError) {
        unavailable = error.message;
        return;
      }
      throw error;
    }
  });

  test.afterAll(async () => {
    await harness?.close();
    harness = undefined;
  });

  test.beforeEach(() => {
    if (unavailable !== undefined) {
      test.skip(true, unavailable);
    }
  });

  test('uses a valid PI_LIVE_PLATFORM selection', () => {
    expect(selection.error).toBeUndefined();
    expect(selection.platforms.length).toBeGreaterThan(0);
  });

  for (const platform of selection.platforms) {
    test(`${platform}: one search page yields at least three persisted listings`, async () => {
      const active = requireHarness();
      const query =
        LIVE_QUERY !== undefined && LIVE_QUERY.length > 0 ? LIVE_QUERY : DEFAULT_QUERIES[platform];
      let run: SearchTaskRun | undefined;

      try {
        // `maxPages: 1` is the real "one search page" cap; `maxItems` only
        // bounds a runaway first page and must stay above the minimum record
        // assertion.
        run = await active.runSearchTask(platform, query, { maxItems: 20, maxPages: 1 });
        if (run.status !== 'completed') {
          throw new Error(
            `Live ${platform} search ended as ${run.status}: ${run.error ?? 'no step error'}`,
          );
        }

        expect(
          run.records.length,
          `live ${platform} search should return at least 3 products on one page`,
        ).toBeGreaterThanOrEqual(3);

        for (const record of run.records) {
          const value =
            typeof record === 'object' && record !== null
              ? (record as Record<string, unknown>)
              : undefined;
          const title = value?.['title'];
          const url = value?.['url'];
          expect(typeof title, `${platform} record title`).toBe('string');
          expect((title as string).trim().length).toBeGreaterThan(0);
          expect(typeof url, `${platform} record url`).toBe('string');
          expect((url as string).trim().length).toBeGreaterThan(0);
        }

        const ids = externalIdsOf(run.records);
        const db = active.readDb();
        const persisted = new Set(
          db.listings
            .filter((listing) => listing.platformId === platform)
            .map((listing) => listing.externalId),
        );
        for (const externalId of ids) {
          expect(persisted.has(externalId), `${platform} listing ${externalId} persisted`).toBe(
            true,
          );
        }

        const chunks = db.chunks.filter((chunk) => chunk.taskId === run?.extensionTaskId);
        expect(chunks.length).toBeGreaterThan(0);
        expect(chunks.every((chunk) => chunk.processedAt !== null)).toBe(true);
      } catch (error) {
        await writeFailureArtifact(active, platform, query, run, error).catch(() => undefined);
        throw error;
      }
    });
  }
});

function requireHarness(): MarketplaceChainHarness {
  if (harness === undefined) {
    throw new Error(unavailable ?? 'The marketplace chain harness was not started');
  }
  return harness;
}

async function writeFailureArtifact(
  active: MarketplaceChainHarness,
  platform: FixturePlatform,
  query: string,
  run: SearchTaskRun | undefined,
  error: unknown,
): Promise<void> {
  const directory = resolve(process.cwd(), 'artifacts', 'live-smoke');
  await mkdir(directory, { recursive: true });

  const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
  const base = `${stamp}-${platform}`;
  const pages: CapturedPage[] = await active.capturedPages().catch(() => []);
  await Promise.all(
    pages.map((page, index) =>
      writeFile(join(directory, `${base}-page-${index + 1}.html`), page.html, 'utf8').catch(
        () => undefined,
      ),
    ),
  );

  const snapshot: DbSnapshot | { error: string } = (() => {
    try {
      return active.readDb();
    } catch (readError) {
      return { error: readError instanceof Error ? readError.message : String(readError) };
    }
  })();

  await writeFile(
    join(directory, `${base}.json`),
    JSON.stringify(
      {
        recordedAt: new Date().toISOString(),
        platform,
        query,
        livePlatform: process.env['PI_LIVE_PLATFORM'] ?? 'both',
        error:
          error instanceof Error
            ? { name: error.name, message: error.message, stack: error.stack }
            : { message: String(error) },
        run: run === undefined ? undefined : { ...run, records: run.records.slice(0, 20) },
        documents: pages.map((page) => ({ url: page.url, status: page.status })),
        database: snapshot,
      },
      null,
      2,
    ),
    'utf8',
  );
}
