import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { seedDesktopUserData } from './seed-desktop.ts';

/**
 * Seeded desktop pages E2E.
 *
 * `seed-desktop.ts` writes a throwaway `PI_USER_DATA_DIR` with real persisted
 * rows, so these assertions exercise the list/detail/delete surfaces against
 * data instead of only empty states. The spec never opens a report with the
 * host's default application and never invents metrics: every number checked
 * here comes from the seed helper.
 */

const PROJECT_ROOT = process.cwd();
const MAIN_ENTRY = join(PROJECT_ROOT, 'apps', 'desktop', 'out', 'main', 'index.js');
const RENDERER_ENTRY = join(PROJECT_ROOT, 'apps', 'desktop', 'out', 'renderer', 'index.html');

/** Seeded values owned by `seed-desktop.ts`; kept next to the assertions they justify. */
const SEEDED_REPORT_ID = 'report-e2e';
const SEEDED_REPORT_GENERATED_AT = '2026-12-01T00:00:00.000Z';
const SEEDED_OPPORTUNITY_NAME = 'Botanical Wall Art Print Set';
const SEEDED_EVIDENCE_ID = 'evidence-e2e';
const SEEDED_EVIDENCE_URL = 'https://www.etsy.com/listing/1001';
const SEEDED_OBSERVED_AT = '2026-12-01T00:00:00.000Z';

function desktopRequire(): NodeJS.Require {
  return createRequire(join(PROJECT_ROOT, 'apps', 'desktop', 'package.json'));
}

/**
 * Resolves the Electron executable without requiring the package, because
 * requiring it can trigger an install. `undefined` means "skip", not "fail".
 */
function findElectronExecutable(): string | undefined {
  const resolvers: NodeJS.Require[] = [];
  try {
    resolvers.push(desktopRequire());
  } catch {
    // Fall through to the root resolver below.
  }
  try {
    resolvers.push(createRequire(import.meta.url));
  } catch {
    // Nothing else to try.
  }

  for (const resolver of resolvers) {
    let entry: string;
    try {
      entry = resolver.resolve('electron');
    } catch {
      continue;
    }

    const electronDir = dirname(entry);
    try {
      const relative = readFileSync(join(electronDir, 'path.txt'), 'utf8').trim();
      if (relative.length > 0) {
        const executable = join(electronDir, 'dist', relative);
        if (existsSync(executable)) {
          return executable;
        }
      }
    } catch {
      // No `path.txt`: the postinstall never downloaded the binary.
    }

    const fallbacks =
      process.platform === 'darwin'
        ? ['dist/Electron.app/Contents/MacOS/Electron']
        : process.platform === 'win32'
          ? ['dist/electron.exe']
          : ['dist/electron'];
    for (const fallback of fallbacks) {
      const executable = join(electronDir, fallback);
      if (existsSync(executable)) {
        return executable;
      }
    }
  }

  return undefined;
}

function isUnavailableLaunchError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /ENOENT|Electron failed to install|not found|Missing X server|cannot open display/i.test(
    message,
  );
}

/**
 * Navigate by hash and reload, because route components read their inputs once
 * on mount. Retries the first reload: Electron's initial window can still be
 * settling when the first navigation is issued.
 */
async function goTo(page: Page, hash: string): Promise<void> {
  await page.waitForLoadState('load');
  await page.evaluate((nextHash) => {
    window.location.hash = nextHash;
  }, hash);
  try {
    await page.reload({ waitUntil: 'domcontentloaded' });
  } catch {
    await page.waitForTimeout(250);
    await page.reload({ waitUntil: 'domcontentloaded' });
  }
}

/** The app defaults to Chinese; switch once so selector text is stable. */
async function switchToEnglish(page: Page): Promise<void> {
  const english = page.getByRole('button', { name: 'English', exact: true });
  await expect(english).toBeVisible({ timeout: 30_000 });
  if ((await english.getAttribute('aria-pressed')) !== 'true') {
    await english.click();
  }
  await expect(english).toHaveAttribute('aria-pressed', 'true');
}

