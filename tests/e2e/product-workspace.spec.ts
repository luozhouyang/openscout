import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { switchToEnglish } from './locale.ts';
import { seedDesktopUserData } from './seed-desktop.ts';

/**
 * Product workspace acceptance E2E.
 *
 * The spec seeds the same persisted database the other desktop specs use, then
 * promotes the seeded opportunity through the supported "Promote to product"
 * action. A promoted product has no keywords, competitors or own reviews yet,
 * so the demand tab must explain the data gap instead of rendering zeroes.
 * Nothing here inserts product rows directly or fabricates an analysis.
 *
 * Runs only when `PRODUCT_SCOUT_E2E=1` is set against a built desktop app;
 * a skipped run reports why instead of failing on a missing build. The
 * Electron binary is resolved without requiring the package, because that can
 * trigger an install; a missing binary skips instead of failing.
 */

const PROJECT_ROOT = process.cwd();
const MAIN_ENTRY = join(PROJECT_ROOT, 'apps', 'desktop', 'out', 'main', 'index.js');
const RENDERER_ENTRY = join(PROJECT_ROOT, 'apps', 'desktop', 'out', 'renderer', 'index.html');
const SEEDED_OPPORTUNITY_NAME = 'Botanical Wall Art Print Set';
const PRODUCT_NAME = SEEDED_OPPORTUNITY_NAME;

function desktopRequire(): NodeJS.Require {
  return createRequire(join(PROJECT_ROOT, 'apps', 'desktop', 'package.json'));
}

/** Resolves Electron without requiring it, so a missing binary becomes a skip. */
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

/** Navigate by hash and reload so the routed page mounts like a real deep link. */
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

test.describe('product workspace', () => {
  test.skip(
    process.env.PRODUCT_SCOUT_E2E !== '1',
    'Requires a built desktop app; set PRODUCT_SCOUT_E2E=1 to run.',
  );

  test('product detail shows analysis warnings instead of zeroes', async () => {
    test.setTimeout(180_000);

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

    const userDataDir = await mkdtemp(join(tmpdir(), 'product-intelligence-products-e2e-'));
    let app: Awaited<ReturnType<typeof electron.launch>> | undefined;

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
      await expect(page).toHaveTitle('Product Intelligence', { timeout: 30_000 });
      await switchToEnglish(page);

      await goTo(page, '#/products');
      await expect(page.getByRole('heading', { name: 'Products', exact: true })).toBeVisible();

      // Promote the seeded opportunity through the real UI action; the new
      // product therefore starts without keywords or reviews by construction.
      await goTo(page, '#/discovery/opportunities');
      await expect(
        page.getByRole('heading', { name: 'Opportunity Explorer', exact: true }),
      ).toBeVisible();
      const opportunityRow = page.getByRole('row', {
        name: `Open ${SEEDED_OPPORTUNITY_NAME}`,
        exact: true,
      });
      await expect(opportunityRow).toBeVisible();
      await opportunityRow.click();

      const detail = page.getByRole('region', { name: 'Opportunity detail', exact: true });
      const promote = detail.getByRole('button', { name: 'Promote to product', exact: true });
      await expect(promote).toBeVisible();
      await promote.click();

      let productHash = '';
      await expect
        .poll(
          async () => {
            productHash = await page.evaluate(() => window.location.hash);
            return productHash;
          },
          { timeout: 30_000 },
        )
        .toMatch(/^#\/products\/[^/?]+/);

      const productId = decodeURIComponent(
        productHash.replace(/^#\/products\//, '').split('?')[0] ?? '',
      );
      expect(productId.length).toBeGreaterThan(0);

      await goTo(page, `#/products/${productId}`);
      await expect(page.getByRole('heading', { name: PRODUCT_NAME, exact: true })).toBeVisible({
        timeout: 30_000,
      });

      await page.getByRole('tab', { name: 'Demand & trends', exact: true }).click();

      await expect(
        page.getByText('Confirm product keywords to enable demand analysis', { exact: true }),
      ).toBeVisible({ timeout: 30_000 });
      await expect(
        page.getByText('No own listings are attached; demand and review signals are unavailable.', {
          exact: true,
        }),
      ).toBeVisible();
      // An honest empty analysis: no zero-valued metric cards and no fabricated
      // search-demand card.
      await expect(page.getByText(/^0$/)).toHaveCount(0);
      await expect(page.getByText('Search demand', { exact: true })).toHaveCount(0);
    } finally {
      await app?.close().catch(() => undefined);
      await rm(userDataDir, { recursive: true, force: true });
    }
  });
});
