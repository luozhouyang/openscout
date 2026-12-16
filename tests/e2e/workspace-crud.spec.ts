import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { seedDesktopUserData } from './seed-desktop.ts';

/**
 * Sourcing + profit CRUD over the built desktop app.
 *
 * The user-data directory is seeded with `seed-desktop.ts`, so every assertion
 * reads rows the app persisted to a real SQLite file. Supplier/quote input is
 * typed into the real forms; no record is fabricated outside them. Profit
 * figures are never recomputed here: the rendered metrics are compared with the
 * `profit.calculate` IPC response for the loaded scenario's stored input.
 *
 * The spec skips (never fails) when the desktop build output or the Electron
 * binary is unavailable, matching the other Electron E2E specs.
 */

const PROJECT_ROOT = process.cwd();
const MAIN_ENTRY = join(PROJECT_ROOT, 'apps', 'desktop', 'out', 'main', 'index.js');
const RENDERER_ENTRY = join(PROJECT_ROOT, 'apps', 'desktop', 'out', 'renderer', 'index.html');

/**
 * Names must match what `seedDesktopUserData` writes; the helper is the
 * authority on seeded labels (the brief's shorthand names are not what it
 * seeds).
 */
const SEEDED_SUPPLIER_NAME = 'E2E Print Supplier';
const SEEDED_SCENARIO_NAME = 'Botanical print unit economics';

/** Values typed into the real forms by this spec. */
const NEW_SUPPLIER_NAME = 'E2E CRUD Supplier';
const RENAMED_SUPPLIER_NAME = 'E2E CRUD Supplier Renamed';
const NEW_SUPPLIER_COUNTRY = 'VN';
const NEW_SUPPLIER_MOQ = '150';
const NEW_SUPPLIER_LEAD_TIME = '12';
const NEW_QUOTE_UNIT_PRICE = '3.75';
const EDITED_QUOTE_UNIT_PRICE = '4.1';
const NEW_QUOTE_MOQ = '50';
const NEW_QUOTE_LEAD_TIME = '7';
const NEW_SCENARIO_NAME = 'E2E CRUD Profit Scenario';

interface ProfitScenarioSnapshot {
  name: string;
  input: unknown;
}

interface ProfitResultSnapshot {
  revenue: number;
  totalVariableCost: number;
  grossProfit: number;
  netProfit: number;
  grossMargin: number;
  netMargin: number;
  breakEvenPrice: number;
}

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

/**
 * Reload the renderer. Electron's first window can still be settling when the
 * first reload is issued (`ERR_ABORTED`), so retry with a short backoff
 * instead of failing the whole spec.
 */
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

/**
 * Navigate by hash, then reload so the route behaves like a real deep link
 * instead of a same-page hash tweak.
 */
async function goTo(page: Page, hash: string): Promise<void> {
  await page.waitForLoadState('load');
  await page.evaluate((nextHash) => {
    window.location.hash = nextHash;
  }, hash);
  await reloadPage(page);
}

/** The app persists its locale in localStorage, so set it before reloading. */
async function switchToEnglish(page: Page): Promise<void> {
  // Wait for the first route to render before reloading; aborting the
  // startup `loadFile` makes the main process quit.
  await page.waitForLoadState('load');
  await page.locator('h1').first().waitFor({ state: 'visible', timeout: 30_000 });
  await page.evaluate(() => {
    window.localStorage.setItem('pi.locale', 'en');
  });
  await reloadPage(page);
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible({ timeout: 30_000 });
}

/** Mirrors the renderer's `formatMoney` (display formatting, not arithmetic). */
function formatMoney(value: number, currency: string): string {
  return `${currency} ${value.toFixed(2)}`;
}

/** Mirrors the renderer's `formatPercent` (display formatting, not arithmetic). */
function formatPercent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

