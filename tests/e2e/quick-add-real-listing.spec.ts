import { chromium, expect, test } from '@playwright/test';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { parseMarketplaceListing, type QuickCaptureRequest } from '@product-scout/contracts';

import { buildQuickCollectPayload } from '../../apps/extension/quick-add/payload.ts';
import { QuickAddService } from '../../apps/extension/quick-add/quick-add.ts';
import type { TaskRecord } from '../../apps/extension/src/host/storage/db.ts';
import type { TaskStore } from '../../apps/extension/src/host/storage/task-store.ts';

/**
 * The right-click quick add failed on this exact live listing because the
 * Etsy carousel selector returned 23 images (11 main images, 11 thumbnails and
 * a video thumbnail) while the quick contract accepts at most 20. Etsy's bot
 * protection returns 403 to a fresh automated profile, so the test serves a
 * real DOM capture from the user's logged-in Chrome instead of hand-written
 * markup. Everything after the document response is the shipped extension:
 * a real Chromium content script extracts the record, and the same
 * QuickAddService the context menu uses submits a desktop-scheduled capture
 * request for that listing.
 */

const EXTENSION_DIR = path.resolve(process.cwd(), 'apps/extension/dist/chrome-mv3');
const CAPTURE_PATH = path.resolve(
  process.cwd(),
  'tests/fixtures/marketplace/etsy/captured-listing-4365102303.html',
);
const LISTING_URL =
  'https://www.etsy.com/sg-en/listing/4365102303/handmade-ceramic-sponge-holder-soap-dish?ls=r&ref=related-2&sr_prefetch=0&pf_from=listing&sts=1';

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

interface ExtractedRecord {
  platform: string;
  externalId: string;
  url: string;
  title: string;
  price?: number;
  currency?: string;
  rating?: number;
  reviewCount?: number;
  seller?: { externalId: string; name?: string };
  category?: string;
  images: string[];
  imageUrls: string[];
}

interface QuickExtractOutcome {
  ok: boolean;
  page?: { platform: string; pageType: string };
  result?: {
    data: ExtractedRecord[];
    warnings: string[];
    completeness: number;
  };
}

