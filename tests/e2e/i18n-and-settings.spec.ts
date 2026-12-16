import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { seedDesktopUserData } from './seed-desktop.ts';

/**
 * Desktop E2E for the language switch and the settings/research CRUD flows.
 *
 * The spec launches the real Electron app against a throwaway user-data
 * directory prepared by `seedDesktopUserData`, so every assertion reads the
 * same SQLite rows and provider document the product uses at runtime. The
 * seeded provider has no API key; this spec never types or asserts a real key.
 */

const PROJECT_ROOT = process.cwd();
const MAIN_ENTRY = join(PROJECT_ROOT, 'apps', 'desktop', 'out', 'main', 'index.js');
const RENDERER_ENTRY = join(PROJECT_ROOT, 'apps', 'desktop', 'out', 'renderer', 'index.html');

const SEEDED_PROVIDER = 'E2E Provider';
const RENAMED_PROVIDER = 'E2E Provider Renamed';
const SECOND_PROVIDER = 'E2E Secondary Provider';
const SECOND_MODEL = 'gpt-4o-mini';
const RENAMED_PLATFORM = 'Etsy E2E';
const RENAMED_RESEARCH_TASK = 'Botanical wall art validation (renamed)';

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

interface SeededDesktopApp {
  app: Awaited<ReturnType<typeof electron.launch>>;
  page: Page;
  /** Uncaught errors from the renderer; asserted empty before the app closes. */
  pageErrors: Error[];
  close: () => Promise<void>;
}

/**
 * Launches Electron against a freshly seeded user-data directory.
 *
 * Returns `undefined` after calling `test.skip` when the build output or the
 * Electron binary is unavailable, matching the other desktop E2E specs.
 */
async function launchSeededApp(): Promise<SeededDesktopApp | undefined> {
  if (!existsSync(MAIN_ENTRY) || !existsSync(RENDERER_ENTRY)) {
    test.skip(
      true,
      'Desktop build output is missing. Run `pnpm --filter @openscout/desktop build` first.',
    );
    return undefined;
  }

  const executablePath = findElectronExecutable();
  if (executablePath === undefined) {
    test.skip(
      true,
      'Electron binary is unavailable (postinstall did not download it); skipping the live Electron E2E.',
    );
    return undefined;
  }

  const userDataDir = await mkdtemp(join(tmpdir(), 'openscout-i18n-settings-e2e-'));
  const seed = await seedDesktopUserData(userDataDir);
  const pageErrors: Error[] = [];

  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    try {
      app = await electron.launch({
        executablePath,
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
        return undefined;
      }
      throw error;
    }

    // Attach before any assertion so a crash during first render is captured.
    app.on('window', (window) => {
      window.on('pageerror', (error) => pageErrors.push(error));
    });
    const page = await app.firstWindow();
    page.on('pageerror', (error) => pageErrors.push(error));

    const launchedApp = app;
    return {
      app: launchedApp,
      page,
      pageErrors,
      close: async () => {
        await launchedApp.close().catch(() => undefined);
        await rm(userDataDir, { recursive: true, force: true });
      },
    };
  } catch (error) {
    if (app !== undefined) {
      await app.close().catch(() => undefined);
    }
    await rm(userDataDir, { recursive: true, force: true });
    throw error;
  }
}

/** Reloads with bounded retries; Electron's first window can abort a reload. */
async function reloadPage(page: Page): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await page.reload({ waitUntil: 'domcontentloaded' });
      return;
    } catch (error) {
      lastError = error;
      await page.waitForTimeout(300);
    }
  }
  throw lastError;
}

/**
 * Hash navigation followed by a reload, so every route mounts as a real deep
 * link instead of relying on a same-path hash tweak.
 */
async function goTo(page: Page, hash: string): Promise<void> {
  await page.waitForLoadState('load');
  await page.evaluate((nextHash) => {
    window.location.hash = nextHash;
  }, hash);
  await reloadPage(page);
}

function languageToggle(page: Page) {
  return page.getByRole('group', { name: /^(Language|语言)$/ });
}

async function selectLanguage(page: Page, label: '中文' | 'English'): Promise<void> {
  const toggle = languageToggle(page);
  await expect(toggle).toBeVisible();
  await toggle.getByRole('button', { name: label, exact: true }).click();
}

