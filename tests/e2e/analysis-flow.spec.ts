import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { switchToEnglish } from './locale.ts';

/**
 * Analysis closed-loop smoke test over the built desktop UI.
 *
 * The desktop has no supported IPC or fixture hook that seeds analysis data
 * into a freshly created user-data database, so this spec asserts the routed
 * shells and their honest empty/not-connected states. It never invents rows or
 * treats a placeholder as a successful analysis. The Electron test skips when
 * the build output or Electron binary is absent, matching the other E2E specs.
 */

const PROJECT_ROOT = process.cwd();
const MAIN_ENTRY = join(PROJECT_ROOT, 'apps', 'desktop', 'out', 'main', 'index.js');
const RENDERER_ENTRY = join(PROJECT_ROOT, 'apps', 'desktop', 'out', 'renderer', 'index.html');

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

async function goTo(page: Page, hash: string): Promise<void> {
  await page.waitForLoadState('load');
  await page.evaluate((nextHash) => {
    window.location.hash = nextHash;
  }, hash);
  // The running route reads its query once on mount; reloading makes every
  // navigation behave like a real deep link instead of a same-path hash tweak.
  // Electron's first window can still be settling when the first reload is
  // issued, so retry once instead of failing the whole spec on ERR_ABORTED.
  try {
    await page.reload({ waitUntil: 'domcontentloaded' });
  } catch {
    await page.waitForTimeout(250);
    await page.reload({ waitUntil: 'domcontentloaded' });
  }
}

test('routes the analysis shell pages without fabricating data', async () => {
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

  const userDataDir = await mkdtemp(join(tmpdir(), 'openscout-analysis-e2e-'));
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
    await expect(page).toHaveTitle('OpenScout', { timeout: 30_000 });
    await switchToEnglish(page);

    // Research: the shell is one rail plus the empty conversation, with no
    // separate running/history pages to navigate to.
    await goTo(page, '#/research');
    await expect(
      page.getByRole('heading', { name: 'Start with a research question' }),
    ).toBeVisible();
    await expect(page.getByRole('complementary', { name: 'Research sessions' })).toBeVisible();
    await expect(page.getByLabel('Research question or goal')).toBeVisible();

    // Opportunity Explorer: the real table renders; a fresh database has no
    // persisted opportunities, so it must show the explicit empty state rather
    // than fabricated rows.
    await goTo(page, '#/discovery/opportunities');
    await expect(page.getByRole('heading', { name: 'Opportunity Explorer' })).toBeVisible();
    await expect(page.getByText('No opportunities yet')).toBeVisible({ timeout: 30_000 });

    // Profit: the real calculator renders and starts from an explicit
    // missing-result state, never a fabricated calculation.
    await goTo(page, '#/profit');
    await expect(page.getByRole('heading', { name: 'Profit Calculator' })).toBeVisible();
    await expect(page.getByText('Selling price', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Net margin').first()).toBeVisible();

    // Reports: the list is empty because this spec cannot seed a report
    // through a supported IPC/fixture. With no rows there is no export control.
    await goTo(page, '#/reports');
    await expect(page.getByRole('heading', { name: 'Reports', exact: true })).toBeVisible();
    await expect(page.getByText('No reports yet')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('button', { name: /export/i })).toHaveCount(0);

    test.info().annotations.push({
      type: 'note',
      description:
        'Non-empty report export is not exercised: the desktop exposes no supported way to seed a report into a fresh user-data database.',
    });
  } finally {
    if (app !== undefined) {
      await app.close().catch(() => undefined);
    }
    await rm(userDataDir, { recursive: true, force: true });
  }
});
