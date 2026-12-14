import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { switchToEnglish } from './locale.ts';

/**
 * Data collection workspace acceptance E2E.
 *
 * The spec opens `#/collection` as a real deep link and exercises the
 * marketplace form's local validation only: an empty keyword and an
 * unsupported listing link are rejected before any IPC call, so nothing here
 * creates a task or fabricates collection data. The social tab is checked for
 * its real headings. The whole flow runs against a throwaway user-data
 * directory; the spec skips (never fails) when the desktop build output or the
 * Electron binary is unavailable, matching the other Electron E2E specs.
 */

const PROJECT_ROOT = process.cwd();
const MAIN_ENTRY = join(PROJECT_ROOT, 'apps', 'desktop', 'out', 'main', 'index.js');
const RENDERER_ENTRY = join(PROJECT_ROOT, 'apps', 'desktop', 'out', 'renderer', 'index.html');

const KEYWORD_REQUIRED = 'Enter a keyword.';
const UNKNOWN_MARKETPLACE =
  'Could not tell which marketplace this link belongs to. Check that it is an Etsy, Temu or Amazon link.';
const UNSUPPORTED_LISTING_URL = 'https://example.com/listing/1';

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

test('collection workspace validates marketplace input and shows social capture', async () => {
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

  const userDataDir = await mkdtemp(join(tmpdir(), 'product-intelligence-collection-e2e-'));
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;

  try {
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

    // A deep link: set the hash, then reload so the router mounts from it.
    await goTo(page, '#/collection');

    // 1. Page heading and both workspace tabs.
    await expect(
      page.getByRole('heading', { name: 'Data collection', exact: true, level: 1 }),
    ).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('tab', { name: 'Marketplaces', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Social', exact: true })).toBeVisible();

    // 2. Marketplace form fields, submit button and the extension card.
    const marketplacePanel = page.getByRole('tabpanel');
    const collectBy = marketplacePanel.getByLabel('Collect by', { exact: true });
    await expect(collectBy).toBeVisible();
    await expect(marketplacePanel.getByLabel('Marketplace', { exact: true })).toBeVisible();
    const keyword = marketplacePanel.getByLabel('Keyword', { exact: true });
    await expect(keyword).toBeVisible();
    const startCollection = marketplacePanel.getByRole('button', {
      name: 'Start collection',
      exact: true,
    });
    await expect(startCollection).toBeVisible();

    // The card title also holds a status badge, so assert its own slot text
    // rather than an exact whole-card match.
    const extensionCard = page
      .locator('[data-slot="card"]')
      .filter({ hasText: 'Browser extension' });
    await expect(extensionCard).toHaveCount(1);
    await expect(extensionCard).toBeVisible();
    await expect(extensionCard.locator('[data-slot="card-title"]')).toContainText(
      'Browser extension',
    );
    await expect(
      extensionCard.getByRole('link', { name: 'Extension settings', exact: true }),
    ).toBeVisible();

    // 3. An empty keyword is rejected locally and starts no task.
    await startCollection.click();
    await expect(
      marketplacePanel.getByRole('alert').filter({ hasText: KEYWORD_REQUIRED }),
    ).toBeVisible();
    // Validation returns before any IPC call, so no task status is announced
    // and the route never changes.
    await expect(marketplacePanel.getByRole('status')).toHaveCount(0);
    expect(await page.evaluate(() => window.location.hash)).toBe('#/collection');
    await expect(page.getByText(/^Collection task .+ started\.$/)).toHaveCount(0);

    // 4. A link whose marketplace cannot be detected is rejected locally too.
    await collectBy.selectOption('link');
    const listingLink = marketplacePanel.getByLabel('Listing link', { exact: true });
    await expect(listingLink).toBeVisible();
    await listingLink.fill(UNSUPPORTED_LISTING_URL);
    await startCollection.click();
    await expect(
      marketplacePanel.getByRole('alert').filter({ hasText: UNKNOWN_MARKETPLACE }),
    ).toBeVisible();
    await expect(marketplacePanel.getByRole('status')).toHaveCount(0);
    expect(await page.evaluate(() => window.location.hash)).toBe('#/collection');
    await expect(page.getByText(/^Collection task .+ started\.$/)).toHaveCount(0);

    // 5. The social tab exposes the capture form and the capture run list.
    await page.getByRole('tab', { name: 'Social', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Start a capture', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Capture runs', exact: true })).toBeVisible();
  } finally {
    await app?.close().catch(() => undefined);
    await rm(userDataDir, { recursive: true, force: true });
  }
});