test('creates, edits and deletes sourcing records and profit scenarios', async () => {
  test.setTimeout(180_000);

  if (!existsSync(MAIN_ENTRY) || !existsSync(RENDERER_ENTRY)) {
    test.skip(
      true,
      'Desktop build output is missing. Run `pnpm --filter @openscout/desktop build` first.',
    );
    return;
  }

  const executableAvailable = isElectronAvailable();
  if (!executableAvailable) {
    test.skip(
      true,
      'Electron binary is unavailable (postinstall did not download it); skipping the live Electron E2E.',
    );
    return;
  }

  const userDataDir = await mkdtemp(join(tmpdir(), 'openscout-crud-e2e-'));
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

    // ---------------------------------------------------------------------
    // Sourcing: seeded supplier, supplier CRUD, quote CRUD.
    // ---------------------------------------------------------------------
    await goTo(page, '#/sourcing');
    await expect(page.getByRole('heading', { name: 'Sourcing' })).toBeVisible();

    const supplierList = page.getByRole('list', { name: 'Suppliers' });
    await expect(supplierList.getByText(SEEDED_SUPPLIER_NAME, { exact: true })).toBeVisible({
      timeout: 30_000,
    });

    // Create a supplier from the form only.
    await page.getByRole('button', { name: 'Add supplier', exact: true }).click();
    await expect(page.locator('#supplier-name')).toBeVisible();
    await page.locator('#supplier-name').fill(NEW_SUPPLIER_NAME);
    await page.locator('#supplier-country').fill(NEW_SUPPLIER_COUNTRY);
    await page.locator('#supplier-moq').fill(NEW_SUPPLIER_MOQ);
    await page.locator('#supplier-lead-time').fill(NEW_SUPPLIER_LEAD_TIME);
    await page.getByRole('button', { name: 'Save supplier', exact: true }).click();

    const createdSupplier = supplierList
      .getByRole('listitem')
      .filter({ hasText: NEW_SUPPLIER_NAME });
    await expect(createdSupplier).toHaveCount(1, { timeout: 30_000 });
    await expect(createdSupplier.getByText(NEW_SUPPLIER_COUNTRY, { exact: true })).toBeVisible();
    await expect(createdSupplier.getByText(NEW_SUPPLIER_MOQ, { exact: true })).toBeVisible();
    await expect(
      createdSupplier.getByText(`${NEW_SUPPLIER_LEAD_TIME} days`, { exact: true }),
    ).toBeVisible();

    // Edit the supplier name through its own edit form.
    await page.getByRole('button', { name: `Edit ${NEW_SUPPLIER_NAME}`, exact: true }).click();
    await expect(page.locator('#supplier-name')).toHaveValue(NEW_SUPPLIER_NAME);
    await page.locator('#supplier-name').fill(RENAMED_SUPPLIER_NAME);
    await page.getByRole('button', { name: 'Save supplier', exact: true }).click();

    await expect(supplierList.getByText(RENAMED_SUPPLIER_NAME, { exact: true })).toBeVisible({
      timeout: 30_000,
    });
    await expect(supplierList.getByText(NEW_SUPPLIER_NAME, { exact: true })).toHaveCount(0);
    await expect(supplierList.getByText(SEEDED_SUPPLIER_NAME, { exact: true })).toBeVisible();

    // Add a quote for that supplier (the form preselects the filtered one).
    const supplierFilter = page.locator('#sourcing-supplier-filter');
    await expect(supplierFilter).toBeVisible();
    await supplierFilter.selectOption({ label: RENAMED_SUPPLIER_NAME });
    const supplierId = await supplierFilter.inputValue();
    expect(supplierId.length).toBeGreaterThan(0);

    await page.getByRole('button', { name: 'Add quote', exact: true }).click();
    await expect(page.locator('#quote-supplier')).toHaveValue(supplierId);
    await page.locator('#quote-unit-price').fill(NEW_QUOTE_UNIT_PRICE);
    await page.locator('#quote-currency').fill('USD');
    await page.locator('#quote-moq').fill(NEW_QUOTE_MOQ);
    await page.locator('#quote-lead-time').fill(NEW_QUOTE_LEAD_TIME);
    await page.getByRole('button', { name: 'Save quote', exact: true }).click();

    const quoteTable = page.getByRole('table', { name: 'Supplier quotes' });
    const supplierQuoteRows = quoteTable.getByRole('row').filter({ hasText: supplierId });
    await expect(
      supplierQuoteRows.filter({ hasText: formatMoney(Number(NEW_QUOTE_UNIT_PRICE), 'USD') }),
    ).toHaveCount(1, { timeout: 30_000 });

    // Edit the quote's unit price.
    await page.getByRole('button', { name: `Edit quote for ${supplierId}`, exact: true }).click();
    await expect(page.locator('#quote-unit-price')).toHaveValue(NEW_QUOTE_UNIT_PRICE);
    await page.locator('#quote-unit-price').fill(EDITED_QUOTE_UNIT_PRICE);
    await page.getByRole('button', { name: 'Save quote', exact: true }).click();

    await expect(
      quoteTable
        .getByRole('row')
        .filter({ hasText: supplierId })
        .filter({ hasText: formatMoney(Number(EDITED_QUOTE_UNIT_PRICE), 'USD') }),
    ).toHaveCount(1, { timeout: 30_000 });
    await expect(
      quoteTable
        .getByRole('row')
        .filter({ hasText: supplierId })
        .filter({ hasText: formatMoney(Number(NEW_QUOTE_UNIT_PRICE), 'USD') }),
    ).toHaveCount(0);

    // Delete the quote with the two-step confirmation.
    await page.getByRole('button', { name: `Delete quote for ${supplierId}`, exact: true }).click();
    await page.getByRole('button', { name: 'Confirm delete', exact: true }).click();
    await expect(quoteTable).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByText('No supplier quotes', { exact: true })).toBeVisible();

    // Delete the supplier with the two-step confirmation.
    await page
      .getByRole('button', { name: `Delete ${RENAMED_SUPPLIER_NAME}`, exact: true })
      .click();
    await page.getByRole('button', { name: 'Confirm delete', exact: true }).click();
    await expect(supplierList.getByText(RENAMED_SUPPLIER_NAME, { exact: true })).toHaveCount(0, {
      timeout: 30_000,
    });
    await expect(supplierList.getByText(SEEDED_SUPPLIER_NAME, { exact: true })).toBeVisible();

    // ---------------------------------------------------------------------
    // Profit: load a seeded scenario, verify the form, save/delete a new one.
    // ---------------------------------------------------------------------
    await goTo(page, '#/profit');
    await expect(page.getByRole('heading', { name: 'Profit Calculator' })).toBeVisible();

    const scenarioTable = page.getByRole('table', { name: 'Saved profit scenarios' });
    const seededScenarioRow = scenarioTable
      .getByRole('row')
      .filter({ hasText: SEEDED_SCENARIO_NAME });
    await expect(seededScenarioRow).toHaveCount(1, { timeout: 30_000 });

    await page
      .getByRole('button', { name: `Load scenario ${SEEDED_SCENARIO_NAME}`, exact: true })
      .click();
    await expect(
      page.getByText(`Loaded "${SEEDED_SCENARIO_NAME}".`, { exact: true }),
    ).toBeVisible();

    // The calculator form must reflect the persisted scenario input.
    await expect(page.locator('#profit-selling-price')).toHaveValue('24.5');
    await expect(page.locator('#profit-quantity')).toHaveValue('100');
    await expect(page.locator('#profit-currency')).toHaveValue('USD');
    await expect(page.locator('#profit-platform')).toHaveValue('etsy');
    await expect(page.locator('#profit-market')).toHaveValue('US');
    await expect(page.locator('#profit-purchaseCost')).toHaveValue('4.25');
    await expect(page.locator('#profit-effective-from')).toHaveValue('2026-01-01');

    // Calculate with the loaded input, then compare the rendered metrics with
    // the IPC response for the scenario's stored input (no local formula).
    await page.getByRole('button', { name: 'Calculate profit', exact: true }).click();

    const results = page.getByRole('region', { name: 'Profit results' });
    await expect(
      results.getByText('Figures from the last successful calculation', { exact: false }),
    ).toBeVisible({ timeout: 30_000 });

    const scenario = await page.evaluate(async (name) => {
      const api = (
        window as unknown as {
          openscout?: {
            invoke: (channel: string, input: unknown) => Promise<unknown>;
          };
        }
      ).openscout;
      if (api === undefined) {
        throw new Error('openscout preload API is unavailable');
      }
      const scenarios = (await api.invoke('profit.listScenarios', { limit: 50 })) as Array<{
        name: string;
        input: unknown;
      }>;
      const found = scenarios.find((entry) => entry.name === name);
      return found === undefined ? null : { name: found.name, input: found.input };
    }, SEEDED_SCENARIO_NAME);

    expect(scenario).not.toBeNull();
    const scenarioSnapshot = scenario as ProfitScenarioSnapshot;

    const expected = await page.evaluate(async (input) => {
      const api = (
        window as unknown as {
          openscout?: {
            invoke: (channel: string, input: unknown) => Promise<unknown>;
          };
        }
      ).openscout;
      if (api === undefined) {
        throw new Error('openscout preload API is unavailable');
      }
      return (await api.invoke('profit.calculate', input)) as ProfitResultSnapshot;
    }, scenarioSnapshot.input);

    const currency = await page.locator('#profit-currency').inputValue();
    expect(currency).toBe('USD');

    await expect(
      results.getByRole('listitem').filter({ hasText: 'Revenue' }).first(),
    ).toContainText(formatMoney(expected.revenue, currency));
    await expect(
      results.getByRole('listitem').filter({ hasText: 'Net profit' }).first(),
    ).toContainText(formatMoney(expected.netProfit, currency));
    await expect(
      results.getByRole('listitem').filter({ hasText: 'Net margin' }).first(),
    ).toContainText(formatPercent(expected.netMargin));

    // Save a new scenario beside the seeded one.
    await page.locator('#profit-scenario-name').fill(NEW_SCENARIO_NAME);
    await page.getByRole('button', { name: 'Save scenario', exact: true }).click();
    await expect(page.getByText(`Saved "${NEW_SCENARIO_NAME}".`, { exact: true })).toBeVisible({
      timeout: 30_000,
    });
    await expect(scenarioTable.getByRole('row').filter({ hasText: NEW_SCENARIO_NAME })).toHaveCount(
      1,
      { timeout: 30_000 },
    );
    await expect(seededScenarioRow).toHaveCount(1);

    // Delete the new scenario with the two-step confirmation.
    await page
      .getByRole('button', { name: `Delete scenario ${NEW_SCENARIO_NAME}`, exact: true })
      .click();
    await page.getByRole('button', { name: 'Confirm delete', exact: true }).click();
    await expect(scenarioTable.getByRole('row').filter({ hasText: NEW_SCENARIO_NAME })).toHaveCount(
      0,
      { timeout: 30_000 },
    );
    await expect(seededScenarioRow).toHaveCount(1);

    expect(pageErrors, `Uncaught page errors: ${pageErrors.join(' | ')}`).toEqual([]);
  } finally {
    if (app !== undefined) {
      await app.close().catch(() => undefined);
    }
    await rm(userDataDir, { recursive: true, force: true });
  }
});