function marketCard(page: Page, heading: string) {
  return page
    .locator('[data-slot="card"]')
    .filter({ has: page.getByRole('heading', { name: heading, exact: true }) });
}

test('seeded reports, opportunity and market pages render persisted data', async () => {
  test.setTimeout(120_000);

  if (!existsSync(MAIN_ENTRY) || !existsSync(RENDERER_ENTRY)) {
    test.skip(
      true,
      'Desktop build output is missing. Run `pnpm --filter @product-scout/desktop build` first.',
    );
    return;
  }

  const executablePath = findElectronExecutable();
  if (executablePath === undefined) {
    test.skip(
      true,
      'Electron binary is unavailable (postinstall did not download it); skipping the live Electron E2E.',
    );
    return;
  }

  const userDataDir = await mkdtemp(join(tmpdir(), 'product-intelligence-seeded-pages-e2e-'));
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  const pageErrors: string[] = [];

  try {
    const seed = await seedDesktopUserData(userDataDir);

    try {
      app = await electron.launch({
        executablePath,
        args: [MAIN_ENTRY, `--user-data-dir=${userDataDir}`],
        env: { ...process.env, PI_USER_DATA_DIR: userDataDir },
      });
    } catch (error) {
      if (isUnavailableLaunchError(error)) {
        test.skip(
          true,
          `Electron could not launch in this environment: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        return;
      }
      throw error;
    }

    const page = await app.firstWindow();
    page.on('pageerror', (error) => {
      pageErrors.push(error.stack ?? error.message);
    });

    await expect(page).toHaveTitle('Product Intelligence', { timeout: 30_000 });
    await switchToEnglish(page);

    // Reports: the seeded markdown record shows its format, generated time and
    // real file path. Opening it would launch the host's default application,
    // so this spec only asserts the control exists.
    await goTo(page, '#/reports');
    await expect(page.getByRole('heading', { name: 'Reports', exact: true })).toBeVisible();

    const reportList = page.getByRole('list', { name: 'Reports', exact: true });
    const reportRow = reportList.getByRole('listitem').filter({ hasText: SEEDED_REPORT_ID });
    await expect(reportRow).toHaveCount(1);
    await expect(reportRow.getByText('Markdown', { exact: true })).toBeVisible();

    const expectedGeneratedAt = await page.evaluate(
      (iso) => new Date(iso).toLocaleString(),
      SEEDED_REPORT_GENERATED_AT,
    );
    await expect(reportRow.getByText(expectedGeneratedAt, { exact: true })).toBeVisible();
    await expect(reportRow.getByText(seed.reportPath, { exact: true })).toBeVisible();
    await expect(reportRow.getByRole('button', { name: 'Open', exact: true })).toBeVisible();

    await reportRow.getByRole('button', { name: 'Delete', exact: true }).click();
    await reportRow.getByRole('button', { name: 'Confirm delete', exact: true }).click();
    await expect(page.getByText('No reports yet', { exact: true })).toBeVisible({
      timeout: 30_000,
    });
    await expect(reportList).toHaveCount(0);
    expect(existsSync(seed.reportPath)).toBe(false);

    // Discovery: the seeded opportunity opens the six-tab detail panel and its
    // overview reports persisted score/coverage rather than a placeholder.
    await goTo(page, '#/discovery/opportunities');
    await expect(
      page.getByRole('heading', { name: 'Opportunity Explorer', exact: true }),
    ).toBeVisible();

    const opportunityRow = page.getByRole('row', {
      name: `Open ${SEEDED_OPPORTUNITY_NAME}`,
      exact: true,
    });
    await expect(opportunityRow).toBeVisible();
    await expect(opportunityRow.getByText(SEEDED_OPPORTUNITY_NAME, { exact: true })).toBeVisible();
    await opportunityRow.click();

    const detail = page.getByRole('region', { name: 'Opportunity detail', exact: true });
    await expect(
      detail.getByRole('heading', { name: SEEDED_OPPORTUNITY_NAME, exact: true }),
    ).toBeVisible();

    for (const tab of [
      'Overview',
      'Customer',
      'Market',
      'Competition',
      'Profitability',
      'Entry Strategy',
    ]) {
      await expect(detail.getByRole('tab', { name: tab, exact: true })).toBeVisible();
    }

    // The seeded opportunity stores a total score of 78 and three of five
    // dimensions, so coverage is 60% — persisted data, not an invented value.
    await expect(detail.getByText('Total score', { exact: true }).first()).toBeVisible();
    await expect(detail.getByText('78', { exact: true }).first()).toBeVisible();
    await expect(detail.getByText('Coverage', { exact: true })).toBeVisible();
    await expect(detail.getByText('60%', { exact: true })).toBeVisible();

    // The demand dimension links the seeded evidence; opening it must load the
    // persisted source record inside the drawer.
    await detail
      .getByRole('button', {
        name: 'Demand Evidence',
        exact: true,
      })
      .click();

    const drawer = page.locator('[data-slot="sheet-content"]');
    await expect(drawer).toBeVisible();
    await expect(
      drawer.getByRole('list', { name: 'Evidence list' }).getByText(SEEDED_EVIDENCE_ID, {
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      drawer.getByRole('link', { name: SEEDED_EVIDENCE_URL, exact: true }),
    ).toBeVisible();
    await expect(drawer.locator(`time[datetime="${SEEDED_OBSERVED_AT}"]`).first()).toBeVisible();
    await expect(drawer.getByText('$24.50', { exact: true })).toBeVisible();
    await expect(drawer.getByText('24.50', { exact: true })).toBeVisible();

    await drawer.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(drawer).toBeHidden();

    // Market overview: counts come from the seeded USD listing and US keyword.
    // The sales card must stay unavailable instead of showing a fabricated 0.
    // The overview is a sub-tab of discovery's "Market & trends" tab now; the
    // old standalone `#/market/overview` route is gone.
    await goTo(page, '#/discovery/market?tab=overview');
    await expect(page.getByRole('heading', { name: 'Discovery', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Market & trends', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page.getByRole('tab', { name: 'Overview', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(marketCard(page, 'Listings').locator('[data-slot="card-content"] p')).toHaveText(
      '1',
    );
    await expect(marketCard(page, 'Sellers').locator('[data-slot="card-content"] p')).toHaveText(
      '1',
    );
    await expect(marketCard(page, 'Keywords').locator('[data-slot="card-content"] p')).toHaveText(
      '1',
    );
    await expect(
      marketCard(page, 'Estimated sales').locator('[data-slot="card-content"] p'),
    ).toHaveText('Estimated sales unavailable');

    // Trend: four persisted observations plot as a real chart; an empty state
    // would be the only honest alternative, never a flat zero line.
    await goTo(page, '#/discovery/market?tab=trend');
    await expect(page.getByRole('heading', { name: 'Discovery', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Market & trends', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page.getByRole('tab', { name: 'Demand trends', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page.getByText('4 observations', { exact: true })).toBeVisible();
    await expect(page.getByText('1 keyword', { exact: true })).toBeVisible();
    await expect(page.getByRole('img', { name: 'Keyword trend line chart' })).toBeVisible();
    await expect(page.getByText('No trend observations yet', { exact: true })).toHaveCount(0);

    expect(pageErrors, `Uncaught renderer errors:\n${pageErrors.join('\n')}`).toEqual([]);
  } finally {
    if (app !== undefined) {
      await app.close().catch(() => undefined);
    }
    await rm(userDataDir, { recursive: true, force: true });
  }
});