/** Opens the app and switches it to English for stable role/label selectors. */
async function openInEnglish(): Promise<SeededDesktopApp | undefined> {
  const launched = await launchSeededApp();
  if (launched === undefined) {
    return undefined;
  }
  try {
    await expect(launched.page).toHaveTitle('OpenScout', { timeout: 30_000 });
    await expect(launched.page.getByRole('heading', { name: '仪表盘' })).toBeVisible();
    await selectLanguage(launched.page, 'English');
    await expect(launched.page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
    return launched;
  } catch (error) {
    await launched.close();
    throw error;
  }
}

function expectNoPageErrors(pageErrors: Error[]): void {
  expect(
    pageErrors.map((error) => error.message),
    'the renderer must not emit uncaught page errors',
  ).toEqual([]);
}

test('switches the UI between Chinese and English and persists the choice', async () => {
  test.setTimeout(120_000);

  const launched = await launchSeededApp();
  if (launched === undefined) {
    return;
  }

  const { page } = launched;
  try {
    await expect(page).toHaveTitle('OpenScout', { timeout: 30_000 });
    await goTo(page, '#/dashboard');

    // Default locale is Chinese, including the page heading and nav.
    await expect(page.getByRole('heading', { name: '仪表盘' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible();

    const toggle = languageToggle(page);
    await expect(toggle).toBeVisible();
    await expect(toggle.getByRole('button', { name: '中文' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await selectLanguage(page, 'English');
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible();
    await expect(toggle.getByRole('button', { name: 'English' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // English is persisted in localStorage and survives a full reload.
    await reloadPage(page);
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
    await expect(languageToggle(page).getByRole('button', { name: 'English' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await selectLanguage(page, '中文');
    await expect(page.getByRole('heading', { name: '仪表盘' })).toBeVisible();
    await expect(languageToggle(page).getByRole('button', { name: '中文' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    expectNoPageErrors(launched.pageErrors);
  } finally {
    await launched.close();
  }
});

test('edits, adds and deletes AI providers without handling a real key', async () => {
  test.setTimeout(120_000);

  const launched = await openInEnglish();
  if (launched === undefined) {
    return;
  }

  const { page } = launched;
  try {
    await goTo(page, '#/settings/ai-providers');
    await expect(page.getByRole('heading', { name: 'AI Providers' })).toBeVisible();
    await expect(page.getByText(SEEDED_PROVIDER, { exact: true })).toBeVisible();

    // Edit the seeded provider's display name; the API key stays untouched.
    await page.getByRole('button', { name: `Edit ${SEEDED_PROVIDER}` }).click();
    const editForm = page
      .locator('form')
      .filter({ has: page.getByRole('button', { name: 'Save provider' }) });
    await editForm.getByLabel('Name', { exact: true }).fill(RENAMED_PROVIDER);
    await editForm.getByRole('button', { name: 'Save provider' }).click();

    await expect(page.getByText(`${RENAMED_PROVIDER} saved.`)).toBeVisible();
    const renamedCard = page.locator('[data-slot="card"]').filter({ hasText: RENAMED_PROVIDER });
    await expect(renamedCard).toBeVisible();
    await expect(page.getByText(SEEDED_PROVIDER, { exact: true })).toHaveCount(0);

    // Add a second provider with only a name and model (no API key).
    await page.getByRole('button', { name: 'Add provider' }).click();
    const createForm = page
      .locator('form')
      .filter({ has: page.getByRole('button', { name: 'Save provider' }) });
    await createForm.getByLabel('Name', { exact: true }).fill(SECOND_PROVIDER);
    await createForm.getByLabel('Model', { exact: true }).fill(SECOND_MODEL);
    await createForm.getByRole('button', { name: 'Save provider' }).click();

    await expect(page.getByText(`${SECOND_PROVIDER} saved.`)).toBeVisible();
    const secondCard = page.locator('[data-slot="card"]').filter({ hasText: SECOND_PROVIDER });
    await expect(secondCard).toBeVisible();
    await expect(secondCard.getByText(SECOND_MODEL, { exact: true })).toBeVisible();

    // Delete with the explicit confirmation step.
    await page.getByRole('button', { name: `Delete ${SECOND_PROVIDER}` }).click();
    await expect(page.getByText('Delete provider?')).toBeVisible();
    await page.getByRole('button', { name: `Confirm delete ${SECOND_PROVIDER}` }).click();

    await expect(page.getByText(`${SECOND_PROVIDER} deleted.`)).toBeVisible();
    await expect(
      page.locator('[data-slot="card"]').filter({ hasText: SECOND_PROVIDER }),
    ).toHaveCount(0);
    await expect(
      page.locator('[data-slot="card"]').filter({ hasText: RENAMED_PROVIDER }),
    ).toBeVisible();

    expectNoPageErrors(launched.pageErrors);
  } finally {
    await launched.close();
  }
});

test('renames a platform display name', async () => {
  test.setTimeout(120_000);

  const launched = await openInEnglish();
  if (launched === undefined) {
    return;
  }

  const { page } = launched;
  try {
    await goTo(page, '#/settings/platforms');
    await expect(page.getByRole('heading', { name: 'Platforms' })).toBeVisible();
    // The capability matrix also names Etsy, so scope CRUD assertions to the
    // editable platform list.
    const platformList = page.getByRole('region', { name: 'Platform status' });
    await expect(platformList.getByText('Etsy', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Edit the display name of Etsy' }).click();
    const renameForm = page
      .locator('form')
      .filter({ has: page.getByRole('button', { name: 'Save', exact: true }) });
    await renameForm.getByLabel('Display name').fill(RENAMED_PLATFORM);
    await renameForm.getByRole('button', { name: 'Save', exact: true }).click();

    await expect(platformList.getByText(RENAMED_PLATFORM, { exact: true })).toBeVisible();
    await expect(
      page.getByRole('button', { name: `Edit the display name of ${RENAMED_PLATFORM}` }),
    ).toBeVisible();
    await expect(platformList.getByText('Etsy', { exact: true })).toHaveCount(0);

    expectNoPageErrors(launched.pageErrors);
  } finally {
    await launched.close();
  }
});

test('renames and deletes a seeded research session', async () => {
  test.setTimeout(120_000);

  const launched = await openInEnglish();
  if (launched === undefined) {
    return;
  }

  const { page } = launched;
  try {
    await goTo(page, '#/research');
    await expect(
      page.getByRole('heading', { name: 'Start with a research question' }),
    ).toBeVisible();
    await expect(page.getByText('Botanical wall art validation', { exact: true })).toBeVisible();

    // Select the seeded agent session and confirm its conversation loads.
    await page.getByRole('button', { name: /^Botanical wall art validation/ }).click();
    await expect(
      page.getByText('Seeded E2E conversation for the botanical wall art validation.'),
    ).toBeVisible();

    // Rename through the rail's item menu.
    await page
      .getByRole('button', { name: 'More actions for Botanical wall art validation' })
      .click();
    await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
    const renameForm = page
      .locator('form')
      .filter({ has: page.getByRole('button', { name: 'Save', exact: true }) });
    await renameForm.getByLabel('Session name').fill(RENAMED_RESEARCH_TASK);
    await renameForm.getByRole('button', { name: 'Save', exact: true }).click();

    await expect(page.getByText(RENAMED_RESEARCH_TASK, { exact: true }).first()).toBeVisible();

    // Delete with the item's two-step confirmation.
    await page.getByRole('button', { name: `More actions for ${RENAMED_RESEARCH_TASK}` }).click();
    await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
    const confirm = page.getByRole('alertdialog', { name: 'Delete research session?' });
    await expect(confirm).toBeVisible();
    await expect(
      confirm.getByText(
        `This permanently deletes “${RENAMED_RESEARCH_TASK}” and its conversation. This cannot be undone.`,
      ),
    ).toBeVisible();
    await confirm.getByRole('button', { name: 'Confirm delete', exact: true }).click();

    await expect(
      page.getByText('No research yet — ask a question to begin', { exact: true }),
    ).toBeVisible();
    await expect(page.getByText(RENAMED_RESEARCH_TASK, { exact: true })).toHaveCount(0);
    await expect(page.getByText('Botanical wall art validation', { exact: true })).toHaveCount(0);

    expectNoPageErrors(launched.pageErrors);
  } finally {
    await launched.close();
  }
});