test('right-click quick add persists the real Etsy listing', async () => {
  test.setTimeout(90_000);

  if (!existsSync(path.join(EXTENSION_DIR, 'manifest.json'))) {
    test.skip(
      true,
      'Extension build is missing. Run `pnpm --filter @product-scout/extension build` first.',
    );
    return;
  }
  if (!existsSync(CAPTURE_PATH)) {
    test.skip(true, 'The captured Etsy listing is missing.');
    return;
  }
  if (!chromiumAvailable()) {
    test.skip(true, 'Playwright Chromium is not installed.');
    return;
  }

  const capturedHtml = await readFile(CAPTURE_PATH, 'utf8');
  const profile = await mkdtemp(path.join(tmpdir(), 'pi-quick-add-'));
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
    // Serve only the captured document; no live Etsy or CDN traffic leaks in.
    await context.route('https://www.etsy.com/**', (route) =>
      route.request().url() === LISTING_URL
        ? route.fulfill({ status: 200, contentType: 'text/html', body: capturedHtml })
        : route.abort(),
    );

    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(LISTING_URL, { waitUntil: 'domcontentloaded', timeout: 30_000 });

    // The shadow-root overlay proves the content script is alive and ready to
    // answer the same runtime message the background sends on right-click.
    await page.waitForFunction(
      () =>
        Array.from(document.querySelectorAll('*')).some((element) => element.shadowRoot !== null),
      undefined,
      { timeout: 15_000 },
    );

    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent('serviceworker', { timeout: 15_000 }));
    const extracted = (await worker.evaluate(async (url) => {
      const chromeAny = (globalThis as unknown as { chrome: any }).chrome;
      const tabs = await chromeAny.tabs.query({ url: 'https://www.etsy.com/*' });
      const tabId = tabs[0]?.id;
      return chromeAny.tabs.sendMessage(tabId, {
        type: 'ps.quick-extract',
        targetUrl: url,
        targetKind: 'listing',
      });
    }, LISTING_URL)) as QuickExtractOutcome;

    expect(extracted.ok).toBe(true);
    expect(extracted.page).toMatchObject({ platform: 'etsy', pageType: 'listing' });
    expect(extracted.result?.data).toHaveLength(1);
    const record = extracted.result?.data[0];
    expect(record).toMatchObject({
      platform: 'etsy',
      externalId: '4365102303',
      url: 'https://www.etsy.com/listing/4365102303',
      title: 'Handmade Ceramic Sponge Holder, Soap Dish with Drain Holes',
      price: 56.8,
      currency: 'SGD',
      rating: 4.9,
      reviewCount: 13,
      seller: { externalId: 'BZceramics', name: 'BZceramics' },
      category: 'Kitchen Decor',
    });
    expect(record?.images).toHaveLength(11);
    expect(record?.imageUrls).toEqual(record?.images);
    expect(record?.images.some((url) => /il_75x75|^https:\/\/v\.etsystatic\.com/u.test(url))).toBe(
      false,
    );

    const listing = parseMarketplaceListing(LISTING_URL);
    if (listing === undefined) {
      throw new Error('the captured URL is not a marketplace listing');
    }
    const payload = buildQuickCollectPayload({
      quickId: 'quick:00000000-0000-4000-8000-000000000000',
      target: {
        platform: listing.platform,
        externalId: listing.externalId,
        url: listing.canonicalUrl,
      },
      action: 'listing_detail',
      targetKind: 'listing',
      pageUrl: LISTING_URL,
      records: extracted.result?.data ?? [],
      extractedAt: new Date().toISOString(),
      warnings: extracted.result?.warnings ?? [],
      completeness: extracted.result?.completeness ?? 0,
      ...(record?.title === undefined ? {} : { title: record.title }),
    });
    expect(payload.records[0].images).toHaveLength(11);

    // Exercise the exact service the context menu calls. Ports are in-memory;
    // the extraction outcome comes from the real content script above, while
    // QuickAddService only resolves the target and asks the desktop to schedule
    // the standard collection task.
    const tasks = new Map<string, TaskRecord>();
    const sent: QuickCaptureRequest[] = [];
    const toasts: Array<{ message: string; tone: string }> = [];
    const service = new QuickAddService({
      store: {
        get: async (taskId: string) => tasks.get(taskId),
        put: async (task: TaskRecord) => {
          tasks.set(task.taskId, task);
        },
        update: async (taskId: string, patch: Partial<TaskRecord>) => {
          const current = tasks.get(taskId);
          if (current !== undefined) tasks.set(taskId, { ...current, ...patch });
        },
        list: async () => [...tasks.values()],
      } as unknown as TaskStore,
      send: (request) => sent.push(request),
      capability: () => ({ featuresSeen: true, features: ['collect.quick'] }),
      toast: async (_tabId, message, tone = 'success') => {
        toasts.push({ message, tone });
      },
      isPlatformEnabled: async () => true,
      now: () => '2026-12-13T00:00:00.000Z',
      createId: () => '00000000-0000-4000-8000-000000000000',
    });

    await service.add({
      tabId: 1,
      documentUrl: LISTING_URL,
      pageTitle: 'Handmade Ceramic Sponge Holder, Soap Dish With Drain Holes - Etsy Singapore',
    });

    expect(toasts).toEqual([{ message: '已提交桌面任务队列', tone: 'success' }]);
    expect(sent).toEqual([
      {
        quickId: 'quick:00000000-0000-4000-8000-000000000000',
        platform: 'etsy',
        url: 'https://www.etsy.com/listing/4365102303',
        pageUrl: LISTING_URL,
        targetKind: 'listing',
        title: 'Handmade Ceramic Sponge Holder, Soap Dish With Drain Holes - Etsy Singapore',
      },
    ]);
    expect([...tasks.values()]).toHaveLength(1);
    expect(tasks.get(sent[0]!.quickId)?.status).toBe('accepted');
    expect(errors).toEqual([]);
  } finally {
    await context.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true }).catch(() => undefined);
  }
});
