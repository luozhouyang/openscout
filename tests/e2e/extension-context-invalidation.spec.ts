import { chromium, expect, test } from '@playwright/test';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * A content script can outlive the extension that injected it. Reloading the
 * extension while a marketplace tab stays open invalidates the content-script
 * context, and Chrome throws synchronously from extension API calls. The page
 * must keep working; this regression test exercises the status reporter that
 * fires on visibility/load after the reload.
 */

const EXTENSION_DIR = path.resolve(process.cwd(), 'apps/extension/dist/chrome-mv3');

function chromiumAvailable(): boolean {
  try {
    return existsSync(chromium.executablePath());
  } catch {
    return false;
  }
}

function isUnavailableLaunchError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /ENOENT|Executable doesn't exist|not found|Missing X server|cannot open display|missing dependencies|browser was not found/i.test(
    message,
  );
}

test('keeps the page alive when the extension context is invalidated', async () => {
  test.setTimeout(60_000);

  if (!existsSync(path.join(EXTENSION_DIR, 'manifest.json'))) {
    test.skip(
      true,
      'Extension build is missing. Run `pnpm --filter @product-scout/extension build` first.',
    );
    return;
  }
  if (!chromiumAvailable()) {
    test.skip(true, 'Playwright Chromium is not installed.');
    return;
  }

  const profile = await mkdtemp(path.join(tmpdir(), 'pi-context-invalidation-'));
  let context: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | undefined;
  try {
    context = await chromium.launchPersistentContext(profile, {
      headless: false,
      args: [
        `--disable-extensions-except=${EXTENSION_DIR}`,
        `--load-extension=${EXTENSION_DIR}`,
        '--no-first-run',
        '--no-default-browser-check',
      ],
    });
  } catch (error) {
    await rm(profile, { recursive: true, force: true }).catch(() => undefined);
    if (isUnavailableLaunchError(error)) {
      test.skip(true, 'Chromium could not launch in this environment.');
      return;
    }
    throw error;
  }

  try {
    await context.route('https://www.etsy.com/**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: '<!doctype html><html><body><h1>Etsy test page</h1></body></html>',
      }),
    );

    const page = await context.newPage();
    const invalidatedErrors: string[] = [];
    page.on('pageerror', (error) => {
      if (/Extension context invalidated/i.test(error.message)) {
        invalidatedErrors.push(error.message);
      }
    });
    page.on('console', (message) => {
      if (message.type() === 'error' && /Extension context invalidated/i.test(message.text())) {
        invalidatedErrors.push(message.text());
      }
    });

    await page.goto('https://www.etsy.com/search?q=test', { waitUntil: 'domcontentloaded' });

    // Wait until the content script mounted its shadow-root overlay, so the
    // reload below definitely invalidates a live content-script context.
    await page.waitForFunction(
      () =>
        Array.from(document.querySelectorAll('*')).some((element) => element.shadowRoot !== null),
      undefined,
      { timeout: 15_000 },
    );

    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent('serviceworker', { timeout: 15_000 }));

    // Terminate the extension; the page stays open with an invalidated context.
    await worker
      .evaluate(() => {
        (
          globalThis as unknown as { chrome: { runtime: { reload(): void } } }
        ).chrome.runtime.reload();
      })
      .catch(() => undefined);

    await page.waitForTimeout(1_000);
    // Both listeners still run on the orphaned content script. Before the fix
    // they each threw a synchronous "Extension context invalidated" error.
    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('load'));
    });
    await page.waitForTimeout(750);

    expect(invalidatedErrors).toEqual([]);
  } finally {
    await context.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true }).catch(() => undefined);
  }
});
