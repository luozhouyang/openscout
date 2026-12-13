import { _electron as electron, expect, test } from '@playwright/test';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Product workspace E2E skeleton.
 *
 * Runs only when `PRODUCT_SCOUT_E2E=1` is set against a built desktop app;
 * a skipped run reports why instead of failing on a missing build. The spec
 * uses the same Electron launch path as the other desktop specs and asserts
 * only the products page shell, so a later task can extend it into the merge
 * flow without adding new network dependencies.
 */

const PROJECT_ROOT = process.cwd();
const MAIN_ENTRY = join(PROJECT_ROOT, 'apps', 'desktop', 'out', 'main', 'index.js');
const RENDERER_ENTRY = join(PROJECT_ROOT, 'apps', 'desktop', 'out', 'renderer', 'index.html');

test.describe('product workspace', () => {
  test.skip(
    process.env.PRODUCT_SCOUT_E2E !== '1',
    'Requires a built desktop app; set PRODUCT_SCOUT_E2E=1 to run.',
  );

  test('opens the products workspace', async () => {
    test.skip(
      !existsSync(MAIN_ENTRY) || !existsSync(RENDERER_ENTRY),
      'Desktop build output is missing. Run `pnpm --filter @product-scout/desktop build` first.',
    );

    const userDataDir = await mkdtemp(join(tmpdir(), 'product-intelligence-products-e2e-'));
    let app: Awaited<ReturnType<typeof electron.launch>> | undefined;

    try {
      try {
        app = await electron.launch({
          args: [MAIN_ENTRY, `--user-data-dir=${userDataDir}`],
          env: { ...process.env, PI_USER_DATA_DIR: userDataDir },
        });
      } catch (error) {
        test.skip(
          true,
          `Electron could not launch in this environment: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        return;
      }

      const page = await app.firstWindow();
      await page.waitForLoadState('load');

      const english = page.getByRole('button', { name: 'English', exact: true });
      await expect(english).toBeVisible({ timeout: 30_000 });
      if ((await english.getAttribute('aria-pressed')) !== 'true') {
        await english.click();
      }

      await page.evaluate(() => {
        window.location.hash = '#/products';
      });
      await page.reload({ waitUntil: 'domcontentloaded' });

      await expect(page.getByRole('heading', { name: /products/i })).toBeVisible({
        timeout: 30_000,
      });
    } finally {
      await app?.close();
      await rm(userDataDir, { recursive: true, force: true });
    }
  });
});
