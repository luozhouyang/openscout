import { chromium, test, type BrowserContext, type Page } from '@playwright/test';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import {
  routeMarketplaceRequest,
  startFixtureServer,
  type FixtureServer,
} from './fixtures-server.ts';

/**
 * Shared launcher for the built MV3 extension E2E specs.
 *
 * Every spec gets an isolated Chromium profile, a fresh loopback fixture
 * server and a popup page on the extension origin (useful for reading the
 * extension's IndexedDB). Marketplace requests never leave the machine.
 *
 * A missing extension build or Chromium binary is surfaced as
 * `ExtensionUnavailableError` so a spec can skip instead of failing or
 * downloading a browser.
 */

export const PROJECT_ROOT = process.cwd();
export const EXTENSION_DIR = resolve(PROJECT_ROOT, 'apps/extension/dist/chrome-mv3');

export class ExtensionUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExtensionUnavailableError';
  }
}

export interface ExtensionHarness {
  context: BrowserContext;
  fixtures: FixtureServer;
  page: Page;
  popup: Page;
  extensionId: string;
  close(): Promise<void>;
}

export function chromiumAvailable(): boolean {
  try {
    return existsSync(chromium.executablePath());
  } catch {
    return false;
  }
}

export function isUnavailableLaunchError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /ENOENT|Executable doesn't exist|not found|Missing X server|cannot open display|missing dependencies|browser was not found/i.test(
    message,
  );
}

/** Returns the skip reason before any browser or server is started. */
export function extensionUnavailableReason(): string | undefined {
  if (!existsSync(join(EXTENSION_DIR, 'manifest.json'))) {
    return 'Extension build is missing. Run `pnpm --filter @product-scout/extension build` first.';
  }
  if (!chromiumAvailable()) {
    return 'Playwright Chromium is not installed; skipping the extension E2E instead of downloading a browser.';
  }
  return undefined;
}

/**
 * Launches the harness for a test, converting an unavailable environment into
 * a clean Playwright skip.
 */
export async function launchExtensionOrSkip(url: string): Promise<ExtensionHarness | undefined> {
  try {
    return await launchExtension(url);
  } catch (error) {
    if (error instanceof ExtensionUnavailableError) {
      test.skip(true, error.message);
      return undefined;
    }
    throw error;
  }
}

export async function launchExtension(url: string): Promise<ExtensionHarness> {
  const unavailable = extensionUnavailableReason();
  if (unavailable !== undefined) {
    throw new ExtensionUnavailableError(unavailable);
  }

  const fixtures = await startFixtureServer();
  const userDataDir = await mkdtemp(join(tmpdir(), 'product-intelligence-extension-e2e-'));
  let context: BrowserContext | undefined;

  const cleanup = async (): Promise<void> => {
    await context?.close().catch(() => undefined);
    context = undefined;
    await fixtures.close().catch(() => undefined);
    await rm(userDataDir, { recursive: true, force: true });
  };

  try {
    try {
      context = await chromium.launchPersistentContext(userDataDir, {
        headless: false,
        args: [
          `--disable-extensions-except=${EXTENSION_DIR}`,
          `--load-extension=${EXTENSION_DIR}`,
          '--no-first-run',
          '--no-default-browser-check',
        ],
      });
    } catch (error) {
      if (isUnavailableLaunchError(error)) {
        throw new ExtensionUnavailableError(
          `Chromium could not launch in this environment: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      throw error;
    }

    const browserContext = context;
    await browserContext.route(/^https?:\/\//, (route) =>
      routeMarketplaceRequest(route, browserContext, fixtures),
    );

    const page = await browserContext.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded' });

    const worker =
      browserContext.serviceWorkers()[0] ??
      (await browserContext.waitForEvent('serviceworker', { timeout: 20_000 }));
    const extensionId = new URL(worker.url()).host;

    const popup = await browserContext.newPage();
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await popup.waitForLoadState('domcontentloaded');

    let closed = false;
    return {
      context: browserContext,
      fixtures,
      page,
      popup,
      extensionId,
      async close() {
        if (closed) {
          return;
        }
        closed = true;
        await cleanup();
      },
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
