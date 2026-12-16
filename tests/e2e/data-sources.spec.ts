import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { seedDesktopUserData } from './seed-desktop.ts';

/**
 * Data Sources settings CRUD over the built desktop app.
 *
 * The user-data directory is seeded with `seed-desktop.ts`, so the list starts
 * from the same SQLite database the app uses at runtime. Every record is typed
 * into the real form; the config payload is validated as JSON by the renderer
 * before `dataSources.save` is called.
 *
 * The spec skips (never fails) when the desktop build output or the Electron
 * binary is unavailable, matching the other Electron E2E specs.
 */

const PROJECT_ROOT = process.cwd();
const MAIN_ENTRY = join(PROJECT_ROOT, 'apps', 'desktop', 'out', 'main', 'index.js');
const RENDERER_ENTRY = join(PROJECT_ROOT, 'apps', 'desktop', 'out', 'renderer', 'index.html');

const NEW_SOURCE_NAME = 'E2E Data Source';
const RENAMED_SOURCE_NAME = 'E2E Data Source Renamed';
const SOURCE_TYPE = 'marketplace';
const CONFIG_JSON = '{"endpoint":"https://example.com/e2e","batchSize":5}';

function desktopRequire(): NodeJS.Require {
  return createRequire(join(PROJECT_ROOT, 'apps', 'desktop', 'package.json'));
}

/**
 * True when the Electron package resolves to a downloaded binary. Playwright
 * launches the package-resolved binary itself; this only decides between
 * "skip" and "run", it never installs anything.
 */
function isElectronAvailable(): boolean {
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
      if (relative.length > 0 && existsSync(join(electronDir, 'dist', relative))) {
        return true;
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
    if (fallbacks.some((fallback) => existsSync(join(electronDir, fallback)))) {
      return true;
    }
  }

  return false;
}

function isUnavailableLaunchError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /ENOENT|Electron failed to install|not found|Missing X server|cannot open display/i.test(
    message,
  );
}

/** Reload the renderer, retrying the startup reload that Electron can abort. */
async function reloadPage(page: Page): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      await page.reload({ waitUntil: 'domcontentloaded' });
      return;
    } catch (error) {
      lastError = error;
      await page.waitForTimeout(250 * (attempt + 1));
    }
  }
  throw lastError;
}

/** Hash navigation followed by a reload, so the route mounts as a deep link. */
async function goTo(page: Page, hash: string): Promise<void> {
  await page.waitForLoadState('load');
  await page.evaluate((nextHash) => {
    window.location.hash = nextHash;
  }, hash);
  await reloadPage(page);
}

/** The app persists its locale in localStorage, so set it before reloading. */
async function switchToEnglish(page: Page): Promise<void> {
  await page.waitForLoadState('load');
  await page.locator('h1').first().waitFor({ state: 'visible', timeout: 30_000 });
  await page.evaluate(() => {
    window.localStorage.setItem('pi.locale', 'en');
  });
  await reloadPage(page);
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible({ timeout: 30_000 });
}

test('creates, edits and deletes a data source', async () => {
  test.setTimeout(180_000);

  if (!existsSync(MAIN_ENTRY) || !existsSync(RENDERER_ENTRY)) {
    test.skip(
      true,
      'Desktop build output is missing. Run `pnpm --filter @openscout/desktop build` first.',
    );
    return;
  }

  if (!isElectronAvailable()) {
    test.skip(
      true,
      'Electron binary is unavailable (postinstall did not download it); skipping the live Electron E2E.',
    );
    return;
  }

  const userDataDir = await mkdtemp(join(tmpdir(), 'openscout-data-sources-e2e-'));
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  const pageErrors: string[] = [];

  try {
    const seed = await seedDesktopUserData(userDataDir);

    try {
      app = await electron.launch({
        args: [MAIN_ENTRY, `--user-data-dir=${seed.userDataDir}`],
        env: { ...process.env, PI_USER_DATA_DIR: seed.userDataDir },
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
      pageErrors.push(error.message);
    });

    await expect(page).toHaveTitle('OpenScout', { timeout: 30_000 });
    await switchToEnglish(page);

    await goTo(page, '#/settings/data-sources');
    await expect(page.getByRole('heading', { name: 'Data Sources', exact: true })).toBeVisible();
    await expect(page.getByText('No data sources configured')).toBeVisible({ timeout: 30_000 });

    // Add a source through the form, including a JSON config payload.
    await page.getByRole('button', { name: 'Add source', exact: true }).click();
    await page.locator('#data-source-name').fill(NEW_SOURCE_NAME);
    await page.locator('#data-source-source-type').selectOption(SOURCE_TYPE);
    await page.locator('#data-source-config').fill(CONFIG_JSON);
    await page.getByRole('button', { name: 'Save source', exact: true }).click();

    await expect(page.getByText(`${NEW_SOURCE_NAME} saved.`)).toBeVisible({ timeout: 30_000 });
    const createdCard = page.locator('[data-slot="card"]').filter({ hasText: NEW_SOURCE_NAME });
    await expect(createdCard).toHaveCount(1, { timeout: 30_000 });
    await expect(createdCard.getByText(SOURCE_TYPE, { exact: true })).toBeVisible();
    await expect(createdCard.getByText('Enabled', { exact: true })).toBeVisible();
    await expect(createdCard.getByText(/"endpoint":"https:\/\/example\.com\/e2e"/)).toBeVisible();

    // Edit the name and disable it; the stored config must survive unchanged.
    await page.getByRole('button', { name: `Edit ${NEW_SOURCE_NAME}`, exact: true }).click();
    await expect(page.locator('#data-source-name')).toHaveValue(NEW_SOURCE_NAME);
    await expect(page.locator('#data-source-config')).toHaveValue(
      JSON.stringify(JSON.parse(CONFIG_JSON), null, 2),
    );
    await page.locator('#data-source-name').fill(RENAMED_SOURCE_NAME);
    await page.locator('#data-source-enabled').uncheck();
    await page.getByRole('button', { name: 'Save source', exact: true }).click();

    await expect(page.getByText(`${RENAMED_SOURCE_NAME} saved.`)).toBeVisible({ timeout: 30_000 });
    const renamedCard = page.locator('[data-slot="card"]').filter({ hasText: RENAMED_SOURCE_NAME });
    await expect(renamedCard).toHaveCount(1, { timeout: 30_000 });
    await expect(renamedCard.getByText('Disabled', { exact: true })).toBeVisible();
    await expect(renamedCard.getByText(/"endpoint":"https:\/\/example\.com\/e2e"/)).toBeVisible();
    await expect(page.getByText(NEW_SOURCE_NAME, { exact: true })).toHaveCount(0);

    // Delete with the two-step confirmation.
    await page.getByRole('button', { name: `Delete ${RENAMED_SOURCE_NAME}`, exact: true }).click();
    await expect(page.getByText('Delete data source?')).toBeVisible();
    await page
      .getByRole('button', { name: `Confirm delete ${RENAMED_SOURCE_NAME}`, exact: true })
      .click();

    await expect(page.getByText(`${RENAMED_SOURCE_NAME} deleted.`)).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByText(RENAMED_SOURCE_NAME, { exact: true })).toHaveCount(0);
    await expect(page.getByText('No data sources configured')).toBeVisible({ timeout: 30_000 });

    expect(pageErrors, `Uncaught page errors: ${pageErrors.join(' | ')}`).toEqual([]);
  } finally {
    if (app !== undefined) {
      await app.close().catch(() => undefined);
    }
    await rm(userDataDir, { recursive: true, force: true });
  }
});
