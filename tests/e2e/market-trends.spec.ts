import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { switchToEnglish } from './locale.ts';
import { seedDesktopUserData } from './seed-desktop.ts';

/**
 * Market trend scoping E2E.
 *
 * The demand trends view lives in the discovery page's "Market & trends" tab
 * (`#/discovery/market?tab=trend`); the old standalone `#/market/trend` route
 * is gone. `market.getTrends` must plot only the selected market's tagged
 * keywords. The seed helper writes a US keyword with four trend points and a DE
 * keyword with two, so switching the market selector from US to DE must replace
 * the series (4 observations → 2) instead of relabelling the other market's
 * data. Every number asserted here comes from the seed helper; nothing is
 * invented.
 */

const PROJECT_ROOT = process.cwd();
const MAIN_ENTRY = join(PROJECT_ROOT, 'apps', 'desktop', 'out', 'main', 'index.js');
const RENDERER_ENTRY = join(PROJECT_ROOT, 'apps', 'desktop', 'out', 'renderer', 'index.html');

/** Seeded observation counts owned by `seed-desktop.ts`. */
const US_OBSERVATIONS = '4 observations';
const DE_OBSERVATIONS = '2 observations';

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

test('market trend data is scoped to the selected market', async () => {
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

  const userDataDir = await mkdtemp(join(tmpdir(), 'product-intelligence-market-trends-e2e-'));
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  const pageErrors: string[] = [];

  try {
    await seedDesktopUserData(userDataDir);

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

    const selector = page.getByRole('group', { name: 'Select market', exact: true });
    const usButton = selector.getByRole('button').filter({ hasText: 'United States' });
    const deButton = selector.getByRole('button').filter({ hasText: 'Germany' });

    // The default market is US: only its four persisted observations plot.
    await expect(usButton).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText(US_OBSERVATIONS, { exact: true })).toBeVisible();
    await expect(page.getByText('1 keyword', { exact: true })).toBeVisible();
    await expect(page.getByRole('img', { name: 'Keyword trend line chart' })).toBeVisible();
    await expect(page.getByText('No trend observations yet', { exact: true })).toHaveCount(0);

    // Switching to DE replaces the series with Germany's two observations; the
    // US count must not linger, which would mean cross-market leakage.
    await deButton.click();
    await expect(deButton).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText(DE_OBSERVATIONS, { exact: true })).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByText('1 keyword', { exact: true })).toBeVisible();
    // Exactly one market stays selected; the merged tab has no per-route header,
    // so the pressed selector is the market-scoping signal to assert.
    await expect(usButton).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByText(US_OBSERVATIONS, { exact: true })).toHaveCount(0);
    await expect(page.getByText('No trend observations yet', { exact: true })).toHaveCount(0);

    expect(pageErrors, `Uncaught renderer errors:\n${pageErrors.join('\n')}`).toEqual([]);
  } finally {
    if (app !== undefined) {
      await app.close().catch(() => undefined);
    }
    await rm(userDataDir, { recursive: true, force: true });
  }
});
