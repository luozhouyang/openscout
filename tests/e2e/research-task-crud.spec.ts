import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { seedDesktopUserData } from './seed-desktop.ts';

/**
 * Legacy research task view over the built desktop app.
 *
 * The seeded user-data directory owns one completed collection task and one
 * generated report file. The old running/detail pages were replaced by the
 * single #/research shell, so this spec opens the read-only legacy dialog from
 * the rail and checks that the task detail and its generated report render
 * without inventing step records the IPC contract does not expose.
 *
 * The spec skips (never fails) when the desktop build output or the Electron
 * binary is unavailable, matching the other Electron E2E specs.
 */

const PROJECT_ROOT = process.cwd();
const MAIN_ENTRY = join(PROJECT_ROOT, 'apps', 'desktop', 'out', 'main', 'index.js');
const RENDERER_ENTRY = join(PROJECT_ROOT, 'apps', 'desktop', 'out', 'renderer', 'index.html');

const SEEDED_TASK_NAME = 'Botanical wall art validation';

function desktopRequire(): NodeJS.Require {
  return createRequire(join(PROJECT_ROOT, 'apps', 'desktop', 'package.json'));
}

/** Resolves the Electron executable without triggering a package install. */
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

test('shows a seeded legacy research task and its report in the read-only dialog', async () => {
  test.setTimeout(120_000);

  if (!existsSync(MAIN_ENTRY) || !existsSync(RENDERER_ENTRY)) {
    test.skip(
      true,
      'Desktop build output is missing. Run `pnpm --filter @openscout/desktop build` first.',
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

  const userDataDir = await mkdtemp(join(tmpdir(), 'openscout-research-crud-e2e-'));
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  const pageErrors: string[] = [];

  try {
    const seed = await seedDesktopUserData(userDataDir);
    expect(existsSync(seed.reportPath)).toBe(true);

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

    await expect(page).toHaveTitle('OpenScout', { timeout: 30_000 });
    await switchToEnglish(page);

    // The old running/detail pages are gone: #/research is the only research
    // shell, and legacy collection tasks live in the read-only rail dialog.
    await goTo(page, '#/research');
    await expect(
      page.getByRole('heading', { name: 'Start with a research question' }),
    ).toBeVisible();
    await expect(page.getByRole('complementary', { name: 'Research sessions' })).toBeVisible();

    await page.getByRole('button', { name: 'Legacy collection tasks', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('heading', { name: 'Legacy collection tasks' })).toBeVisible();
    await expect(dialog.getByText('Select a task', { exact: true })).toBeVisible();

    await dialog.getByRole('button', { name: new RegExp(SEEDED_TASK_NAME) }).click();
    await expect(
      dialog.getByText('Goal: Validate botanical wall art demand on Etsy and Temu', {
        exact: true,
      }),
    ).toBeVisible();
    await expect(dialog.getByText('Completed', { exact: true }).first()).toBeVisible();

    // `research.get` carries no step records today, so the monitor states that
    // honestly instead of inventing progress from the task status.
    await expect(dialog.getByText('No step records yet.', { exact: true })).toBeVisible();
    await expect(dialog.getByText(/markdown · generated/i)).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Open report', exact: true })).toBeVisible();

    expect(pageErrors, `Uncaught renderer errors:\n${pageErrors.join('\n')}`).toEqual([]);
  } finally {
    if (app !== undefined) {
      await app.close().catch(() => undefined);
    }
    await rm(userDataDir, { recursive: true, force: true });
  }
});
