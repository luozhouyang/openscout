import { expect, test } from '@playwright/test';

import {
  formatProbeReport,
  runProbe,
  searchUrl,
  type MarketplaceProbeReport,
  type ProbePlatform,
} from '../../tools/marketplace-probe/probe.ts';

/**
 * Live marketplace probe test.
 *
 * Opt-in only: without `LIVE_PROBE=1` every test is skipped before any browser
 * or network access, so the default and CI suites stay offline. With the flag
 * set, this opens the real Etsy/Temu search page in a fresh headless context
 * and extracts it through the extension adapter (via tools/marketplace-probe).
 *
 * Environment:
 *   LIVE_PROBE=1
 *   LIVE_PROBE_PLATFORM=etsy|temu|both   (defaults to both)
 *   LIVE_PROBE_QUERY=ceramic mug         (defaults to ceramic mug)
 *   LIVE_PROBE_SCROLL=1                  (default: 1, max 6)
 *   LIVE_PROBE_MIN_ITEMS=3               (default: 3)
 */

const LIVE_ENABLED = process.env['LIVE_PROBE'] === '1';
const QUERY = process.env['LIVE_PROBE_QUERY']?.trim() || 'ceramic mug';
const PARSED_MIN_ITEMS = Number.parseInt(process.env['LIVE_PROBE_MIN_ITEMS'] ?? '3', 10);
const MIN_ITEMS = Number.isInteger(PARSED_MIN_ITEMS) && PARSED_MIN_ITEMS > 0 ? PARSED_MIN_ITEMS : 3;
const SCROLL = Number.parseInt(process.env['LIVE_PROBE_SCROLL'] ?? '1', 10);

interface PlatformSelection {
  platforms: ProbePlatform[];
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
    error: `LIVE_PROBE_PLATFORM must be etsy, temu or both (received "${raw ?? ''}")`,
  };
}

const selection = parsePlatformSelection(process.env['LIVE_PROBE_PLATFORM']);

function blockDescription(report: MarketplaceProbeReport): string {
  const status = report.page.documentStatus ?? 'unknown status';
  return `blocked=${report.blocked ?? 'none'} http=${status} finalUrl=${report.finalUrl} title=${report.page.title ?? ''}`;
}

test.describe('marketplace live probe', () => {
  test.describe.configure({ mode: 'serial', timeout: 180_000 });
  test.skip(
    !LIVE_ENABLED,
    'Live marketplace probe is opt-in. Set LIVE_PROBE=1 (optionally LIVE_PROBE_PLATFORM/LIVE_PROBE_QUERY) to run it; the default suite stays offline.',
  );

  test('uses a valid platform selection', () => {
    expect(selection.error).toBeUndefined();
    expect(selection.platforms.length).toBeGreaterThan(0);
  });

  for (const platform of selection.platforms) {
    test(`${platform}: "${QUERY}" search yields at least ${MIN_ITEMS} listings with required fields`, async () => {
      const url = searchUrl(platform, QUERY);
      const report = await runProbe({
        platform,
        url,
        scroll: Number.isInteger(SCROLL) ? Math.min(Math.max(SCROLL, 0), 6) : 1,
      });

      // Always print the report so a CI failure carries the observed URL,
      // status and field coverage.
      console.log(formatProbeReport(report));

      expect(report.readable, `unreadable page: ${blockDescription(report)}`).toBe(true);
      expect(report.blocked, blockDescription(report)).toBeUndefined();
      expect(report.page.type, 'detected page type').toBe('search');
      expect(report.items, `live ${platform} search item count`).toBeGreaterThanOrEqual(MIN_ITEMS);

      // Every emitted listing must be joinable and displayable.
      expect(report.coverage.id.count, `${platform} listing ids`).toBe(report.items);
      expect(report.coverage.title.count, `${platform} listing titles`).toBe(report.items);
      expect(report.coverage.url.count, `${platform} listing urls`).toBe(report.items);

      // At least one record must carry the commerce fields; individual cards
      // can legitimately omit a rating or review count.
      expect(report.coverage.price.count, `${platform} listings with price`).toBeGreaterThan(0);
      expect(report.coverage.currency.count, `${platform} listings with currency`).toBeGreaterThan(
        0,
      );
      expect(report.coverage.image.count, `${platform} listings with image`).toBeGreaterThan(0);
      expect(report.completeness, `${platform} adapter completeness`).toBeGreaterThan(0);
    });
  }
});
