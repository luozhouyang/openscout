import { chromium, expect, test } from '@playwright/test';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * Real Chromium regression for shop profile capture.
 *
 * Etsy's DataDome protection rejects a fresh automated profile, so the test
 * serves the DOM captured from the user's live Chrome session. Everything
 * after the document response is production code: the built content script
 * detects the shop page, runs the real Etsy adapter and returns the seller
 * record through the same pi.collect message the task engine uses.
 */

const EXTENSION_DIR = path.resolve(process.cwd(), 'apps/extension/dist/chrome-mv3');
const CAPTURE_PATH = path.resolve(
  process.cwd(),
  'tests/fixtures/marketplace/etsy/captured-shop-BZceramics.html',
);
const SHOP_URL = 'https://www.etsy.com/sg-en/shop/BZceramics';

interface SellerRecord {
  id: string;
  platform: string;
  externalId: string;
  name?: string;
  country?: string;
  shopUrl?: string;
  logoUrl?: string;
  bannerUrl?: string;
  description?: string;
  location?: string;
  salesCount?: number;
  reviewCount?: number;
  rating?: number;
  followerCount?: number;
  joinedYear?: number;
}

interface CollectOutcome {
  ok: boolean;
  page?: { platform: string; pageType: string };
  result?: { data: SellerRecord[]; warnings: string[]; completeness: number };
}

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

test('collects the real Etsy shop profile through the content script', async () => {
  test.setTimeout(90_000);

  if (!existsSync(path.join(EXTENSION_DIR, 'manifest.json'))) {
    test.skip(
      true,
      'Extension build is missing. Run `pnpm --filter @product-scout/extension build` first.',
    );
    return;
  }
  if (!existsSync(CAPTURE_PATH)) {
    test.skip(true, 'The captured Etsy shop page is missing.');
    return;
  }
  if (!chromiumAvailable()) {
    test.skip(true, 'Playwright Chromium is not installed.');
    return;
  }

  const capturedHtml = await readFile(CAPTURE_PATH, 'utf8');
  const profile = await mkdtemp(path.join(tmpdir(), 'pi-seller-profile-'));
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
      route.request().url() === SHOP_URL
        ? route.fulfill({ status: 200, contentType: 'text/html', body: capturedHtml })
        : route.abort(),
    );

    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(SHOP_URL, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page.waitForFunction(
      () =>
        Array.from(document.querySelectorAll('*')).some((element) => element.shadowRoot !== null),
      undefined,
      { timeout: 15_000 },
    );

    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent('serviceworker', { timeout: 15_000 }));
    const outcome = (await worker.evaluate(async (url) => {
      const chromeAny = (globalThis as unknown as { chrome: any }).chrome;
      const tabs = await chromeAny.tabs.query({ url: 'https://www.etsy.com/*' });
      const tabId = tabs[0]?.id;
      return chromeAny.tabs.sendMessage(tabId, {
        type: 'pi.collect',
        taskId: 'e2e-seller-profile',
        platform: 'etsy',
        action: 'seller_detail',
        url,
      });
    }, SHOP_URL)) as CollectOutcome;

    expect(outcome.ok).toBe(true);
    expect(outcome.page).toMatchObject({ platform: 'etsy', pageType: 'seller' });
    expect(outcome.result?.data).toHaveLength(1);
    const seller = outcome.result?.data[0];
    expect(seller).toMatchObject({
      platform: 'etsy',
      externalId: 'BZceramics',
      name: 'BZceramics',
      shopUrl: 'https://www.etsy.com/shop/BZceramics',
      location: 'Gold Coast, Australia',
      country: 'Australia',
      rating: 4.9,
      reviewCount: 1649,
      salesCount: 6700,
      followerCount: 4259,
      joinedYear: 2018,
    });
    expect(seller?.logoUrl).toContain('isla_500x500');
    expect(seller?.bannerUrl).toContain('isbl');
    expect(seller?.description).toContain('handmade ceramics');
    expect(errors).toEqual([]);
  } finally {
    await context.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true }).catch(() => undefined);
  }
});
